import json

import pytest

from conftest import FakeDetector
from services import job_processor
from services.job_processor import JobProcessor

GPS = {"lat": 12.9716, "lon": 77.5946, "accuracy_m": 10, "fix_age_s": 1}


@pytest.fixture
def outputs(tmp_path, monkeypatch):
    # Result paths are stored relative to BACKEND_DIR; keep everything in tmp.
    monkeypatch.setattr(job_processor, "BACKEND_DIR", tmp_path)
    return tmp_path / "outputs"


def run(detector, paths, outputs, **kw):
    return JobProcessor(detector=detector, outputs_dir=outputs).process_images(paths, job_id="job-1", browser_gps=GPS, **kw)


def test_single_photo_pipeline(make_image, outputs):
    # 200x100 image, one 30x30 pile (4.5% of frame) well inside the edges
    result = run(FakeDetector([[(30, 80, 30, 0.9)]]), [make_image()], outputs)

    assert result["photo_count"] == 1
    assert result["garbage_detected"] is True and result["reportable_garbage"] is True
    assert result["pile_count"] == 1
    det = result["detections"][0]
    assert det["area_ratio"] == 0.045 and det["priority"] == "medium" and det["cutoff_at_edge"] is False
    assert result["overall_priority"] == "medium"
    assert result["location"]["source"] == "browser_gps"
    assert result["model_versions"] == {"detector": "fake-sam3"}

    job_dir = outputs / "job-1"
    assert (job_dir / "mask_0.png").is_file() and (job_dir / "overlay.png").is_file()
    saved = json.loads((job_dir / "result.json").read_text())
    assert saved["overall_priority"] == "medium"


def test_no_garbage(make_image, outputs):
    result = run(FakeDetector([[]]), [make_image()], outputs)
    assert result["garbage_detected"] is False and result["reportable_garbage"] is False
    assert result["overall_priority"] == "not_rated" and result["overlay_path"] is None


def test_multi_photo_aggregation(make_image, outputs):
    detector = FakeDetector(
        [
            [(10, 10, 60, 0.9)],  # 18% -> high
            [(30, 80, 30, 0.9), (5, 5, 5, 0.8)],  # medium, 2 piles
            [],  # nothing found in this angle
        ]
    )
    paths = [make_image(f"p{i}.jpg") for i in range(3)]
    result = run(detector, paths, outputs)

    assert detector.calls == 3
    assert result["photo_count"] == 3
    assert result["pile_count"] == 2  # max, not sum
    assert result["overall_priority"] == "high"  # median of rated [medium, high] -> upper middle
    assert "2 of 3 photo(s)" in result["report_reason"]
    assert {d["photo_index"] for d in result["detections"]} == {0, 1}
    for i in range(3):
        assert (outputs / "job-1" / f"photo_{i}").is_dir()  # per-photo folders when multi


def test_missing_location_flags_review(make_image, outputs):
    proc = JobProcessor(detector=FakeDetector([[(30, 80, 30, 0.9)]]), outputs_dir=outputs)
    result = proc.process_images([make_image()], job_id="j")
    assert result["location"]["needs_manual_selection"] is True
    assert result["needs_review"] is True


def test_large_photo_is_downscaled(make_image, outputs):
    result = run(FakeDetector([[]]), [make_image(size=(3200, 1600))], outputs)
    assert result["image_size"] == {"width": 1600, "height": 800, "scale": 0.5}


def test_input_errors(make_image, outputs, tmp_path):
    proc = JobProcessor(detector=FakeDetector([[]]), outputs_dir=outputs)
    with pytest.raises(ValueError):
        proc.process_images([], job_id="j")
    with pytest.raises(FileNotFoundError):
        proc.process_images([tmp_path / "nope.jpg"], job_id="j")
