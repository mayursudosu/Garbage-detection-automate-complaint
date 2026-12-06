"""Mask-based pile size estimation (no depth model).

Since Depth Anything V2 was dropped, pile size is estimated purely from the
SAM 3 mask: what fraction of the image the pile covers (``area_ratio``),
whether it is cut off at the image edge, and how many distinct piles were
found in the scene. These signals feed ``priority.assign_priority``.
"""

from __future__ import annotations

from typing import Any

import numpy as np


def estimate_pile_volume(
    depth_m: np.ndarray | None,
    pile_mask: np.ndarray,
    fx: float = 0.0,
    fy: float = 0.0,
    cx: float = 0.0,
    cy: float = 0.0,
) -> dict[str, Any]:
    """Return mask-based size info for a single pile.

    ``depth_m`` is accepted for backward compatibility but ignored — depth
    estimation was removed from the project. Only the 2D mask is used.
    """
    pile = pile_mask.astype(bool)
    if not pile.any():
        return {
            "estimated_visible_volume_m3": None,
            "area_ratio": 0.0,
            "area_px": 0,
            "cutoff_at_edge": False,
            "ground_fit_ok": True,
        }

    cutoff = bool(
        pile[0, :].any() or pile[-1, :].any() or pile[:, 0].any() or pile[:, -1].any()
    )
    area_px = int(pile.sum())
    total = pile.shape[0] * pile.shape[1]
    area_ratio = area_px / float(total)

    return {
        "estimated_visible_volume_m3": None,  # depth-based m³ no longer produced
        "area_ratio": round(area_ratio, 6),
        "area_px": area_px,
        "cutoff_at_edge": cutoff,
        "ground_fit_ok": True,
    }
