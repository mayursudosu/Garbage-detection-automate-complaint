"""Tests for duplicate-complaint matching (no Supabase needed).

Run: python3 -m pytest backend/tests  (or python3 backend/tests/test_duplicates.py)
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from services.duplicates import bounding_box, haversine_m, pick_duplicate  # noqa: E402

BASE = (12.9716, 77.5946)  # Bengaluru
NORTH_20M = 20 / 111_195  # ~20 m of latitude in degrees


def row(id_, dlat=0.0, status="ongoing", created="2026-12-01T10:00:00+00:00", duplicate_of=None):
    return {
        "id": id_,
        "code": f"CS-{id_}",
        "lat": BASE[0] + dlat,
        "lon": BASE[1],
        "status": status,
        "created_at": created,
        "duplicate_of": duplicate_of,
    }


def test_haversine_known_distance():
    assert abs(haversine_m(*BASE, BASE[0] + NORTH_20M, BASE[1]) - 20) < 0.5


def test_bounding_box_contains_radius():
    min_lat, max_lat, min_lon, max_lon = bounding_box(*BASE, 40)
    assert haversine_m(*BASE, max_lat, BASE[1]) >= 39.9
    assert haversine_m(*BASE, BASE[0], max_lon) >= 39.9
    assert min_lat < BASE[0] < max_lat and min_lon < BASE[1] < max_lon


def test_match_within_radius():
    match = pick_duplicate(*BASE, [row("a", NORTH_20M)], radius_m=40)
    assert match and match[0]["id"] == "a" and 19 < match[1] < 21


def test_no_match_outside_radius():
    assert pick_duplicate(*BASE, [row("a", NORTH_20M * 3)], radius_m=40) is None


def test_picks_oldest_open_root():
    rows = [
        row("new", NORTH_20M / 2, created="2026-12-05T10:00:00+00:00"),
        row("old", NORTH_20M, created="2026-12-01T10:00:00+00:00"),
        row("dup", 0.0, created="2026-11-01T10:00:00+00:00", duplicate_of="old"),
        row("done", 0.0, status="resolved", created="2026-10-01T10:00:00+00:00"),
    ]
    match = pick_duplicate(*BASE, rows, radius_m=40)
    assert match and match[0]["id"] == "old"


def test_excludes_self():
    assert pick_duplicate(*BASE, [row("self")], radius_m=40, exclude_id="self") is None


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
