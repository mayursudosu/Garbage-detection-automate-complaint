"""Automated tests for Complaint Progress Tracking & Custom Admin Updates."""

from __future__ import annotations

import base64
import http.server
import json
import threading
import urllib.error
import urllib.request
from pathlib import Path

import pytest

import serve_frontend

ROOT = Path(__file__).resolve().parent.parent.parent
SCHEMA_SQL = ROOT / "backend" / "supabase_schema.sql"
ADMIN_JS = ROOT / "frontend" / "admin.js"
DATA_JS = ROOT / "frontend" / "data.js"
CITIZEN_JS = ROOT / "frontend" / "citizen_features.js"

SAMPLE_UUID = "11111111-2222-3333-4444-555555555555"
TINY_JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"


def test_schema_defines_progress_table_rls_immutability_and_rpcs():
    sql = SCHEMA_SQL.read_text(encoding="utf-8")
    for snippet in (
        "create table if not exists public.complaint_progress_updates",
        "idx_progress_updates_idempotency",
        "alter table public.complaint_progress_updates enable row level security",
        "Citizens read published progress updates on own complaints",
        "prevent_progress_update_mutation",
        "trg_progress_updates_immutable",
        "function public.admin_publish_progress_update(",
        "function public.admin_list_progress_updates(",
        "function public.citizen_list_progress_updates(",
        "(storage.foldername(name))[1] in ('results', 'progress')",
        "elsif new.event_type = 'admin_progress_update' then",
        "'progress_update'",
        "grant select, update on public.citizen_notifications to authenticated;",
        "grant select on public.complaint_progress_updates to authenticated;",
    ):
        assert snippet in sql, f"Missing expected SQL snippet: {snippet}"

    # Verify all 8 required standard statuses exist
    for stage in (
        "'submitted'",
        "'under_review'",
        "'acknowledged'",
        "'forwarded_to_department'",
        "'action_initiated'",
        "'cleanup_in_progress'",
        "'resolved'",
        "'reopened'",
    ):
        assert stage in sql, f"Missing standard status {stage} in schema"

    # Verify custom updates do NOT alter complaints.status
    assert "if p_update_type = 'standard' then" in sql


def test_frontend_admin_and_citizen_progress_wiring():
    admin_js = ADMIN_JS.read_text(encoding="utf-8")
    data_js = DATA_JS.read_text(encoding="utf-8")
    citizen_js = CITIZEN_JS.read_text(encoding="utf-8")

    for snippet in (
        "STANDARD_PROGRESS_STAGES",
        "admin_publish_progress_update",
        "admin_list_progress_updates",
        "/admin-api/upload-progress-photo",
        "p_idempotency_key",
        "progress-mode-btn",
    ):
        assert snippet in admin_js, f"Missing {snippet} in frontend/admin.js"

    assert "fetchCitizenProgressUpdates" in data_js
    assert "citizen_list_progress_updates" in data_js

    for snippet in (
        "fetchCitizenProgressUpdates",
        "ct-latest-banner",
        "ct-pill-standard",
        "ct-pill-custom",
        "ct-progress-photos",
    ):
        assert snippet in citizen_js, f"Missing {snippet} in frontend/citizen_features.js"


@pytest.fixture
def local_server(monkeypatch):
    uploads = []

    def fake_load_dotenv(_path):
        return {
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_ANON_KEY": "anon-key",
            "SUPABASE_SERVICE_ROLE_KEY": "service-key",
            "SUPABASE_STORAGE_BUCKET": "complaint-photo",
        }

    def fake_supabase_post(url, key, payload):
        if url.endswith("/rpc/admin_whoami"):
            if payload.get("p_token") != "valid-admin-token":
                raise urllib.error.HTTPError(url, 401, "Unauthorized", {}, None)
            return {"admin": "chief"}
        if "/storage/v1/object/sign/" in url:
            paths = payload.get("paths") or []
            return [{"path": p, "signedURL": f"/object/sign/complaint-photo/{p}?token=abc"} for p in paths]
        return {}

    def fake_upload_bytes(url, key, raw, content_type):
        uploads.append((url, content_type, len(raw)))
        return {"Key": url}

    monkeypatch.setattr(serve_frontend, "load_dotenv", fake_load_dotenv)
    monkeypatch.setattr(serve_frontend, "_supabase_post", fake_supabase_post)
    monkeypatch.setattr(serve_frontend, "_supabase_upload_bytes", fake_upload_bytes)

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), serve_frontend.CleanStreetHandler)
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{port}", uploads
    server.shutdown()


def _post_json(url: str, payload: dict) -> tuple[int, dict]:
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        method="POST",
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read().decode("utf-8"))


def test_upload_progress_photo_auth_validation_and_success(local_server):
    base_url, uploads = local_server
    endpoint = f"{base_url}/admin-api/upload-progress-photo"

    # 1. Invalid admin session rejected with 401
    code, body = _post_json(
        endpoint,
        {
            "token": "bad-token",
            "complaint_id": SAMPLE_UUID,
            "content_type": "image/jpeg",
            "data_base64": base64.b64encode(TINY_JPEG).decode(),
        },
    )
    assert code == 401

    # 2. Invalid complaint UUID rejected with 400
    code, _ = _post_json(
        endpoint,
        {
            "token": "valid-admin-token",
            "complaint_id": "../etc/passwd",
            "content_type": "image/jpeg",
            "data_base64": base64.b64encode(TINY_JPEG).decode(),
        },
    )
    assert code == 400

    # 3. Disallowed MIME type rejected with 400
    code, _ = _post_json(
        endpoint,
        {
            "token": "valid-admin-token",
            "complaint_id": SAMPLE_UUID,
            "content_type": "application/javascript",
            "data_base64": base64.b64encode(b"alert(1)").decode(),
        },
    )
    assert code == 400

    # 4. Spoofed magic bytes rejected with 400
    code, _ = _post_json(
        endpoint,
        {
            "token": "valid-admin-token",
            "complaint_id": SAMPLE_UUID,
            "content_type": "image/jpeg",
            "data_base64": base64.b64encode(b"not-a-real-jpeg").decode(),
        },
    )
    assert code == 400

    # 5. Valid JPEG upload succeeds and returns progress/<uuid>/... path + signed URL
    code, body = _post_json(
        endpoint,
        {
            "token": "valid-admin-token",
            "complaint_id": SAMPLE_UUID,
            "content_type": "image/jpeg",
            "data_base64": f"data:image/jpeg;base64,{base64.b64encode(TINY_JPEG).decode()}",
        },
    )
    assert code == 200
    assert body["path"].startswith(f"progress/{SAMPLE_UUID}/")
    assert body["path"].endswith(".jpg")
    assert "signed_url" in body and body["signed_url"].startswith("https://example.supabase.co/")
    assert len(uploads) == 1
