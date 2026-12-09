"""Tests verifying the citizen-side features in supabase_schema.sql and frontend."""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
SCHEMA_PATH = ROOT / "backend" / "supabase_schema.sql"
INDEX_HTML = ROOT / "frontend" / "index.html"


def test_citizen_timeline_rpc_strips_internal_admin_notes():
    sql = SCHEMA_PATH.read_text(encoding="utf-8")
    assert "create or replace function public.citizen_list_complaint_events(p_complaint_id uuid)" in sql
    assert "when e.actor_type = 'admin' then 'Municipal Control Room'" in sql
    assert "- 'authority_note'" in sql
    assert "grant execute on function public.citizen_list_complaint_events(uuid) to authenticated;" in sql


def test_notifications_table_and_trigger_exist():
    sql = SCHEMA_PATH.read_text(encoding="utf-8")
    assert "create table if not exists public.citizen_notifications" in sql
    assert "alter table public.citizen_notifications enable row level security;" in sql
    assert "create or replace function public.notify_citizen_on_complaint_event()" in sql
    assert "create trigger trg_complaint_events_notify" in sql


def test_followups_and_verifications_tables_are_append_only_with_folder_guard():
    sql = SCHEMA_PATH.read_text(encoding="utf-8")
    assert "create table if not exists public.complaint_followups" in sql
    assert "guard_and_log_followup" in sql
    assert "Follow-up photos must be inside your own folder" in sql
    assert "create table if not exists public.complaint_verifications" in sql
    assert "guard_verification_photos" in sql
    assert "Verification photos must be inside your own folder" in sql


def test_nearby_complaints_rpc_is_privacy_safe():
    sql = SCHEMA_PATH.read_text(encoding="utf-8")
    assert "create table if not exists public.complaint_supports" in sql
    assert "create or replace function public.list_nearby_complaints(" in sql
    assert "create or replace function public.toggle_complaint_support(p_complaint_id uuid)" in sql
    # Ensure list_nearby_complaints never returns user_email or photo_path
    nearby_block = sql.split("create or replace function public.list_nearby_complaints(")[1].split("create or replace function public.toggle_complaint_support(")[0]
    assert "user_email" not in nearby_block
    assert "photo_path" not in nearby_block
    assert "grant execute on function public.list_nearby_complaints(double precision, double precision, double precision) to authenticated;" in sql
    assert "grant execute on function public.toggle_complaint_support(uuid) to authenticated;" in sql


def test_landing_page_and_citizen_modals_present_in_index_html():
    html = INDEX_HTML.read_text(encoding="utf-8")
    for elem_id in (
        'id="landing-page"',
        'id="home"',
        'id="the-problem"',
        'id="about"',
        'id="how-it-works"',
        'id="features"',
        'id="demo"',
        'href="./landing.css"',
        'id="auth-screen"',
        'id="app-shell"',
        'id="page-nearby"',
        'id="open-notifications-btn"',
        'id="notifications-modal"',
        'id="track-modal"',
        'id="followup-form"',
        'id="ack-photo-input"',
    ):
        assert elem_id in html, f"Missing {elem_id} in frontend/index.html"


def test_dark_mode_wired_across_citizen_and_admin_pages():
    index_html = INDEX_HTML.read_text(encoding="utf-8")
    admin_html = (ROOT / "frontend" / "admin.html").read_text(encoding="utf-8")
    assert 'src="./theme.js"' in index_html
    assert 'data-theme-toggle' in index_html
    assert 'src="./theme.js"' in admin_html
    assert 'data-theme-toggle' in admin_html
    assert (ROOT / "frontend" / "theme.js").is_file()
    for css_name in ("styles.css", "landing.css", "admin.css"):
        css = (ROOT / "frontend" / css_name).read_text(encoding="utf-8")
        assert '[data-theme="dark"]' in css, f"Missing dark mode rules in {css_name}"
