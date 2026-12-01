"""Location detection & validation helpers for the SAM 3 roadside garbage pipeline.

Supports the three-tier location strategy:
1. Browser GPS detection (with accuracy & freshness validation)
2. Photo EXIF GPS extraction (fallback when browser GPS is unavailable/invalid)
3. Manual map pin confirmation (fallback when location is uncertain or missing)
"""

from __future__ import annotations

import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DEFAULT_MAX_ACCURACY_M = 50.0
DEFAULT_MAX_AGE_S = 10.0


def is_valid_coord(lat: Any, lon: Any) -> bool:
    """Return True if lat/lon are finite, in valid WGS-84 ranges, and not (0, 0)."""
    try:
        lat_f = float(lat)
        lon_f = float(lon)
    except (TypeError, ValueError):
        return False

    if not (math.isfinite(lat_f) and math.isfinite(lon_f)):
        return False
    if not (-90.0 <= lat_f <= 90.0 and -180.0 <= lon_f <= 180.0):
        return False
    if lat_f == 0.0 and lon_f == 0.0:
        return False
    return True


def validate_browser_gps(
    record: dict[str, Any] | None,
    max_accuracy_m: float = DEFAULT_MAX_ACCURACY_M,
    max_age_s: float = DEFAULT_MAX_AGE_S,
) -> dict[str, Any]:
    """Validate a browser geolocation record for coordinate validity, accuracy, and freshness."""
    if not record:
        return {"valid": False, "reason": "No browser GPS record provided."}

    lat = record.get("lat")
    lon = record.get("lon")
    accuracy_m = record.get("accuracy_m")
    fix_age_s = record.get("fix_age_s")

    if not is_valid_coord(lat, lon):
        return {"valid": False, "reason": "Invalid browser GPS coordinates."}

    try:
        acc_f = float(accuracy_m)
        age_f = float(fix_age_s) if fix_age_s is not None else 0.0
    except (TypeError, ValueError):
        return {"valid": False, "reason": "Missing or invalid GPS accuracy/age."}

    if acc_f < 0 or acc_f > max_accuracy_m:
        return {
            "valid": False,
            "reason": f"GPS accuracy ±{acc_f:.1f} m exceeds limit ({max_accuracy_m:.0f} m).",
        }

    if age_f < 0 or age_f > max_age_s:
        return {
            "valid": False,
            "reason": f"GPS fix age {age_f:.1f} s exceeds limit ({max_age_s:.0f} s).",
        }

    return {
        "valid": True,
        "reason": "Browser GPS passed accuracy and freshness checks.",
        "location": {
            "source": "browser_gps",
            "lat": round(float(lat), 6),
            "lon": round(float(lon), 6),
            "accuracy_m": round(acc_f, 1),
            "fix_age_s": round(age_f, 1),
            "captured_at": record.get("captured_at") or datetime.now(timezone.utc).isoformat(),
            "confirmed": True,
            "needs_manual_selection": False,
        },
    }


def extract_exif_gps(image_path: str | Path) -> dict[str, Any] | None:
    """Extract WGS-84 (lat, lon) from an image's EXIF GPS IFD (0x8825).

    Returns a structured location dict or None if EXIF GPS is missing or invalid.
    """
    from PIL import Image

    path = Path(image_path)
    if not path.is_file():
        return None

    try:
        with Image.open(path) as img:
            exif = img.getexif()
            gps = exif.get_ifd(0x8825) if exif else {}
    except Exception:
        return None

    if not gps or not all(k in gps for k in (1, 2, 3, 4)):
        return None

    try:
        def _dms_to_deg(dms: Any, ref: Any) -> float:
            d, m, s = (float(x) for x in dms)
            deg = d + m / 60.0 + s / 3600.0
            ref_str = str(ref).strip().upper()
            return -deg if ref_str in ("S", "W") else deg

        lat = _dms_to_deg(gps[2], gps[1])
        lon = _dms_to_deg(gps[4], gps[3])
    except Exception:
        return None

    if not is_valid_coord(lat, lon):
        return None

    return {
        "source": "photo_exif",
        "lat": round(lat, 6),
        "lon": round(lon, 6),
        "accuracy_m": None,
        "fix_age_s": None,
        "captured_at": datetime.now(timezone.utc).isoformat(),
        "confirmed": False,
        "needs_manual_selection": False,
    }


def resolve_location(
    image_path: str | Path,
    browser_gps: dict[str, Any] | None = None,
    manual_pin: dict[str, Any] | None = None,
    max_accuracy_m: float = DEFAULT_MAX_ACCURACY_M,
    max_age_s: float = DEFAULT_MAX_AGE_S,
) -> dict[str, Any]:
    """Resolve the best available location for a complaint photo.

    Order:
    1. Confirmed manual pin (if the user explicitly confirmed one on the map)
    2. Validated Browser GPS (accuracy & freshness within limits)
    3. Photo EXIF GPS fallback (from image metadata)
    4. Unavailable -> flags needs_manual_selection=True
    """
    if manual_pin and is_valid_coord(manual_pin.get("lat"), manual_pin.get("lon")):
        return {
            "source": "manual_pin",
            "lat": round(float(manual_pin["lat"]), 6),
            "lon": round(float(manual_pin["lon"]), 6),
            "accuracy_m": None,
            "fix_age_s": None,
            "captured_at": manual_pin.get("captured_at") or datetime.now(timezone.utc).isoformat(),
            "confirmed": bool(manual_pin.get("confirmed", True)),
            "needs_manual_selection": False,
            "reason": "Location set manually via map pin.",
        }

    browser_check = validate_browser_gps(browser_gps, max_accuracy_m=max_accuracy_m, max_age_s=max_age_s)
    if browser_check["valid"]:
        loc = browser_check["location"]
        loc["reason"] = browser_check["reason"]
        return loc

    exif_loc = extract_exif_gps(image_path)
    if exif_loc is not None:
        exif_loc["reason"] = (
            f"Browser GPS unavailable ({browser_check['reason']}); extracted fallback coordinates from photo EXIF."
        )
        return exif_loc

    return {
        "source": "unavailable",
        "lat": None,
        "lon": None,
        "accuracy_m": None,
        "fix_age_s": None,
        "captured_at": datetime.now(timezone.utc).isoformat(),
        "confirmed": False,
        "needs_manual_selection": True,
        "reason": f"{browser_check['reason']} No valid EXIF GPS found in photo; manual map selection required.",
    }
