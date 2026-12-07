"""Duplicate-complaint detection.

Two citizens photographing the same pile should not produce two complaints.
After the AI step, a new reportable complaint is compared against open,
already-processed complaints (from any user) nearby; if one lies within
``radius_m`` it is linked as a duplicate of the oldest such complaint.
"""

from __future__ import annotations

import math
from typing import Any

EARTH_RADIUS_M = 6_371_000.0
OPEN_STATUSES = ("ongoing", "awaiting_ack", "reopened")
DEFAULT_RADIUS_M = 40.0


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(a))


def bounding_box(lat: float, lon: float, radius_m: float) -> tuple[float, float, float, float]:
    """(min_lat, max_lat, min_lon, max_lon) enclosing a circle of radius_m."""
    dlat = math.degrees(radius_m / EARTH_RADIUS_M)
    dlon = math.degrees(radius_m / (EARTH_RADIUS_M * max(math.cos(math.radians(lat)), 1e-6)))
    return lat - dlat, lat + dlat, lon - dlon, lon + dlon


def pick_duplicate(
    lat: float,
    lon: float,
    candidates: list[dict[str, Any]],
    radius_m: float = DEFAULT_RADIUS_M,
    exclude_id: str | None = None,
) -> tuple[dict[str, Any], float] | None:
    """Return (original, distance_m) for the oldest open candidate within radius_m.

    Candidates that are themselves duplicates are skipped so every report
    links straight to the root complaint.
    """
    best: tuple[dict[str, Any], float] | None = None
    for row in candidates:
        if exclude_id is not None and str(row.get("id")) == str(exclude_id):
            continue
        if row.get("duplicate_of") or row.get("status") not in OPEN_STATUSES:
            continue
        if row.get("lat") is None or row.get("lon") is None:
            continue
        dist = haversine_m(lat, lon, float(row["lat"]), float(row["lon"]))
        if dist > radius_m:
            continue
        if best is None or str(row.get("created_at") or "") < str(best[0].get("created_at") or ""):
            best = (row, dist)
    return best


def find_duplicate(
    client: Any,
    job: dict[str, Any],
    lat: float,
    lon: float,
    radius_m: float = DEFAULT_RADIUS_M,
) -> tuple[dict[str, Any], float] | None:
    """Query nearby open complaints (service-role client) and pick the original."""
    min_lat, max_lat, min_lon, max_lon = bounding_box(lat, lon, radius_m)
    resp = (
        client.table("complaints")
        .select("id, code, lat, lon, status, duplicate_of, created_at")
        .neq("id", job["id"])
        .in_("status", list(OPEN_STATUSES))
        .eq("processing_status", "completed")
        .eq("reportable_garbage", True)
        .is_("duplicate_of", "null")
        .gte("lat", min_lat)
        .lte("lat", max_lat)
        .gte("lon", min_lon)
        .lte("lon", max_lon)
        .lt("created_at", job["created_at"])
        .execute()
    )
    rows = getattr(resp, "data", None) or []
    return pick_duplicate(lat, lon, rows, radius_m, exclude_id=str(job["id"]))
