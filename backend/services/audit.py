"""Audit log helper for recording complaint lifecycle events into `complaint_events`.

Most lifecycle transitions (submission, AI processing, drafts, e-mails, status
changes, acknowledgements) are recorded automatically by the database trigger
`trg_complaints_audit_log` in `backend/supabase_schema.sql`. This module provides
a safe Python helper for recording additional explicit backend/worker events and
validating event payloads.
"""

from __future__ import annotations

from typing import Any

VALID_ACTOR_TYPES = frozenset({"citizen", "admin", "worker", "system"})

KNOWN_EVENT_TYPES = frozenset(
    {
        "complaint_submitted",
        "ai_processing_started",
        "ai_processing_completed",
        "ai_processing_failed",
        "ai_processing_requeued",
        "duplicate_linked",
        "draft_generated",
        "draft_approved",
        "draft_edited",
        "complaint_filed",
        "email_queued",
        "email_sent",
        "email_failed",
        "email_skipped",
        "citizen_acknowledged",
        "admin_acknowledged",
        "admin_status_changed",
        "status_changed",
    }
)


def build_event_payload(
    complaint_id: str,
    event_type: str,
    actor_type: str = "worker",
    actor_label: str = "AI Worker",
    details: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Validate and construct an insert payload for `public.complaint_events`."""
    cid = str(complaint_id or "").strip()
    etype = str(event_type or "").strip()
    atype = str(actor_type or "").strip().lower()
    alabel = str(actor_label or "").strip() or "System"

    if not cid:
        raise ValueError("complaint_id is required")
    if not etype:
        raise ValueError("event_type is required")
    if atype not in VALID_ACTOR_TYPES:
        raise ValueError(f"Invalid actor_type '{actor_type}'; expected one of {sorted(VALID_ACTOR_TYPES)}")

    return {
        "complaint_id": cid,
        "event_type": etype,
        "actor_type": atype,
        "actor_label": alabel,
        "details": dict(details) if isinstance(details, dict) else {},
    }


def record_event(
    client: Any,
    complaint_id: str,
    event_type: str,
    actor_type: str = "worker",
    actor_label: str = "AI Worker",
    details: dict[str, Any] | None = None,
) -> bool:
    """Append an immutable audit event row. Never raises on network/DB errors."""
    try:
        payload = build_event_payload(
            complaint_id=complaint_id,
            event_type=event_type,
            actor_type=actor_type,
            actor_label=actor_label,
            details=details,
        )
        client.table("complaint_events").insert(payload).execute()
        return True
    except Exception as exc:
        print(f"[audit] Could not record {event_type} for {complaint_id}: {exc}")
        return False
