"""Validation helpers wrapping location checks and garbage reporting rules."""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from location_utils import resolve_location  # noqa: E402

# Reporting rules: avoid filing complaints for tiny stray false detections
MIN_REPORTABLE_AREA_RATIO = 0.0025  # 0.25% of image area
MIN_REPORTABLE_CONFIDENCE = 0.40


def validate_complaint_location(
    image_path: str | Path,
    browser_gps: dict[str, Any] | None = None,
    manual_pin: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return resolve_location(
        image_path=image_path,
        browser_gps=browser_gps,
        manual_pin=manual_pin,
    )


def is_reportable_garbage(
    detections: list[dict[str, Any]],
    union_area_ratio: float,
    min_area_ratio: float = MIN_REPORTABLE_AREA_RATIO,
    min_confidence: float = MIN_REPORTABLE_CONFIDENCE,
) -> tuple[bool, str]:
    if not detections:
        return False, "No garbage detected."

    max_conf = max(d.get("confidence", 0.0) for d in detections)
    if max_conf < min_confidence:
        return False, f"Max confidence {max_conf:.2f} below threshold ({min_confidence:.2f})."

    if union_area_ratio < min_area_ratio and len(detections) < 2:
        return (
            False,
            f"Detected area ({union_area_ratio * 100:.2f}%) is too small for a municipal complaint.",
        )

    return True, "Reportable roadside garbage confirmed."
