"""Run SAM 3 single-image multi-prompt inference for Phase 0 evaluation.

Loads SAM 3 once in mixed precision (bfloat16) and reuses image embeddings across
all prompts ("garbage pile", "litter", "trash bag", "plastic waste") to stay fast
and within 8 GB VRAM (RTX 5050).

Usage:
    # Quick RTX 5050 smoke test on images/garbage.jpg:
    python3 eval_sam3/run_inference.py --smoke-test

    # Full run over datasets/manifest.csv:
    python3 eval_sam3/run_inference.py --run-name baseline_v1 --splits val test
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
import time
from pathlib import Path
from typing import Any

from config import (
    DEFAULT_BPE_PATH,
    DEFAULT_CHECKPOINT,
    DEFAULT_PROMPTS,
    EVAL_OUTPUTS_DIR,
    MANIFEST_PATH,
    PRECISE_PROMPTS,
    ROOT,
)

# Ensure local sam3 package is importable if not installed globally
if str(ROOT / "sam3") not in sys.path:
    sys.path.insert(0, str(ROOT / "sam3"))


COLORS = [
    (255, 60, 60, 115),
    (0, 200, 255, 115),
    (60, 235, 110, 115),
    (255, 200, 0, 115),
    (200, 70, 255, 115),
]


def load_manifest_rows(manifest_path: Path, splits: set[str] | None, limit: int) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    with manifest_path.open("r", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            if splits and row.get("split") not in splits:
                continue
            rows.append(row)
            if limit > 0 and len(rows) >= limit:
                break
    return rows


def save_visual_bundle(
    image,
    union_mask_bool,
    instance_masks_bool: list[Any],
    out_dir: Path,
    image_id: str,
) -> dict[str, str]:
    import numpy as np
    from PIL import Image

    out_dir.mkdir(parents=True, exist_ok=True)
    orig_path = out_dir / f"{image_id}_original.jpg"
    mask_path = out_dir / f"{image_id}_mask.png"
    overlay_path = out_dir / f"{image_id}_overlay.png"

    image.save(orig_path, quality=88)

    mask_uint8 = (union_mask_bool.astype(np.uint8)) * 255
    Image.fromarray(mask_uint8, mode="L").save(mask_path)

    overlay = image.convert("RGBA")
    for idx, inst_mask in enumerate(instance_masks_bool):
        inst_img = Image.fromarray((inst_mask.astype(np.uint8)) * 255, mode="L")
        layer = Image.new("RGBA", image.size, COLORS[idx % len(COLORS)])
        layer.putalpha(inst_img.point(lambda v: int(v * 0.45)))
        overlay = Image.alpha_composite(overlay, layer)
    overlay.convert("RGB").save(overlay_path)

    return {
        "original": str(orig_path.relative_to(out_dir.parent)),
        "mask": str(mask_path.relative_to(out_dir.parent)),
        "overlay": str(overlay_path.relative_to(out_dir.parent)),
    }


def run(args: argparse.Namespace) -> None:
    import numpy as np
    import torch
    from PIL import Image
    from sam3.model.sam3_image_processor import Sam3Processor
    from sam3.model_builder import build_sam3_image_model

    use_cuda = torch.cuda.is_available() and not args.cpu
    device_name = torch.cuda.get_device_name(0) if use_cuda else "CPU"
    print(f"Device: {device_name}")

    if use_cuda:
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True

    if args.smoke_test:
        smoke_img = ROOT / "images" / "garbage.jpg"
        if not smoke_img.is_file():
            raise FileNotFoundError(f"Smoke test image not found: {smoke_img}")
        rows = [
            {
                "image_id": "smoke_garbage",
                "image_path": str(smoke_img.relative_to(ROOT)),
                "source": "smoke",
                "category": "garbage_pile",
                "has_garbage": "1",
                "session_id": "smoke",
                "split": "test",
                "coco_annotation_file": "",
                "coco_image_id": "",
            }
        ]
    else:
        if not args.manifest.is_file():
            raise FileNotFoundError(
                f"Manifest not found at {args.manifest}. Run eval_sam3/prepare_dataset.py first."
            )
        splits = set(args.splits) if args.splits else None
        rows = load_manifest_rows(args.manifest, splits=splits, limit=args.limit)

    if not rows:
        print("No images selected for inference.")
        return

    run_dir = EVAL_OUTPUTS_DIR / args.run_name
    visual_dir = run_dir / "visual"
    run_dir.mkdir(parents=True, exist_ok=True)
    preds_path = run_dir / "predictions.jsonl"

    print(f"Loading SAM 3 from {args.checkpoint} (conf_threshold={args.conf_threshold})...")
    model = build_sam3_image_model(
        checkpoint_path=str(args.checkpoint),
        bpe_path=str(args.bpe_path),
        load_from_HF=False,
    )
    processor = Sam3Processor(model, confidence_threshold=args.conf_threshold)

    prompts = PRECISE_PROMPTS if args.precise_prompts else args.prompts
    print(f"Prompts ({len(prompts)}): {prompts}")
    latencies_ms: list[float] = []
    peak_vrams_mb: list[float] = []

    with preds_path.open("w", encoding="utf-8") as pred_file:
        for idx, row in enumerate(rows, start=1):
            img_path = ROOT / row["image_path"]
            image = Image.open(img_path).convert("RGB")
            w, h = image.size
            total_pixels = max(1, w * h)

            if use_cuda:
                torch.cuda.reset_peak_memory_stats()
                torch.cuda.synchronize()
            t0 = time.perf_counter()

            per_prompt: dict[str, Any] = {}
            union_mask = np.zeros((h, w), dtype=bool)
            all_instance_masks: list[Any] = []

            autocast_ctx = (
                torch.autocast("cuda", dtype=torch.bfloat16)
                if use_cuda
                else torch.autocast("cpu", enabled=False)
            )
            with torch.inference_mode(), autocast_ctx:
                state = processor.set_image(image)
                for prompt in prompts:
                    processor.reset_all_prompts(state)
                    out = processor.set_text_prompt(state=state, prompt=prompt)
                    masks = out.get("masks", [])
                    scores = [round(float(s), 4) for s in out.get("scores", [])]

                    prompt_union = np.zeros((h, w), dtype=bool)
                    instance_areas: list[float] = []
                    for m in masks:
                        m_bool = (m.squeeze().detach().cpu().numpy() > 0)
                        if m_bool.shape == (h, w):
                            prompt_union |= m_bool
                            union_mask |= m_bool
                            all_instance_masks.append(m_bool)
                            instance_areas.append(round(float(m_bool.sum()) / total_pixels, 6))

                    per_prompt[prompt] = {
                        "count": len(scores),
                        "scores": scores,
                        "max_score": max(scores) if scores else 0.0,
                        "area_ratio": round(float(prompt_union.sum()) / total_pixels, 6),
                        "instance_area_ratios": instance_areas,
                    }

            if use_cuda:
                torch.cuda.synchronize()
            elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)
            peak_vram_mb = (
                round(torch.cuda.max_memory_reserved() / (1024**2), 1) if use_cuda else 0.0
            )
            latencies_ms.append(elapsed_ms)
            peak_vrams_mb.append(peak_vram_mb)

            visuals = save_visual_bundle(
                image=image,
                union_mask_bool=union_mask,
                instance_masks_bool=all_instance_masks,
                out_dir=visual_dir,
                image_id=row["image_id"],
            )

            record = {
                "image_id": row["image_id"],
                "image_path": row["image_path"],
                "source": row["source"],
                "category": row["category"],
                "has_garbage": int(row["has_garbage"]),
                "split": row["split"],
                "coco_annotation_file": row.get("coco_annotation_file", ""),
                "coco_image_id": row.get("coco_image_id", ""),
                "width": w,
                "height": h,
                "inference_ms": elapsed_ms,
                "peak_vram_mb": peak_vram_mb,
                "union_area_ratio": round(float(union_mask.sum()) / total_pixels, 6),
                "max_score_any": max((p["max_score"] for p in per_prompt.values()), default=0.0),
                "per_prompt": per_prompt,
                "visuals": visuals,
            }
            pred_file.write(json.dumps(record) + "\n")

            print(
                f"[{idx}/{len(rows)}] {row['image_id']} | "
                f"max_score={record['max_score_any']:.3f} | "
                f"area={record['union_area_ratio']*100:.2f}% | "
                f"{elapsed_ms:.0f} ms | VRAM={peak_vram_mb:.0f} MB"
            )

    avg_ms = sum(latencies_ms) / len(latencies_ms)
    max_vram = max(peak_vrams_mb) if peak_vrams_mb else 0.0
    print(f"\nDone! Saved predictions to {preds_path}")
    print(f"Avg inference time: {avg_ms:.1f} ms/image | Peak GPU VRAM: {max_vram:.1f} MB ({max_vram/1024:.2f} GiB)")


def main() -> None:
    parser = argparse.ArgumentParser(description="Run SAM 3 multi-prompt inference on dataset.")
    parser.add_argument("--manifest", type=Path, default=MANIFEST_PATH)
    parser.add_argument("--run-name", type=str, default="baseline_v1")
    parser.add_argument("--splits", nargs="*", default=None, help="Filter splits (e.g. val test)")
    parser.add_argument("--limit", type=int, default=0, help="Max images to process (0 = all)")
    parser.add_argument("--prompts", nargs="+", default=DEFAULT_PROMPTS)
    parser.add_argument("--precise-prompts", action="store_true", help="Use expanded precise concrete-noun prompt set")
    parser.add_argument("--conf-threshold", type=float, default=0.35, help="Internal Sam3Processor confidence threshold")
    parser.add_argument("--checkpoint", type=Path, default=DEFAULT_CHECKPOINT)
    parser.add_argument("--bpe-path", type=Path, default=DEFAULT_BPE_PATH)
    parser.add_argument("--cpu", action="store_true", help="Force CPU execution")
    parser.add_argument("--smoke-test", action="store_true", help="Run quick test on images/garbage.jpg")
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    main()
