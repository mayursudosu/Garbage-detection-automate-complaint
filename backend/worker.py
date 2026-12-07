"""Background polling worker for CleanStreet AI processing.

Polls Supabase `complaints` table for rows with `processing_status = 'pending'`,
locks one job at a time, downloads the photo from Storage, runs JobProcessor
(SAM 3 + location validation), uploads masks/overlay, and updates the row.

Usage:
    python backend/worker.py            # continuous polling loop
    python backend/worker.py --once     # process at most one pending job and exit
"""

from __future__ import annotations

import argparse
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from ai.detector import GarbageDetector  # noqa: E402
from services.complaint_draft import build_complaint_draft  # noqa: E402
from services.duplicates import find_duplicate  # noqa: E402
from services.geocoding import WardLookup, load_ward_lookup_from_env, reverse_geocode  # noqa: E402
from services.job_processor import JobProcessor  # noqa: E402
from services.mailer import Mailer, NoRecipientError  # noqa: E402
from services.storage import StorageService  # noqa: E402
from services.supabase_client import create_supabase_client, load_worker_config  # noqa: E402


def fetch_next_pending_job(client: Any) -> dict[str, Any] | None:
    resp = (
        client.table("complaints")
        .select("*")
        .eq("processing_status", "pending")
        .order("created_at", desc=False)
        .limit(1)
        .execute()
    )
    rows = getattr(resp, "data", None) or []
    return rows[0] if rows else None


def reclaim_stale_jobs(client: Any, timeout_sec: int, max_attempts: int) -> None:
    """Recover jobs left in 'processing' by a worker that crashed or was killed.

    Jobs whose processing started more than ``timeout_sec`` ago are put back to
    'pending', unless they have already used ``max_attempts`` attempts, in which
    case they are marked 'failed' so a photo that keeps crashing the worker
    (e.g. GPU out-of-memory) cannot loop forever.
    """
    cutoff = (datetime.now(timezone.utc) - timedelta(seconds=timeout_sec)).isoformat()

    failed = (
        client.table("complaints")
        .update(
            {
                "processing_status": "failed",
                "processing_error": f"Worker stopped responding; gave up after {max_attempts} attempts.",
            }
        )
        .eq("processing_status", "processing")
        .lt("processing_started_at", cutoff)
        .gte("processing_attempts", max_attempts)
        .execute()
    )
    requeued = (
        client.table("complaints")
        .update({"processing_status": "pending"})
        .eq("processing_status", "processing")
        .lt("processing_started_at", cutoff)
        .lt("processing_attempts", max_attempts)
        .execute()
    )
    # E-mails left in 'sending' by a crashed worker go back to the queue.
    client.table("complaints").update({"email_status": "queued"}).eq("email_status", "sending").lt(
        "updated_at", cutoff
    ).execute()
    for label, resp in (("Re-queued", requeued), ("Failed", failed)):
        for row in getattr(resp, "data", None) or []:
            print(f"[worker] {label} stale job {row.get('id')}")


def lock_job(client: Any, job_id: str, attempts: int) -> bool:
    resp = (
        client.table("complaints")
        .update(
            {
                "processing_status": "processing",
                "processing_started_at": datetime.now(timezone.utc).isoformat(),
                "processing_attempts": attempts + 1,
            }
        )
        .eq("id", job_id)
        .eq("processing_status", "pending")
        .execute()
    )
    rows = getattr(resp, "data", None) or []
    return len(rows) > 0


def job_location(job: dict[str, Any], result: dict[str, Any]) -> tuple[float, float] | None:
    loc = result.get("location") or {}
    lat, lon = loc.get("lat"), loc.get("lon")
    if lat is None or lon is None:
        lat, lon = job.get("lat"), job.get("lon")
    if lat is None or lon is None:
        return None
    return float(lat), float(lon)


def check_duplicate(
    client: Any, job: dict[str, Any], result: dict[str, Any], radius_m: float
) -> dict[str, Any]:
    """Link this complaint to an open one nearby, if any. Never raises."""
    if not result.get("reportable_garbage") or radius_m <= 0:
        return {}
    point = job_location(job, result)
    if point is None:
        return {}
    try:
        match = find_duplicate(client, job, point[0], point[1], radius_m)
    except Exception as exc:  # duplicate check must never fail the AI job
        print(f"[worker] Duplicate check failed for job {job.get('id')}: {exc}")
        return {}
    if not match:
        return {}
    original, dist = match
    print(f"[worker] Job {job.get('id')} duplicates {original.get('code')} ({dist:.0f} m away)")
    return {
        "duplicate_of": original["id"],
        "duplicate_of_code": original.get("code"),
        "duplicate_distance_m": round(dist, 1),
        "authority_note": (
            f"Already reported nearby as {original.get('code')} ({dist:.0f} m away). "
            "Your report has been added to it; no separate complaint will be filed."
        ),
    }


def enrich_and_draft(
    job: dict[str, Any], result: dict[str, Any], ward_lookup: WardLookup | None, make_draft: bool = True
) -> dict[str, Any]:
    """Look up address/ward and build the complaint draft. Never raises."""
    updates: dict[str, Any] = {}
    loc = result.get("location") or {}
    lat, lon = loc.get("lat"), loc.get("lon")
    if lat is None or lon is None:
        lat, lon = job.get("lat"), job.get("lon")
    if lat is None or lon is None:
        return updates

    try:
        address = reverse_geocode(float(lat), float(lon))
        ward_info = (
            ward_lookup.lookup(float(lat), float(lon), loc.get("accuracy_m") or job.get("accuracy_m"))
            if ward_lookup
            else None
        )
        if address and address.get("display_name"):
            updates["address"] = address["display_name"]
        if ward_info and ward_info.get("ward"):
            w = ward_info["ward"]
            updates["ward"] = f"Ward {w['number']} - {w['name']}" if w.get("number") is not None else w["name"]
        result["enrichment"] = {"address": address, "ward": ward_info}

        draft = build_complaint_draft(result, job, address=address, ward_info=ward_info) if make_draft else None
        if draft:
            updates["complaint_draft"] = draft
            updates["draft_status"] = "draft"
            # Clean drafts are e-mailed automatically; flagged ones wait for the
            # citizen's approval (the DB trigger queues them on approve).
            if not draft.get("needs_review"):
                updates["email_status"] = "queued"
    except Exception as exc:  # enrichment must never fail the AI job
        print(f"[worker] Draft/enrichment failed for job {job.get('id')}: {exc}")
    return updates


def process_one_job(
    client: Any,
    processor: JobProcessor,
    storage: StorageService,
    ward_lookup: WardLookup | None = None,
    duplicate_radius_m: float = 0.0,
) -> bool:
    job = fetch_next_pending_job(client)
    if not job:
        return False

    job_id = str(job["id"])
    if not lock_job(client, job_id, int(job.get("processing_attempts") or 0)):
        return False

    print(f"[worker] Locked job {job_id}")
    try:
        photo_paths = [p for p in (job.get("photo_paths") or []) if p]
        if not photo_paths and job.get("photo_path"):
            photo_paths = [job["photo_path"]]
        if not photo_paths:
            raise ValueError(f"Job {job_id} has no photo_path")
        # The worker uses the service-role key (bypasses storage RLS), so only
        # accept photos from the complaint owner's own folder.
        owner_prefix = f"{job.get('user_id')}/"
        foreign = [p for p in photo_paths if not str(p).startswith(owner_prefix) or ".." in str(p)]
        if not job.get("user_id") or foreign:
            raise ValueError(f"Job {job_id} references photos outside the owner's folder")

        job_dir = BACKEND_DIR / "outputs" / job_id
        local_photos = [
            storage.download_complaint_photo(
                remote_path,
                job_id=job_id,
                dest_name=f"input_{index}{Path(remote_path).suffix or '.jpg'}",
            )
            for index, remote_path in enumerate(photo_paths)
        ]

        result = processor.process_images(
            image_paths=local_photos,
            job_id=job_id,
            browser_gps=job.get("browser_gps"),
            manual_pin=job.get("manual_pin"),
        )

        # Upload per-photo overlays & masks (paths are relative to outputs/<job_id>)
        for photo in result.get("photos", []):
            if photo.get("overlay_path"):
                local_overlay = BACKEND_DIR / photo["overlay_path"]
                remote_overlay = f"results/{job_id}/{local_overlay.relative_to(job_dir)}"
                storage.upload_artifact(local_overlay, remote_overlay, content_type="image/png")
                photo["overlay_remote_path"] = remote_overlay

        if result["photos"][0].get("overlay_remote_path"):
            result["overlay_remote_path"] = result["photos"][0]["overlay_remote_path"]

        for det in result.get("detections", []):
            local_mask = BACKEND_DIR / det["mask_path"]
            remote_mask = f"results/{job_id}/{local_mask.relative_to(job_dir)}"
            storage.upload_artifact(local_mask, remote_mask, content_type="image/png")
            det["mask_remote_path"] = remote_mask

        duplicate_updates = check_duplicate(client, job, result, duplicate_radius_m)
        # A duplicate gets address/ward but no draft: the original is the one to file.
        draft_updates = enrich_and_draft(job, result, ward_lookup, make_draft=not duplicate_updates)

        client.table("complaints").update(
            {
                **draft_updates,
                **duplicate_updates,
                "processing_status": "completed",
                "garbage_detected": result["garbage_detected"],
                "reportable_garbage": result["reportable_garbage"],
                "priority": result["overall_priority"],
                "needs_review": result["needs_review"],
                "ai_result": result,
            }
        ).eq("id", job_id).execute()

        print(
            f"[worker] Completed job {job_id} (garbage={result['garbage_detected']}, "
            f"photos={result['photo_count']}, piles={result['pile_count']})"
        )
        return True

    except Exception as exc:
        print(f"[worker] Error on job {job_id}: {exc}")
        try:
            client.table("complaints").update(
                {
                    "processing_status": "failed",
                    "processing_error": str(exc)[:500],
                }
            ).eq("id", job_id).execute()
        except Exception as update_exc:  # e.g. network blip; stale-job reclaim will retry it
            print(f"[worker] Could not mark job {job_id} as failed: {update_exc}")
        return True


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def send_queued_emails(client: Any, mailer: Mailer, storage: StorageService, limit: int = 5) -> int:
    """Send up to ``limit`` queued complaint e-mails. Returns how many were attempted."""
    resp = (
        client.table("complaints")
        .select("*")
        .eq("email_status", "queued")
        .is_("duplicate_of", "null")
        .order("updated_at", desc=False)
        .limit(limit * 4)
        .execute()
    )
    now = _utc_now()
    due = [
        r
        for r in (getattr(resp, "data", None) or [])
        if not r.get("email_next_attempt_at")
        or datetime.fromisoformat(str(r["email_next_attempt_at"]).replace("Z", "+00:00")) <= now
    ][:limit]

    attempted = 0
    for row in due:
        attempts = int(row.get("email_attempts") or 0) + 1
        claimed = (
            client.table("complaints")
            .update({"email_status": "sending", "email_attempts": attempts})
            .eq("id", row["id"])
            .eq("email_status", "queued")
            .execute()
        )
        if not (getattr(claimed, "data", None) or []):
            continue  # someone else took it, or the citizen un-approved it
        attempted += 1
        code = row.get("code") or row["id"]
        try:
            result = mailer.send_complaint(row, storage)
        except NoRecipientError as exc:
            print(f"[mail] {code}: {exc}")
            client.table("complaints").update(
                {"email_status": "skipped", "email_error": str(exc)[:500]}
            ).eq("id", row["id"]).execute()
            continue
        except Exception as exc:
            final = attempts >= mailer.cfg.max_attempts
            delay = mailer.cfg.retry_delay_sec * attempts
            print(f"[mail] {code}: send failed (attempt {attempts}): {exc}")
            client.table("complaints").update(
                {
                    "email_status": "failed" if final else "queued",
                    "email_error": str(exc)[:500],
                    "email_next_attempt_at": None if final else (now + timedelta(seconds=delay)).isoformat(),
                }
            ).eq("id", row["id"]).execute()
            continue

        sent_at = _utc_now().isoformat()
        update: dict[str, Any] = {
            "email_status": "sent",
            "email_to": result.to,
            "email_intended_to": result.intended_to,
            "email_sent_at": sent_at,
            "email_message_id": result.message_id,
            "email_test_mode": result.test_mode,
            "email_error": None,
            "email_next_attempt_at": None,
        }
        if not result.test_mode:
            # A real e-mail to the authority counts as filing the complaint.
            draft = dict(row.get("complaint_draft") or {})
            draft["filing"] = {
                "reference": result.message_id,
                "channel": "auto-email",
                "to": result.to,
                "at": sent_at,
                "opened_channels": draft.get("opened_channels") or [],
            }
            update["complaint_draft"] = draft
            update["draft_status"] = "filed"
        client.table("complaints").update(update).eq("id", row["id"]).execute()
        mode = "TEST e-mail" if result.test_mode else "E-mail"
        print(f"[mail] {code}: {mode} sent to {result.to} ({result.matched_by}, {result.attachment_count} attachments)")
    return attempted


def main() -> None:
    parser = argparse.ArgumentParser(description="CleanStreet Supabase AI worker.")
    parser.add_argument("--once", action="store_true", help="Process at most one pending job and exit.")
    parser.add_argument("--cpu", action="store_true", help="Force CPU execution.")
    args = parser.parse_args()

    cfg = load_worker_config()
    client = create_supabase_client(cfg)
    storage = StorageService(
        outputs_dir=BACKEND_DIR / "outputs",
        supabase_client=client,
        bucket=cfg.storage_bucket,
    )
    print("[worker] Loading SAM 3 detector...")
    detector = GarbageDetector(use_cpu=args.cpu)
    processor = JobProcessor(detector=detector, storage=storage, outputs_dir=BACKEND_DIR / "outputs")
    ward_lookup = load_ward_lookup_from_env()
    mailer = Mailer.from_env()
    if mailer:
        mode = f"TEST MODE -> {mailer.cfg.test_recipient}" if mailer.cfg.test_mode else "LIVE (real authorities)"
        print(f"[worker] Auto e-mail enabled via {mailer.cfg.smtp_host} [{mode}]")
    else:
        from services.mailer import MailConfig

        problems = MailConfig.from_env().problems()
        print(f"[worker] Auto e-mail disabled ({'; '.join(problems)}). Queued e-mails will wait.")
    print(f"[worker] Ready. Polling every {cfg.poll_interval_sec}s...")

    last_reclaim = 0.0
    while True:
        # Check for stale jobs about once a minute, and always on startup.
        if time.monotonic() - last_reclaim >= 60:
            try:
                reclaim_stale_jobs(client, cfg.stale_job_timeout_sec, cfg.max_job_attempts)
            except Exception as exc:
                print(f"[worker] Stale-job check failed: {exc}")
            last_reclaim = time.monotonic()
        try:
            did_work = process_one_job(client, processor, storage, ward_lookup, cfg.duplicate_radius_m)
        except Exception as exc:  # Supabase/network error while fetching or locking a job
            print(f"[worker] Poll failed: {exc}")
            did_work = False
        if mailer:
            try:
                did_work = send_queued_emails(client, mailer, storage) > 0 or did_work
            except Exception as exc:
                print(f"[worker] E-mail sending failed: {exc}")
        if args.once:
            break
        if not did_work:
            time.sleep(cfg.poll_interval_sec)


if __name__ == "__main__":
    main()
