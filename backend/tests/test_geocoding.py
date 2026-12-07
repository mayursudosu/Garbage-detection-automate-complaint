import json

import pytest
import requests

from services import geocoding
from services.geocoding import WardLookup

# Two adjacent 0.01° square wards; ward A has a hole.
SQUARE_A = [[77.0, 12.0], [77.01, 12.0], [77.01, 12.01], [77.0, 12.01], [77.0, 12.0]]
HOLE_A = [[77.004, 12.004], [77.006, 12.004], [77.006, 12.006], [77.004, 12.006], [77.004, 12.004]]
SQUARE_B = [[77.01, 12.0], [77.02, 12.0], [77.02, 12.01], [77.01, 12.01], [77.01, 12.0]]


@pytest.fixture
def wards(tmp_path):
    data = {
        "type": "FeatureCollection",
        "features": [
            {"properties": {"ward_name": "Alpha", "ward_no": 1}, "geometry": {"type": "Polygon", "coordinates": [SQUARE_A, HOLE_A]}},
            {"properties": {"name": "Beta"}, "geometry": {"type": "MultiPolygon", "coordinates": [[SQUARE_B]]}},
            {"properties": {"name": "Point"}, "geometry": {"type": "Point", "coordinates": [77, 12]}},
        ],
    }
    path = tmp_path / "wards.geojson"
    path.write_text(json.dumps(data))
    return WardLookup(path)


def test_loads_polygons_and_skips_other_geometry(wards):
    assert [w["name"] for w in wards.wards] == ["Alpha", "Beta"]


def test_find(wards):
    assert wards.find(12.002, 77.002) == {"name": "Alpha", "number": 1}
    assert wards.find(12.002, 77.015) == {"name": "Beta", "number": None}
    assert wards.find(12.005, 77.005) is None  # inside the hole
    assert wards.find(13.0, 77.0) is None


def test_lookup_near_boundary(wards):
    assert wards.lookup(12.002, 77.002, accuracy_m=50)["near_boundary"] is False
    # ~10 m from the Alpha/Beta border with 50 m accuracy -> ambiguous
    assert wards.lookup(12.005, 77.0099, accuracy_m=50)["near_boundary"] is True
    assert wards.lookup(12.005, 77.0099)["near_boundary"] is False  # no accuracy given


def test_load_from_env(monkeypatch, tmp_path):
    monkeypatch.delenv("WARD_GEOJSON_PATH", raising=False)
    assert geocoding.load_ward_lookup_from_env() is None
    monkeypatch.setenv("WARD_GEOJSON_PATH", str(tmp_path / "missing.geojson"))
    assert geocoding.load_ward_lookup_from_env() is None


class FakeResp:
    def __init__(self, payload, status=200):
        self.payload, self.status = payload, status

    def raise_for_status(self):
        if self.status >= 400:
            raise requests.HTTPError(f"{self.status}")

    def json(self):
        return self.payload


@pytest.fixture
def nominatim(monkeypatch):
    """Fake Nominatim: set .response, read .calls."""
    state = type("S", (), {"calls": [], "response": None})()

    def fake_get(url, params=None, headers=None, timeout=None):
        state.calls.append({"url": url, "params": params, "headers": headers})
        if isinstance(state.response, Exception):
            raise state.response
        return state.response

    monkeypatch.setattr(geocoding.requests, "get", fake_get)
    monkeypatch.setattr(geocoding, "NOMINATIM_MIN_INTERVAL_SEC", 0)
    monkeypatch.setattr(geocoding, "_address_cache", {})
    return state


def test_reverse_geocode_parses_and_caches(nominatim):
    nominatim.response = FakeResp(
        {"display_name": "12th Main, Bengaluru", "address": {"road": "12th Main", "city_district": "East", "town": "Bengaluru", "postcode": "560038"}}
    )
    out = geocoding.reverse_geocode(12.9716, 77.5946)
    assert out["display_name"] == "12th Main, Bengaluru"
    assert out["road"] == "12th Main" and out["suburb"] == "East" and out["city"] == "Bengaluru"
    assert nominatim.calls[0]["headers"]["User-Agent"]
    geocoding.reverse_geocode(12.971601, 77.594601)  # same 5-decimal key -> cached
    assert len(nominatim.calls) == 1


def test_reverse_geocode_network_error_not_cached(nominatim):
    nominatim.response = requests.ConnectionError("offline")
    assert geocoding.reverse_geocode(12.0, 77.0) is None
    nominatim.response = FakeResp({"display_name": "x", "address": {}})
    assert geocoding.reverse_geocode(12.0, 77.0)["display_name"] == "x"  # retried


def test_reverse_geocode_api_error(nominatim):
    nominatim.response = FakeResp({"error": "Unable to geocode"})
    assert geocoding.reverse_geocode(12.0, 77.0) is None
    nominatim.response = FakeResp({}, status=503)
    assert geocoding.reverse_geocode(13.0, 77.0) is None
