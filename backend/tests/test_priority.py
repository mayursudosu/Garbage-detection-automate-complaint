import pytest

from ai.priority import assign_priority, median_priority, overall_priority_from_detections


@pytest.mark.parametrize(
    "area_ratio, expected",
    [(0.002, "low"), (0.03, "medium"), (0.20, "high")],
)
def test_band_from_area(area_ratio, expected):
    out = assign_priority(area_ratio=area_ratio, pile_count=1, confidence=0.9)
    assert out["priority"] == expected
    assert out["needs_review"] is False
    assert out["signals"]["area_band"] == expected


@pytest.mark.parametrize("piles, expected", [(4, "medium"), (8, "high")])
def test_pile_count_raises_small_area(piles, expected):
    out = assign_priority(area_ratio=0.002, pile_count=piles, confidence=0.9)
    assert out["priority"] == expected
    assert out["signals"]["count_band"] == expected


def test_higher_band_wins_area_over_count():
    assert assign_priority(area_ratio=0.2, pile_count=4, confidence=0.9)["priority"] == "high"


@pytest.mark.parametrize("area_ratio", [0.0100, 0.0095, 0.050, 0.0530])
def test_near_area_boundary_needs_review(area_ratio):
    assert assign_priority(area_ratio=area_ratio, pile_count=1, confidence=0.9)["needs_review"] is True


@pytest.mark.parametrize("piles", [3, 6])
def test_exact_pile_thresholds_need_review(piles):
    assert assign_priority(area_ratio=0.03, pile_count=piles, confidence=0.9)["needs_review"] is True


def test_low_confidence_needs_review():
    out = assign_priority(area_ratio=0.03, pile_count=1, confidence=0.3)
    assert out["priority"] == "medium"
    assert out["needs_review"] is True
    assert "confidence" in out["reason"].lower()


@pytest.mark.parametrize(
    "kwargs",
    [{"area_ratio": None}, {"area_ratio": 0.2, "cutoff_at_edge": True}, {"area_ratio": -1.0}],
)
def test_not_rated_cases(kwargs):
    out = assign_priority(**kwargs)
    assert out["priority"] == "not_rated"
    assert out["needs_review"] is True


def test_overall_priority_takes_highest_detection():
    dets = [{"priority": "low"}, {"priority": "high"}, {"priority": "not_rated"}]
    assert overall_priority_from_detections(dets) == "high"
    assert overall_priority_from_detections([]) == "not_rated"


@pytest.mark.parametrize(
    "bands, expected",
    [
        (["low", "medium", "high"], "medium"),
        (["high", "low", "low"], "low"),  # one close-up frame must not drag it to high
        (["high", "not_rated"], "high"),  # unrated photos are ignored
        (["low", "high"], "high"),  # even count -> upper middle
        (["not_rated", "not_rated"], "not_rated"),
        ([], "not_rated"),
    ],
)
def test_median_priority(bands, expected):
    assert median_priority(bands) == expected
