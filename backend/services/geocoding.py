"""Location enrichment for complaints: reverse-geocoded address and ward lookup.

Both lookups are best-effort. If they fail, the complaint is still processed
and the draft simply leaves the missing field out.

- Address: OpenStreetMap Nominatim (free; max 1 request/second, needs a
  User-Agent; see https://operations.osmfoundation.org/policies/nominatim/).
- Ward: point-in-polygon test against a ward-boundary GeoJSON file you supply
  via WARD_GEOJSON_PATH. No extra dependencies (pure-Python ray casting).
"""

from __future__ import annotations

import json
import math
import os
import time
from pathlib import Path
from typing import Any

import requests

DEFAULT_NOMINATIM_URL = "https://nominatim.openstreetmap.org/reverse"
NOMINATIM_MIN_INTERVAL_SEC = 1.1

_last_request_at = 0.0
_address_cache: dict[tuple[float, float], dict[str, Any] | None] = {}


def reverse_geocode(lat: float, lon: float, timeout_sec: float = 10.0) -> dict[str, Any] | None:
    """Return {"display_name", "road", "suburb", "city", "postcode", ...} or None."""
    global _last_request_at

    key = (round(lat, 5), round(lon, 5))
    if key in _address_cache:
        return _address_cache[key]

    wait = NOMINATIM_MIN_INTERVAL_SEC - (time.monotonic() - _last_request_at)
    if wait > 0:
        time.sleep(wait)

    user_agent = os.environ.get("NOMINATIM_USER_AGENT", "CleanStreet-worker/1.0")
    try:
        _last_request_at = time.monotonic()
        resp = requests.get(
            os.environ.get("NOMINATIM_URL") or DEFAULT_NOMINATIM_URL,
            params={"lat": lat, "lon": lon, "format": "jsonv2", "addressdetails": 1, "zoom": 18},
            headers={"User-Agent": user_agent, "Accept-Language": "en"},
            timeout=timeout_sec,
        )
        resp.raise_for_status()
        data = resp.json()
    except (requests.RequestException, ValueError) as exc:
        print(f"[geocoding] Reverse geocode failed for {lat},{lon}: {exc}")
        return None  # not cached, so a later job can retry

    if not isinstance(data, dict) or "error" in data:
        _address_cache[key] = None
        return None

    addr = data.get("address") or {}
    result = {
        "display_name": data.get("display_name", ""),
        "road": addr.get("road") or addr.get("pedestrian") or addr.get("footway"),
        "neighbourhood": addr.get("neighbourhood"),
        "suburb": addr.get("suburb") or addr.get("city_district"),
        "city": addr.get("city") or addr.get("town") or addr.get("village"),
        "state": addr.get("state"),
        "postcode": addr.get("postcode"),
        "source": "nominatim",
    }
    _address_cache[key] = result
    return result


# ---------------------------------------------------------------------------
# Ward lookup
# ---------------------------------------------------------------------------

_DEFAULT_NAME_KEYS = ("ward_name", "WARD_NAME", "KGISWardName", "name", "Name")
_DEFAULT_NUMBER_KEYS = ("ward_no", "WARD_NO", "KGISWardNo", "ward_number", "number")


def _point_in_ring(lon: float, lat: float, ring: list[list[float]]) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > lat) != (yj > lat):
            x_cross = (xj - xi) * (lat - yi) / (yj - yi) + xi
            if lon < x_cross:
                inside = not inside
        j = i
    return inside


def _point_in_polygon(lon: float, lat: float, rings: list[list[list[float]]]) -> bool:
    if not rings or not _point_in_ring(lon, lat, rings[0]):
        return False
    return not any(_point_in_ring(lon, lat, hole) for hole in rings[1:])


class WardLookup:
    """Finds which ward polygon contains a point. Load once, reuse per job."""

    def __init__(self, geojson_path: str | Path, name_property: str | None = None) -> None:
        data = json.loads(Path(geojson_path).read_text(encoding="utf-8"))
        self.wards: list[dict[str, Any]] = []
        for feat in data.get("features", []):
            geom = feat.get("geometry") or {}
            props = feat.get("properties") or {}
            if geom.get("type") == "Polygon":
                polygons = [geom["coordinates"]]
            elif geom.get("type") == "MultiPolygon":
                polygons = geom["coordinates"]
            else:
                continue
            name = props.get(name_property) if name_property else None
            if name is None:
                name = next((props[k] for k in _DEFAULT_NAME_KEYS if props.get(k)), None)
            number = next((props[k] for k in _DEFAULT_NUMBER_KEYS if props.get(k) is not None), None)
            xs = [p[0] for poly in polygons for p in poly[0]]
            ys = [p[1] for poly in polygons for p in poly[0]]
            self.wards.append(
                {
                    "name": str(name) if name is not None else "Unnamed ward",
                    "number": number,
                    "polygons": polygons,
                    "bbox": (min(xs), min(ys), max(xs), max(ys)),
                }
            )

    def find(self, lat: float, lon: float) -> dict[str, Any] | None:
        for ward in self.wards:
            x0, y0, x1, y1 = ward["bbox"]
            if not (x0 <= lon <= x1 and y0 <= lat <= y1):
                continue
            if any(_point_in_polygon(lon, lat, poly) for poly in ward["polygons"]):
                return {"name": ward["name"], "number": ward["number"]}
        return None

    def lookup(self, lat: float, lon: float, accuracy_m: float | None = None) -> dict[str, Any]:
        """Ward at the point, plus whether the GPS accuracy circle spans other wards."""
        ward = self.find(lat, lon)
        near_boundary = False
        if ward and accuracy_m and accuracy_m > 0:
            # Sample 8 points on the accuracy circle; any different ward -> ambiguous.
            dlat = accuracy_m / 111_320.0
            dlon = accuracy_m / (111_320.0 * max(math.cos(math.radians(lat)), 1e-6))
            for k in range(8):
                a = 2 * math.pi * k / 8
                other = self.find(lat + dlat * math.sin(a), lon + dlon * math.cos(a))
                if other is None or other["name"] != ward["name"]:
                    near_boundary = True
                    break
        return {"ward": ward, "near_boundary": near_boundary}


def load_ward_lookup_from_env() -> WardLookup | None:
    path = os.environ.get("WARD_GEOJSON_PATH", "").strip()
    if not path:
        return None
    try:
        lookup = WardLookup(path, name_property=os.environ.get("WARD_NAME_PROPERTY") or None)
    except (OSError, ValueError, KeyError) as exc:
        print(f"[geocoding] Could not load ward GeoJSON {path}: {exc}")
        return None
    print(f"[geocoding] Loaded {len(lookup.wards)} ward boundaries from {path}")
    return lookup
