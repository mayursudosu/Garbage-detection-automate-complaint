from pathlib import Path

import pytest

import worker
from conftest import FakeSupabase

USER = "11111111-1111-1111-1111-111111111111"


def job(**kw):
    base = {
        "id": "job-1",
        "code": "CS-1",
        "user_id": USER,
        "lat": 12.9716,
        "lon": 77.5946,
        "created_at": "2026-12-07T10:00:00+00:00",
        "photo_paths": [f"{USER}/CS-1/0.jpg"],
        "processing_attempts": 0,
    }
    base.update(kw)
    return base


RESULT = {"reportable_garbage": True, "location": {"lat": 12.9716, "lon": 77.5946}}


# ---------------------------------------------------------------- queue handling


def test_lock_job_only_if_still_pending():
    client = FakeSupabase(lambda q: [{"id": "job-1"}])
    assert worker.lock_job(client, "job-1", attempts=1) is True
    q = client.updates()[0]
    assert q.payload["processing_status"] == "processing" and q.payload["processing_attempts"] == 2
    assert q.filter_value("eq", "processing_status") == "pending"

    assert worker.lock_job(FakeSupabase(lambda q: []), "job-1", 0) is False  # another worker won


def test_reclaim_stale_jobs_fails_exhausted_and_requeues_rest():
    client = FakeSupabase()
    worker.reclaim_stale_jobs(client, timeout_sec=600, max_attempts=3)
    failed, requeued, emails = client.updates()
    assert failed.payload["processing_status"] == "failed"
    assert failed.filter_value("gte", "processing_attempts") == 3
    assert requeued.payload == {"processing_status": "pending"}
    assert requeued.filter_value("lt", "processing_attempts") == 3
    # e-mails stuck in 'sending' by a crashed worker go back to the queue
    assert emails.payload == {"email_status": "queued"}
    assert emails.filter_value("eq", "email_status") == "sending"


# ---------------------------------------------------------------- duplicates


def nearby_original(q):
    if q.op == "select" and q.columns and "duplicate_of" in q.columns:
        return [{"id": "orig", "code": "CS-0", "lat": 12.97161, "lon": 77.5946, "status": "ongoing", "duplicate_of": None, "created_at": "2026-12-01T00:00:00+00:00"}]
    return []


def test_check_duplicate_links_to_original():
    out = worker.check_duplicate(FakeSupabase(nearby_original), job(), RESULT, radius_m=40)
    assert out["duplicate_of"] == "orig" and out["duplicate_of_code"] == "CS-0"
    assert out["duplicate_distance_m"] < 5
    assert "CS-0" in out["authority_note"]


@pytest.mark.parametrize(
    "result, radius",
    [({**RESULT, "reportable_garbage": False}, 40), (RESULT, 0), ({"reportable_garbage": True, "location": {}}, 40)],
)
def test_check_duplicate_skipped(result, radius):
    j = job(lat=None, lon=None) if not result.get("location") else job()
    assert worker.check_duplicate(FakeSupabase(nearby_original), j, result, radius) == {}


def test_check_duplicate_error_never_fails_job():
    client = FakeSupabase(nearby_original)
    client.fail_on = lambda q: True
    assert worker.check_duplicate(client, job(), RESULT, 40) == {}


# ---------------------------------------------------------------- enrichment


def test_enrich_and_draft(monkeypatch):
    monkeypatch.setattr(worker, "reverse_geocode", lambda lat, lon: {"display_name": "MG Road, Bengaluru", "road": "MG Road"})
    monkeypatch.setattr(worker, "build_complaint_draft", lambda *a, **k: {"subject": "s"})
    out = worker.enrich_and_draft(job(), dict(RESULT), ward_lookup=None)
    assert out["address"] == "MG Road, Bengaluru"
    assert out["complaint_draft"] == {"subject": "s"} and out["draft_status"] == "draft"

    no_draft = worker.enrich_and_draft(job(), dict(RESULT), ward_lookup=None, make_draft=False)
    assert "complaint_draft" not in no_draft and no_draft["address"] == "MG Road, Bengaluru"


def test_enrich_failure_is_swallowed(monkeypatch):
    def boom(*a):
        raise RuntimeError("nominatim down")

    monkeypatch.setattr(worker, "reverse_geocode", boom)
    assert worker.enrich_and_draft(job(), dict(RESULT), None) == {}


# ---------------------------------------------------------------- process_one_job


class FakeStorage:
    def __init__(self, tmp: Path):
        self.tmp, self.downloaded, self.uploaded = tmp, [], []

    def download_complaint_photo(self, remote_path, job_id, dest_name=None):
        self.downloaded.append(remote_path)
        p = self.tmp / (dest_name or "input.jpg")
        p.write_bytes(b"x")
        return p

    def upload_artifact(self, local_path, remote_path, content_type="image/png"):
        self.uploaded.append(remote_path)
        return remote_path


class FakeProcessor:
    def __init__(self, result=None, error=None):
        self.result, self.error, self.calls = result, error, []

    def process_images(self, image_paths, job_id, browser_gps=None, manual_pin=None):
        self.calls.append(image_paths)
        if self.error:
            raise self.error
        return self.result


def queue_with(j):
    def responder(q):
        if q.op == "select" and q.columns == "*":
            return [j]
        if q.op == "update" and q.payload.get("processing_status") == "processing":
            return [{"id": j["id"]}]
        return []

    return FakeSupabase(responder)


def ai_result(job_id="job-1"):
    overlay = f"outputs/{job_id}/overlay.png"
    return {
        "garbage_detected": True,
        "reportable_garbage": True,
        "overall_priority": "high",
        "needs_review": False,
        "photo_count": 1,
        "pile_count": 1,
        "location": {"lat": 12.9716, "lon": 77.5946},
        "photos": [{"overlay_path": overlay}],
        "detections": [{"mask_path": f"outputs/{job_id}/mask_0.png"}],
    }


def final_update(client):
    return [q for q in client.updates() if q.payload.get("processing_status") in ("completed", "failed")][-1]


def test_process_one_job_success(tmp_path, monkeypatch):
    monkeypatch.setattr(worker, "enrich_and_draft", lambda *a, **k: {"address": "MG Road"})
    client, storage = queue_with(job()), FakeStorage(tmp_path)
    assert worker.process_one_job(client, FakeProcessor(ai_result()), storage, duplicate_radius_m=0) is True

    done = final_update(client).payload
    assert done["processing_status"] == "completed" and done["priority"] == "high"
    assert done["address"] == "MG Road"
    assert storage.downloaded == [f"{USER}/CS-1/0.jpg"]
    assert storage.uploaded == ["results/job-1/overlay.png", "results/job-1/mask_0.png"]


def test_process_one_job_rejects_foreign_photo_paths(tmp_path):
    other = "22222222-2222-2222-2222-222222222222"
    for bad in ([f"{other}/x/0.jpg"], [f"{USER}/../{other}/0.jpg"]):
        client, storage, proc = queue_with(job(photo_paths=bad)), FakeStorage(tmp_path), FakeProcessor(ai_result())
        worker.process_one_job(client, proc, storage)
        failed = final_update(client).payload
        assert failed["processing_status"] == "failed" and "outside the owner's folder" in failed["processing_error"]
        assert storage.downloaded == [] and proc.calls == []


def test_process_one_job_marks_failure(tmp_path):
    client = queue_with(job())
    worker.process_one_job(client, FakeProcessor(error=RuntimeError("CUDA out of memory")), FakeStorage(tmp_path))
    failed = final_update(client).payload
    assert failed == {"processing_status": "failed", "processing_error": "CUDA out of memory"}


def test_process_one_job_survives_failed_status_update(tmp_path):
    client = queue_with(job())
    client.fail_on = lambda q: q.op == "update" and q.payload.get("processing_status") == "failed"
    # Must not raise: the stale-job reclaim will pick the job up later.
    assert worker.process_one_job(client, FakeProcessor(error=RuntimeError("boom")), FakeStorage(tmp_path)) is True


def test_process_one_job_duplicate_skips_draft(tmp_path, monkeypatch):
    seen = {}

    def fake_enrich(j, r, w, make_draft=True):
        seen["make_draft"] = make_draft
        return {}

    monkeypatch.setattr(worker, "enrich_and_draft", fake_enrich)
    monkeypatch.setattr(worker, "check_duplicate", lambda *a: {"duplicate_of": "orig", "duplicate_of_code": "CS-0"})
    client = queue_with(job())
    worker.process_one_job(client, FakeProcessor(ai_result()), FakeStorage(tmp_path), duplicate_radius_m=40)
    assert seen["make_draft"] is False
    assert final_update(client).payload["duplicate_of"] == "orig"


def test_empty_queue():
    assert worker.process_one_job(FakeSupabase(), FakeProcessor(), FakeStorage(Path("."))) is False
