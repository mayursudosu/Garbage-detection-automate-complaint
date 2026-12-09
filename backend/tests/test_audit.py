"""Tests for the complaint activity timeline & immutable audit log."""

from __future__ import annotations

from pathlib import Path

import pytest

from services.audit import KNOWN_EVENT_TYPES, VALID_ACTOR_TYPES, build_event_payload, record_event

SCHEMA_PATH = Path(__file__).resolve().parent.parent / "supabase_schema.sql"


class TestAuditPayload:
    def test_valid_payload(self):
        p = build_event_payload(
            complaint_id="cmp-123",
            event_type="admin_acknowledged",
            actor_type="admin",
            actor_label="ward84admin",
            details={"note": "Dispatched sanitation crew"},
        )
        assert p == {
            "complaint_id": "cmp-123",
            "event_type": "admin_acknowledged",
            "actor_type": "admin",
            "actor_label": "ward84admin",
            "details": {"note": "Dispatched sanitation crew"},
        }

    def test_rejects_empty_complaint_id(self):
        with pytest.raises(ValueError, match="complaint_id"):
            build_event_payload("", "complaint_submitted")

    def test_rejects_empty_event_type(self):
        with pytest.raises(ValueError, match="event_type"):
            build_event_payload("cmp-1", "   ")

    def test_rejects_invalid_actor_type(self):
        with pytest.raises(ValueError, match="actor_type"):
            build_event_payload("cmp-1", "status_changed", actor_type="hacker")

    def test_defaults_details_to_empty_dict(self):
        p = build_event_payload("cmp-1", "ai_processing_started", details=None)
        assert p["details"] == {}
        assert p["actor_type"] in VALID_ACTOR_TYPES
        assert p["event_type"] in KNOWN_EVENT_TYPES


class TestRecordEvent:
    def test_inserts_into_complaint_events(self, fake_supabase):
        ok = record_event(
            fake_supabase,
            complaint_id="cmp-99",
            event_type="email_sent",
            actor_type="worker",
            actor_label="AI Worker",
            details={"to": "ward@example.com"},
        )
        assert ok is True
        assert len(fake_supabase.queries) == 1
        q = fake_supabase.queries[0]
        assert q.table == "complaint_events"
        assert q.op == "insert"
        assert q.payload["complaint_id"] == "cmp-99"
        assert q.payload["event_type"] == "email_sent"
        assert q.payload["details"]["to"] == "ward@example.com"

    def test_swallows_network_failure(self, fake_supabase):
        fake_supabase.fail_on = lambda q: q.table == "complaint_events"
        ok = record_event(fake_supabase, "cmp-99", "ai_processing_failed")
        assert ok is False


class TestAuditSchemaSecurity:
    def test_schema_defines_append_only_audit_table_and_rpcs(self):
        sql = SCHEMA_PATH.read_text(encoding="utf-8")
        # Table + RLS + revoke direct access from browser roles
        assert "create table if not exists public.complaint_events" in sql
        assert "alter table public.complaint_events enable row level security;" in sql
        assert "revoke all on public.complaint_events from anon, authenticated;" in sql
        # Immutability trigger blocks UPDATE and direct DELETE
        assert "prevent_complaint_event_mutation" in sql
        assert "before update or delete on public.complaint_events" in sql
        # Automatic lifecycle trigger on complaints
        assert "log_complaint_audit_events" in sql
        assert "after insert or update on public.complaints" in sql
        # All key event types covered in trigger/RPCs
        for event in (
            "complaint_submitted",
            "ai_processing_started",
            "ai_processing_completed",
            "ai_processing_failed",
            "duplicate_linked",
            "draft_generated",
            "draft_approved",
            "complaint_filed",
            "email_queued",
            "email_sent",
            "email_failed",
            "citizen_acknowledged",
            "admin_acknowledged",
            "admin_status_changed",
        ):
            assert f"'{event}'" in sql, f"Missing audit event {event} in supabase_schema.sql"
        # Token-verified admin RPCs
        assert "create or replace function public.admin_acknowledge_complaint(" in sql
        assert "create or replace function public.admin_list_complaint_events(" in sql
        assert "create or replace function public.admin_delete_complaint(" in sql
        assert "grant execute on function public.admin_acknowledge_complaint(text, text, text) to anon, authenticated;" in sql
        assert "grant execute on function public.admin_list_complaint_events(text, uuid) to anon, authenticated;" in sql
        assert "grant execute on function public.admin_delete_complaint(text, text) to anon, authenticated;" in sql
