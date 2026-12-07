import numpy as np

from ai.volume_estimator import estimate_pile_volume
from conftest import square_mask
from utils.validation import is_reportable_garbage


def test_empty_mask():
    out = estimate_pile_volume(None, np.zeros((10, 10), dtype=bool))
    assert out["area_ratio"] == 0.0 and out["area_px"] == 0 and out["cutoff_at_edge"] is False


def test_area_ratio_of_inner_square():
    out = estimate_pile_volume(None, square_mask(100, 100, 40, 40, 10))
    assert out["area_px"] == 100
    assert out["area_ratio"] == 0.01
    assert out["cutoff_at_edge"] is False
    assert out["estimated_visible_volume_m3"] is None


def test_pile_touching_edge_is_cut_off():
    assert estimate_pile_volume(None, square_mask(100, 100, 0, 30, 10))["cutoff_at_edge"] is True
    assert estimate_pile_volume(None, square_mask(100, 100, 30, 90, 10))["cutoff_at_edge"] is True


def det(conf):
    return {"confidence": conf}


def test_no_detections_not_reportable():
    ok, reason = is_reportable_garbage([], 0.0)
    assert not ok and "No garbage" in reason


def test_low_confidence_not_reportable():
    ok, reason = is_reportable_garbage([det(0.2)], 0.3)
    assert not ok and "confidence" in reason


def test_tiny_single_detection_not_reportable():
    ok, reason = is_reportable_garbage([det(0.9)], 0.001)
    assert not ok and "too small" in reason


def test_tiny_but_several_detections_reportable():
    ok, _ = is_reportable_garbage([det(0.9), det(0.8)], 0.001)
    assert ok


def test_normal_detection_reportable():
    ok, reason = is_reportable_garbage([det(0.9)], 0.05)
    assert ok and "confirmed" in reason
