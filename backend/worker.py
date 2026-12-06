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
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from ai.detector import GarbageDetector  # noqa: E402
from services.job_processor import JobProcessor  # noqa: E402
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


def lock_job(client: Any, job_id: str) -> bool:
    resp = (
        client.table("complaints")
        .update(
            {
                "processing_status": "processing",
                "processing_started_at": datetime.now(timezone.utc).isoformat(),
            }
        )
        .eq("id", job_id)
        .eq("processing_status", "pending")
        .execute()
    )
    rows = getattr(resp, "data", None) or []
    return len(rows) > 0


def process_one_job(client: Any, processor: JobProcessor, storage: StorageService) -> bool:
    job = fetch_next_pending_job(client)
    if not job:
        return False

    job_id = str(job["id"])
    if not lock_job(client, job_id):
        return False

    print(f"[worker] Locked job {job_id}")
    try:
        photo_paths = [p for p in (job.get("photo_paths") or []) if p]
        if not photo_paths and job.get("photo_path"):
            photo_paths = [job["photo_path"]]
        if not photo_paths:
            raise ValueError(f"Job {job_id} has no photo_path")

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

        client.table("complaints").update(
            {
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
        client.table("complaints").update(
            {
                "processing_status": "failed",
                "processing_error": str(exc)[:500],
            }
        ).eq("id", job_id).execute()
        return True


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
    print(f"[worker] Ready. Polling every {cfg.poll_interval_sec}s...")

    while True:
        did_work = process_one_job(client, processor, storage)
        if args.once:
            break
        if not did_work:
            time.sleep(cfg.poll_interval_sec)


if __name__ == "__main__":
    main()
