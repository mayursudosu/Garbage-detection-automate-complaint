"""Coordinates the CleanStreet AI processing pipeline for a single complaint image."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from ai.detector import GarbageDetector  # noqa: E402
from ai.priority import assign_priority, overall_priority_from_detections  # noqa: E402
from ai.volume_estimator import estimate_pile_volume  # noqa: E402
from services.storage import StorageService  # noqa: E402
from utils.image_utils import load_image_safe, save_binary_mask, save_mask_overlay  # noqa: E402
from utils.validation import is_reportable_garbage, validate_complaint_location  # noqa: E402


class JobProcessor:
    """Runs validation -> SAM 3 detection -> mask size estimate -> priority -> structured JSON."""

    def __init__(
        self,
        detector: GarbageDetector,
        storage: StorageService | None = None,
        outputs_dir: Path | None = None,
    ) -> None:
        self.detector = detector
        self.outputs_dir = outputs_dir or (BACKEND_DIR / "outputs")
        self.storage = storage or StorageService(outputs_dir=self.outputs_dir)

    def process_local_image(
        self,
        image_path: str | Path,
        job_id: str = "local_job",
        browser_gps: dict[str, Any] | None = None,
        manual_pin: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        img_path = Path(image_path)
        if not img_path.is_file():
            raise FileNotFoundError(f"Input image not found: {img_path}")

        job_dir = self.outputs_dir / job_id
        job_dir.mkdir(parents=True, exist_ok=True)

        # 1. Resolve & validate location (Browser GPS -> Photo EXIF -> Manual Pin)
        location_info = validate_complaint_location(
            image_path=img_path,
            browser_gps=browser_gps,
            manual_pin=manual_pin,
        )

        # 2. Load image safely (EXIF transpose + cap long side at 1600px)
        image, scale_factor = load_image_safe(img_path, max_side=1600)

        # 3. Run SAM 3 garbage detection
        det_out = self.detector.detect(image)
        piles = det_out["piles"]
        pile_count = len(piles)

        # 4. Build structured detections, save per-pile masks & overlay
        structured_detections: list[dict[str, Any]] = []
        pile_masks_for_overlay: list[Any] = []

        for pile in piles:
            idx = pile["pile_index"]
            mask_bool = pile["mask"]
            pile_masks_for_overlay.append(mask_bool)

            mask_file = save_binary_mask(mask_bool, job_dir / f"mask_{idx}.png")
            size_info = estimate_pile_volume(depth_m=None, pile_mask=mask_bool)
            prio_info = assign_priority(
                area_ratio=size_info.get("area_ratio"),
                pile_count=pile_count,
                cutoff_at_edge=size_info.get("cutoff_at_edge", False),
                confidence=pile.get("confidence"),
            )

            structured_detections.append(
                {
                    "pile_index": idx,
                    "label": pile["label"],
                    "matched_labels": pile["matched_labels"],
                    "confidence": pile["confidence"],
                    "area_px": size_info.get("area_px", pile.get("area_px")),
                    "area_ratio": size_info.get("area_ratio", pile.get("area_ratio")),
                    "mask_path": str(mask_file.relative_to(BACKEND_DIR)),
                    "cutoff_at_edge": size_info.get("cutoff_at_edge", False),
                    "priority": prio_info["priority"],
                    "needs_review": prio_info["needs_review"],
                    "priority_reason": prio_info.get("reason"),
                    "priority_signals": prio_info.get("signals"),
                }
            )

        overlay_path = None
        if pile_masks_for_overlay:
            overlay_file = save_mask_overlay(
                image,
                pile_masks_for_overlay,
                job_dir / "overlay.png",
                confidences=[d["confidence"] for d in structured_detections],
            )
            overlay_path = str(overlay_file.relative_to(BACKEND_DIR))

        reportable, report_reason = is_reportable_garbage(
            structured_detections,
            det_out["union_area_ratio"],
        )

        overall_priority = overall_priority_from_detections(structured_detections)
        needs_review = any(d["needs_review"] for d in structured_detections) or location_info.get(
            "needs_manual_selection", False
        )

        result = {
            "job_id": job_id,
            "input_image": str(img_path),
            "image_size": {"width": image.size[0], "height": image.size[1], "scale": round(scale_factor, 4)},
            "garbage_detected": det_out["garbage_detected"],
            "reportable_garbage": reportable,
            "report_reason": report_reason,
            "pile_count": pile_count,
            "detections": structured_detections,
            "overlay_path": overlay_path,
            "overall_priority": overall_priority,
            "needs_review": needs_review,
            "location": location_info,
            "metrics": {
                "detector_ms": det_out["inference_ms"],
                "detector_peak_vram_mb": det_out["peak_vram_mb"],
                "raw_detection_count": det_out["raw_detection_count"],
                "merged_pile_count": pile_count,
                "union_area_ratio": det_out["union_area_ratio"],
            },
            "model_versions": {
                "detector": self.detector.model_version,
            },
            "processing_status": "completed",
        }

        result_path = job_dir / "result.json"
        result_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
        return result
