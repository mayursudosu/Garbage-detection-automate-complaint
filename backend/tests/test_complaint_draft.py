from services.complaint_draft import build_complaint_draft

RESULT = {
    "job_id": "job-1",
    "reportable_garbage": True,
    "needs_review": False,
    "overall_priority": "high",
    "pile_count": 2,
    "detections": [
        {"label": "garbage pile", "matched_labels": ["plastic bag", "garbage pile"]},
        {"label": "debris", "matched_labels": []},
    ],
    "metrics": {"union_area_ratio": 0.1234},
    "location": {
        "lat": 12.9716,
        "lon": 77.5946,
        "accuracy_m": 8.4,
        "source": "browser_gps",
        "captured_at": "2026-12-07T04:30:00+00:00",
    },
    "overlay_remote_path": "results/job-1/overlay.png",
}
COMPLAINT = {
    "code": "CS-1001",
    "title": "Near the bus stop",
    "created_at": "2026-12-07T04:31:00+00:00",
    "photo_paths": ["u/CS-1001/0.jpg", "u/CS-1001/1.jpg"],
}
ADDRESS = {"display_name": "12th Main, Indiranagar, Bengaluru", "road": "12th Main", "suburb": "Indiranagar", "city": "Bengaluru"}
WARD = {"ward": {"name": "Indiranagar", "number": 80}, "near_boundary": False}


def build(**kw):
    args = {"result": RESULT, "complaint": COMPLAINT, "address": ADDRESS, "ward_info": WARD}
    args.update(kw)
    return build_complaint_draft(**args)


def test_not_reportable_gives_no_draft():
    assert build(result={**RESULT, "reportable_garbage": False}) is None


def test_full_draft_contents():
    d = build()
    assert d["needs_review"] is False and d["review_reasons"] == []
    assert d["subject"] == "Uncleared roadside garbage at Indiranagar [CS-1001]"
    body = d["body"]
    assert "Reference: CS-1001" in body
    assert "Address: 12th Main, Indiranagar, Bengaluru" in body
    assert "Ward: 80 - Indiranagar" in body
    assert "GPS: 12.971600, 77.594600 (accuracy about 8 m)" in body
    assert "Observed on: 07 Dec 2026, 10:00 AM IST" in body
    assert "Detected: 2 piles (garbage pile, plastic bag, debris)" in body
    assert "Citizen's note: Near the bus stop" in body
    assert "2 photos of the site are attached." in body
    f = d["fields"]
    assert f["coverage_percent"] == 12.3
    assert f["photo_count"] == 2 and f["photo_path"] == "u/CS-1001/0.jpg"
    assert f["maps_link"] == "https://www.google.com/maps?q=12.971600,77.594600"


def test_single_legacy_photo_and_default_title():
    d = build(complaint={"code": "CS-1", "title": "Roadside garbage reported via photo", "photo_path": "u/a.jpg"})
    assert "A photo of the site is attached." in d["body"]
    assert "Citizen's note" not in d["body"]
    assert d["fields"]["photo_paths"] == ["u/a.jpg"]


def test_missing_enrichment_is_flagged_not_guessed():
    d = build(address=None, ward_info={"ward": None, "near_boundary": False})
    assert d["needs_review"] is True
    reasons = " ".join(d["review_reasons"])
    assert "address" in reasons and "outside the known ward" in reasons
    assert "Address:" not in d["body"] and "Ward:" not in d["body"]
    assert d["subject"].endswith("at reported location [CS-1001]")


def test_ai_review_and_ward_boundary_flags():
    d = build(result={**RESULT, "needs_review": True}, ward_info={**WARD, "near_boundary": True})
    assert len(d["review_reasons"]) == 2


def test_no_ward_file_means_no_ward_warning():
    d = build(ward_info=None)
    assert d["needs_review"] is False
