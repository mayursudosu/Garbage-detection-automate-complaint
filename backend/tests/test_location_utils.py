import math

import pytest
from PIL import Image

from location_utils import extract_exif_gps, is_valid_coord, resolve_location, validate_browser_gps

GOOD_GPS = {"lat": 12.9716, "lon": 77.5946, "accuracy_m": 12.0, "fix_age_s": 2.0}


@pytest.mark.parametrize(
    "lat, lon, ok",
    [
        (12.97, 77.59, True),
        (0, 0, False),  # null island
        (91, 10, False),
        (10, 181, False),
        (math.nan, 10, False),
        ("abc", 10, False),
        (None, None, False),
        ("12.5", "77.1", True),
    ],
)
def test_is_valid_coord(lat, lon, ok):
    assert is_valid_coord(lat, lon) is ok


def test_browser_gps_valid():
    out = validate_browser_gps(GOOD_GPS)
    assert out["valid"] is True
    loc = out["location"]
    assert loc["source"] == "browser_gps" and loc["confirmed"] is True
    assert loc["lat"] == 12.9716 and loc["accuracy_m"] == 12.0


@pytest.mark.parametrize(
    "patch, word",
    [
        ({"accuracy_m": 120}, "accuracy"),
        ({"fix_age_s": 60}, "age"),
        ({"accuracy_m": None}, "invalid"),
        ({"lat": 0, "lon": 0}, "coordinates"),
    ],
)
def test_browser_gps_rejected(patch, word):
    out = validate_browser_gps({**GOOD_GPS, **patch})
    assert out["valid"] is False
    assert word in out["reason"].lower()


def test_browser_gps_missing():
    assert validate_browser_gps(None)["valid"] is False


def exif_with_gps(lat_dms, lat_ref, lon_dms, lon_ref):
    exif = Image.Exif()
    exif[0x8825] = {1: lat_ref, 2: lat_dms, 3: lon_ref, 4: lon_dms}
    return exif


def test_extract_exif_gps(make_image):
    path = make_image(exif=exif_with_gps((12.0, 58.0, 18.0), "N", (77.0, 35.0, 42.0), "E"))
    loc = extract_exif_gps(path)
    assert loc is not None and loc["source"] == "photo_exif"
    assert loc["lat"] == pytest.approx(12.971667, abs=1e-5)
    assert loc["lon"] == pytest.approx(77.595, abs=1e-5)
    assert loc["confirmed"] is False


def test_extract_exif_gps_southern_western(make_image):
    path = make_image(exif=exif_with_gps((33.0, 52.0, 0.0), "S", (151.0, 12.0, 0.0), "W"))
    loc = extract_exif_gps(path)
    assert loc["lat"] < 0 and loc["lon"] < 0


def test_extract_exif_gps_absent(make_image, tmp_path):
    assert extract_exif_gps(make_image()) is None
    assert extract_exif_gps(tmp_path / "missing.jpg") is None


def test_resolve_prefers_manual_pin(make_image):
    loc = resolve_location(make_image(), browser_gps=GOOD_GPS, manual_pin={"lat": 13.0, "lon": 77.6})
    assert loc["source"] == "manual_pin" and loc["needs_manual_selection"] is False


def test_resolve_uses_browser_gps(make_image):
    assert resolve_location(make_image(), browser_gps=GOOD_GPS)["source"] == "browser_gps"


def test_resolve_falls_back_to_exif(make_image):
    path = make_image(exif=exif_with_gps((12.0, 58.0, 18.0), "N", (77.0, 35.0, 42.0), "E"))
    loc = resolve_location(path, browser_gps={**GOOD_GPS, "accuracy_m": 500})
    assert loc["source"] == "photo_exif"
    assert "accuracy" in loc["reason"]


def test_resolve_unavailable(make_image):
    loc = resolve_location(make_image())
    assert loc["source"] == "unavailable"
    assert loc["lat"] is None and loc["needs_manual_selection"] is True
