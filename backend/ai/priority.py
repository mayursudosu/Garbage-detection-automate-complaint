"""Priority band assignment for detected roadside garbage.

Priority is a combination of:
  1. How much of the image the pile covers (area_ratio), and
  2. How many distinct piles SAM 3 found in the scene (pile_count).

No depth model is used — these are 2D mask-based proxies, not true volume.
"""

from __future__ import annotations

from typing import Any

# Per-pile area_ratio thresholds (fraction of image covered by one pile)
LOW_AREA_MAX = 0.01      # under 1% of frame -> low
HIGH_AREA_MIN = 0.05     # over 5% of frame -> high
# Between 1% and 5% -> medium

# Pile-count contribution: scattered litter across many piles raises priority
BULK_PILE_THRESHOLD = 3  # 3+ distinct piles -> at least medium
BULK_HIGH_PILE_THRESHOLD = 6  # 6+ piles -> at least high

BOUNDARY_MARGIN_RATIO = 0.10


def assign_priority(
    volume_m3: float | None = None,
    cutoff_at_edge: bool = False,
    ground_fit_ok: bool = True,
    area_ratio: float | None = None,
    pile_count: int = 1,
    confidence: float | None = None,
) -> dict[str, Any]:
    """Map mask-based signals to Low / Medium / High / not_rated.

    ``volume_m3`` and ``ground_fit_ok`` are accepted for backward
    compatibility but ignored — depth estimation was removed.
    """
    if area_ratio is None:
        return {
            "priority": "not_rated",
            "needs_review": True,
            "reason": "No area_ratio available for priority assignment.",
        }

    if cutoff_at_edge or area_ratio < 0:
        reason = (
            "Pile is cut off by the image edge — ask for a retake or reviewer override."
            if cutoff_at_edge
            else "Invalid area ratio."
        )
        return {
            "priority": "not_rated",
            "needs_review": True,
            "reason": reason,
        }

    # --- Band from single-pile area ---
    if area_ratio < LOW_AREA_MAX:
        area_band = "low"
    elif area_ratio >= HIGH_AREA_MIN:
        area_band = "high"
    else:
        area_band = "medium"

    # --- Band from pile count (scattered litter) ---
    if pile_count >= BULK_HIGH_PILE_THRESHOLD:
        count_band = "high"
    elif pile_count >= BULK_PILE_THRESHOLD:
        count_band = "medium"
    else:
        count_band = "low"

    # --- Combined: take the higher of the two bands ---
    rank = {"low": 1, "medium": 2, "high": 3}
    band = area_band if rank[area_band] >= rank[count_band] else count_band

    # --- Boundary review ---
    near_low_med = abs(area_ratio - LOW_AREA_MAX) <= LOW_AREA_MAX * BOUNDARY_MARGIN_RATIO
    near_med_high = abs(area_ratio - HIGH_AREA_MIN) <= HIGH_AREA_MIN * BOUNDARY_MARGIN_RATIO
    near_count_bulk = pile_count == BULK_PILE_THRESHOLD
    near_count_high = pile_count == BULK_HIGH_PILE_THRESHOLD

    needs_review = near_low_med or near_med_high or near_count_bulk or near_count_high
    if needs_review:
        reason = "Near priority band boundary — reviewer check recommended."
    elif confidence is not None and confidence < 0.50:
        reason = "Low detection confidence — reviewer check recommended."
        needs_review = True
    else:
        reason = "Rated automatically from mask area and pile count."

    return {
        "priority": band,
        "needs_review": needs_review,
        "reason": reason,
        "signals": {
            "area_ratio": round(area_ratio, 6),
            "area_band": area_band,
            "pile_count": pile_count,
            "count_band": count_band,
        },
    }


def overall_priority_from_detections(detections: list[dict[str, Any]]) -> str:
    rank = {"high": 3, "medium": 2, "low": 1, "not_rated": 0}
    if not detections:
        return "not_rated"
    best = max(detections, key=lambda d: rank.get(d.get("priority", "not_rated"), 0))
    return best.get("priority", "not_rated")


BAND_RANK = {"low": 1, "medium": 2, "high": 3, "not_rated": 0}
RANK_BAND = {rank: band for band, rank in BAND_RANK.items()}


def median_priority(priorities: list[str]) -> str:
    """Combine per-photo priority bands for a multi-photo complaint.

    Uses the median of the rated bands (photos that produced no rating are
    ignored). Bands are never summed or maxed — one bright, close-up frame
    must not drag the whole complaint to "high".
    """
    rated = sorted(BAND_RANK[p] for p in priorities if BAND_RANK.get(p, 0) > 0)
    if not rated:
        return "not_rated"
    return RANK_BAND[rated[len(rated) // 2]]

