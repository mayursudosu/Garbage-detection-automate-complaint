"""SAM 3 garbage segmentation detector for CleanStreet backend.

Loads SAM 3 once in mixed precision (bfloat16) and reuses image embeddings across
all configured text prompts so inference fits comfortably within 8 GB VRAM.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent.parent
if str(ROOT / "sam3") not in sys.path:
    sys.path.insert(0, str(ROOT / "sam3"))

DEFAULT_CHECKPOINT = Path(
    "/home/rms/.cache/huggingface/hub/models--facebook--sam3/"
    "snapshots/3c879f39826c281e95690f02c7821c4de09afae7/sam3.pt"
)
DEFAULT_BPE_PATH = ROOT / "sam3" / "sam3" / "assets" / "bpe_simple_vocab_16e6.txt.gz"

# Concrete prompts validated in Phase 0 (taco_50_v2: 88% recall)
DEFAULT_PROMPTS = [
    "garbage pile",
    "trash bag",
    "litter",
    "plastic waste",
    "plastic bottle",
    "aluminum can",
    "disposable cup",
    "plastic wrapper",
    "cardboard box",
    "cigarette butt",
]


class GarbageDetector:
    """Wrapper around Meta SAM 3 for single-image multi-prompt garbage detection."""

    model_version = "sam3-0.1.0"

    def __init__(
        self,
        checkpoint_path: str | Path = DEFAULT_CHECKPOINT,
        bpe_path: str | Path = DEFAULT_BPE_PATH,
        prompts: list[str] | None = None,
        confidence_threshold: float = 0.35,
        use_cpu: bool = False,
    ) -> None:
        import torch
        from sam3.model.sam3_image_processor import Sam3Processor
        from sam3.model_builder import build_sam3_image_model

        self.torch = torch
        self.prompts = prompts or list(DEFAULT_PROMPTS)
        self.confidence_threshold = confidence_threshold
        self.use_cuda = torch.cuda.is_available() and not use_cpu
        self.device = "cuda" if self.use_cuda else "cpu"

        if self.use_cuda:
            torch.backends.cuda.matmul.allow_tf32 = True
            torch.backends.cudnn.allow_tf32 = True

        self.model = build_sam3_image_model(
            checkpoint_path=str(checkpoint_path),
            bpe_path=str(bpe_path),
            load_from_HF=False,
        )
        self.processor = Sam3Processor(
            self.model,
            device=self.device,
            confidence_threshold=self.confidence_threshold,
        )

    def detect(self, image: Image.Image) -> dict[str, Any]:
        """Run multi-prompt SAM 3 detection on a single RGB PIL Image.

        Returns structured detections (overlapping masks merged into distinct piles)
        along with latency and peak GPU VRAM stats.
        """
        torch = self.torch
        w, h = image.size
        total_pixels = max(1, w * h)

        if self.use_cuda:
            torch.cuda.reset_peak_memory_stats()
            torch.cuda.synchronize()
        t0 = time.perf_counter()

        raw_candidates: list[dict[str, Any]] = []
        union_mask = np.zeros((h, w), dtype=bool)
        score_map = np.zeros((h, w), dtype=np.float32)

        autocast_ctx = (
            torch.autocast("cuda", dtype=torch.bfloat16)
            if self.use_cuda
            else torch.autocast("cpu", enabled=False)
        )

        with torch.inference_mode(), autocast_ctx:
            state = self.processor.set_image(image)
            for prompt in self.prompts:
                self.processor.reset_all_prompts(state)
                out = self.processor.set_text_prompt(state=state, prompt=prompt)
                masks = out.get("masks", [])
                scores = [float(s) for s in out.get("scores", [])]

                for mask_t, score in zip(masks, scores):
                    m_bool = mask_t.squeeze().detach().cpu().numpy() > 0
                    if m_bool.shape != (h, w) or not m_bool.any():
                        continue
                    union_mask |= m_bool
                    score_map = np.where(m_bool & (score > score_map), score, score_map)
                    raw_candidates.append(
                        {
                            "label": prompt,
                            "confidence": round(score, 4),
                            "mask": m_bool,
                        }
                    )

        if self.use_cuda:
            torch.cuda.synchronize()
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        peak_vram_mb = (
            round(torch.cuda.max_memory_reserved() / (1024**2), 1) if self.use_cuda else 0.0
        )

        # Merge overlapping prompt masks into distinct connected garbage piles
        merged_piles = self._merge_connected_piles(union_mask, raw_candidates, total_pixels)
        union_area_ratio = round(float(union_mask.sum()) / total_pixels, 6)

        return {
            "garbage_detected": len(merged_piles) > 0,
            "piles": merged_piles,
            "union_mask": union_mask,
            "union_area_ratio": union_area_ratio,
            "raw_detection_count": len(raw_candidates),
            "inference_ms": latency_ms,
            "peak_vram_mb": peak_vram_mb,
        }

    @staticmethod
    def _merge_connected_piles(
        union_mask: np.ndarray,
        raw_candidates: list[dict[str, Any]],
        total_pixels: int,
    ) -> list[dict[str, Any]]:
        """Group overlapping masks via union-find so the same pile isn't counted twice."""
        if not raw_candidates or not union_mask.any():
            return []

        n = len(raw_candidates)
        parent = list(range(n))

        def find(x: int) -> int:
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        def union(a: int, b: int) -> None:
            ra, rb = find(a), find(b)
            if ra != rb:
                parent[rb] = ra

        # Merge two candidate masks if they overlap meaningfully (>= 15% of the smaller mask)
        areas = [int(c["mask"].sum()) for c in raw_candidates]
        for i in range(n):
            if areas[i] < 16:
                continue
            for j in range(i + 1, n):
                if areas[j] < 16:
                    continue
                inter = int(np.logical_and(raw_candidates[i]["mask"], raw_candidates[j]["mask"]).sum())
                if inter > 0 and inter >= 0.15 * min(areas[i], areas[j]):
                    union(i, j)

        groups: dict[int, list[int]] = {}
        for i in range(n):
            if areas[i] < 16:
                continue
            groups.setdefault(find(i), []).append(i)

        piles: list[dict[str, Any]] = []
        for idxs in groups.values():
            comp_mask = np.zeros_like(union_mask, dtype=bool)
            best_label = "garbage pile"
            best_conf = 0.0
            matched_labels: list[str] = []

            for idx in idxs:
                cand = raw_candidates[idx]
                comp_mask |= cand["mask"]
                matched_labels.append(cand["label"])
                if cand["confidence"] > best_conf:
                    best_conf = cand["confidence"]
                    best_label = cand["label"]

            area_px = int(comp_mask.sum())
            if area_px < 16:
                continue

            piles.append(
                {
                    "pile_index": len(piles) + 1,
                    "label": best_label,
                    "matched_labels": sorted(set(matched_labels)),
                    "confidence": round(best_conf, 4),
                    "area_px": area_px,
                    "area_ratio": round(area_px / float(total_pixels), 6),
                    "mask": comp_mask,
                }
            )

        piles.sort(key=lambda p: p["area_px"], reverse=True)
        for idx, p in enumerate(piles, start=1):
            p["pile_index"] = idx
        return piles
