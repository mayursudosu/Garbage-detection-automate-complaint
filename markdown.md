# SAM3 Project Log (`markdown.md`)

A simple tracker for what is in this project and every change we make.

---

## Project Setup

- **`backend/`** — Modular Python AI processing backend (`run_local.py`, `worker.py`, `requirements.txt`, `.env.example`, `ai/`, `services/`, `utils/`). Runs SAM 3 multi-prompt detection, merges overlapping masks into distinct piles, validates location & reportability, and outputs structured JSON + masks/overlays. Priority is mask-only (area ratio + pile count) — Depth Anything V2 was dropped.
- **`COMMANDS.md`** — Copy-paste command reference covering frontend dev server, Phase 0 SAM 3 evaluation, TACO downloads, Git workflow, and upcoming backend steps.
- **`eval_sam3/`** — Phase 0 SAM 3 evaluation pipeline (`config.py`, `download_taco.py`, `prepare_dataset.py`, `run_inference.py`, `evaluate.py`, `report.py`) supporting local photos + TACO COCO auto-import, leakage-free 60/20/20 splits, multi-prompt GPU benchmarking, Precision/Recall/F1/IoU metrics, and an HTML visual review gallery.
- **`serve_frontend.py`** — Local dev server that serves `frontend/` and dynamically exposes `.env` values (`SUPABASE_URL`, `SUPABASE_ANON_KEY`) at `/env.js`.
- **`.env` / `.env.example`** — Holds Supabase URL and public key locally (`.env` is gitignored; `.env.example` is the committed template).
- **`frontend/`** — Multi-page citizen complaint dashboard (`index.html`, `styles.css`, `app.js`, `data.js`, `map.js`, `location.js`, `auth.js`, `config.js`) styled with `#15370D`, `#728E6D`, `#E5CD82`, and `#FFF2B4`.
- **`location_utils.py`** — Python helper for validating browser GPS, extracting fallback EXIF GPS from photos, and resolving complaint locations alongside SAM 3.
- **`test_sam3.py`** — Runs SAM 3 and location resolution on the first image in `images/`, overlays colored masks, and saves both the masked image and a `<stem>_report.json` in `outputs/`.
- **`sam3/`** — Upstream Meta `facebookresearch/sam3` repo (v`0.1.0`, commit `0570b3a`, clean). Includes the `sam3` package, BPE vocab file, example notebooks, and helper scripts.
- **`images/`** — Input images (`garbage.jpg`).
- **`outputs/`** — Saved mask outputs (`garbage_garbage_masks.png`).
- **`models/`** — Empty folder for local model weights (`.gitkeep` only).
- **`Roadside_Garbage_Detector_Project_Plan.md`** — Reference project plan doc.
- **`.gitignore`** — Ignores images, outputs, model weights, caches, and secrets.

---

## Quick Baseline Notes

- `test_sam3.py` compiles cleanly (`py_compile` passed).
- BPE vocab file is in place (`sam3/sam3/assets/bpe_simple_vocab_16e6.txt.gz`).
- System `python3` (3.14.10) does not have `torch` or `sam3` — inference uses a separate Python environment.
- Workspace root is not a git repo (only `sam3/` is).
- Small cleanups to keep in mind for `test_sam3.py`: unused `ImageDraw` import, hardcoded Hugging Face cache checkpoint path, unsorted single-image pick, and top-level CUDA autocast.

---

## Change Log

### 2026-12-14 — Added Complete Fresh-Machine Local Setup Guide (`SETUP.md`)
- **Changes**:
  - Created `SETUP.md` covering pre-deletion backup reminders, cloning, Conda + PyTorch + SAM 3 + Hugging Face setup, Supabase SQL schema + admin seeding + 6-digit OTP setup, `.env` and `backend/.env` templates (including Gmail App Password and BBMP CSV auto-routing), running the 2 local servers, running the 135-test suite, and troubleshooting.
  - Linked `SETUP.md` in `README.md`'s Documentation table.
- **Simple summary**: Added a clear, step-by-step `SETUP.md` guide so you (or anyone else) can clone CleanStreet onto any laptop later and get the entire frontend, Admin Control Room, SAM 3 worker, and BBMP auto-emailer running from scratch without missing a single step.

### 2026-12-11 — Implemented Complaint Progress Tracking, Custom Admin Updates & Evidence Photos
- **Changes**:
  - **Database & RLS (`backend/supabase_schema.sql` Section 7)**: Added immutable `public.complaint_progress_updates` table (`id`, `complaint_id`, `admin_id`, `admin_username`, `update_type`, `standard_status`, `custom_title`, `description`, `photo_paths`, `is_published`, `idempotency_key`, server `created_at`), `complaints.progress_stage`, immutability trigger, Storage RLS allowing citizens to read `progress/<complaint_id>/...` only for their own complaints, and 3 RPCs (`admin_publish_progress_update`, `admin_list_progress_updates`, `citizen_list_progress_updates`). Custom updates never alter `complaints.status`; standard updates update `complaints.status` & `progress_stage`. Wired `admin_progress_update` into `notify_citizen_on_complaint_event()` to send persistent in-app notifications automatically.
  - **Secure Admin Photo Upload (`serve_frontend.py`)**: Added `POST /admin-api/upload-progress-photo` with server-side admin token check (`admin_whoami`), UUID validation, MIME/magic-byte validation (`JPEG`/`PNG`/`WebP`), 8 MB size cap, and service-role upload to `complaint-photo/progress/<complaint_id>/...`.
  - **Admin Control Room (`frontend/admin.js`, `frontend/admin.css`)**: Added an **Update complaint progress** composer inside the complaint detail modal with Standard Status (all 8 stages + Resolved photo-evidence nudge) vs Custom Update tabs, multi-photo uploader with previews, double-click idempotency protection, and published Progress History display (Light & Dark mode).
  - **Citizen Progress Timeline (`frontend/data.js`, `frontend/citizen_features.js`, `frontend/styles.css`)**: Upgraded `#track-modal` to merge lifecycle events with published admin progress updates chronologically, highlight the **Latest Update** at the top, badge Standard vs Custom updates, and display clickable evidence photos.
  - **Tests (`backend/tests/test_progress_tracking.py`)**: Added automated tests for schema/RLS/business rules, frontend wiring, and `/admin-api/upload-progress-photo` auth + validation + upload flow.
  - **Bug Fix (`backend/supabase_schema.sql`, `frontend/citizen_features.js`)**: Added missing `GRANT` privileges on `citizen_notifications`, `complaint_followups`, `complaint_verifications`, `complaint_supports`, `complaint_progress_updates`, and `complaint_events` for `authenticated` and `service_role` (which caused `42501 permission denied` on citizen notifications), and added tab-focus + 30s auto-refresh for the notification bell.
- **Simple summary**: Admins can now publish either standard 8-stage status updates or custom progress messages (like "sanitation team visited" or "cleanup scheduled") with optional photo evidence directly from the Admin Control Room—without custom messages accidentally changing the complaint's main status—and citizens immediately receive a notification and see a highlighted, chronological progress timeline with photos on their own complaints.

### 2026-12-10 — Updated `README.md` to Reflect All Shipped Features
- **Changes**:
  - Updated `README.md` Project Structure, Automated Tests (`132` tests including `test_audit.py` and `test_citizen_features.py`), Automated BBMP SWM Email Routing (`backend/bbmp_swm_recipients.csv`), Citizen Portal / Public Landing Page / Universal Dark Mode, Admin Control Room (immutable timeline, clustered map, delete complaint), and Project Roadmap.
- **Simple summary**: Brought `README.md` completely up to date so anyone visiting the GitHub repo sees all current CleanStreet features, accurate file layout, BBMP email routing details, and the 132 automated tests.

### 2026-12-10 — Verified Live Gmail SMTP, Added Card Email Delivery Assurance & Updated Landing Page
- **Changes**:
  - Verified live Gmail SMTP delivery (`smtp.gmail.com:587`) from `backend/.env` in `MAIL_TEST_MODE=true`, confirming Indiranagar routed to `aeeswmcvr@gmail.com` (`divisional 'C.V. Raman Nagar'`) and delivered the test email.
  - Added prominent `emailAssuranceBanner()` status banners on every citizen complaint card in `frontend/app.js` (with Light & Dark Mode styles in `frontend/styles.css`) showing live/test BBMP email delivery (`✓ Email sent to BBMP` with recipient & timestamp), queued/sending, review needed, AI analyzing, or delivery failure.
  - Updated the Public Landing Page (`frontend/index.html`) Step 4 (`Auto-Email BBMP`), Interactive Demo stage 4 (`4. Emailed to BBMP`), and Platform Features grid (8 cards covering Automated BBMP Email Routing, Progress Timeline & Notifications, Nearby Complaints & Community Support, Cleanup Verification, and Dark Mode & Admin Control Room).
- **Simple summary**: Confirmed Gmail SMTP sends real emails cleanly, added a clear email-delivery confirmation banner directly on every complaint card so citizens always know whether their report was emailed to BBMP (and to which office), and refreshed the public homepage so it showcases all newly shipped features.

### 2026-12-10 — Streamlined Citizen UI for Automatic BBMP Email Routing (Removed Manual Portal Filing)
- **Changes**:
  - Removed the legacy manual portal-filing controls (`#draft-channels`, `#draft-filed-via`, `#draft-filed-ref`, `#draft-filed-btn`, and `FILING_CHANNELS` helpers) from `frontend/index.html` and `frontend/app.js`.
  - Kept the clean "Your copy & records" section (`Print / Save as PDF` + `Download Photo`) inside the report modal, renamed the approval action to **Approve & Send Email**, and updated card buttons (`Review & Send` / `View Report`), status labels, email status messages, and landing-page copy to reflect automated BBMP SWM email routing.
- **Simple summary**: Cleaned up the citizen frontend by removing the old, confusing "open a municipal portal and paste the text yourself" steps—now the UI clearly shows that CleanStreet emails the matched BBMP SWM office automatically (with a single "Approve & Send Email" button only if a report is flagged for a quick check).

### 2026-12-10 — Added Location-Based BBMP SWM Recipient CSV Directory & Mailer Routing
- **Changes**:
  - Created `backend/bbmp_swm_recipients.csv` with all 39 BBMP institutional email addresses structured into 3 levels: **7 central** (`spcomswm@bbmp.gov.in` as primary default fallback, `specialswmbbmp@gmail.com`, `jcswmbbmp@gmail.com`, `ceswm2@gmail.com`, plus general HQ escalation contacts `comm@bbmp.gov.in`, `addcomm.ad@gmail.com`, and `bbmplalc@gmail.com` with `send_enabled=false`), **6 zonal** Superintending Engineer offices, and **26 divisional** AEE/EO SWM offices with Bengaluru locality/area `match_keywords`.
  - Upgraded `RecipientDirectory` in `backend/services/mailer.py` to support both `.csv` and legacy `.json` files, auto-defaulting `WARD_EMAILS_PATH` to `backend/bbmp_swm_recipients.csv`, respecting `send_enabled`, and routing complaints in 3 tiers: **divisional area match → zonal fallback → central SWM fallback** (`spcomswm@bbmp.gov.in`).
  - Added unit tests in `backend/tests/test_mailer.py` covering CSV loading, Bengaluru locality routing, zonal/central fallbacks, and `send_enabled=false` filtering.
- **Simple summary**: Built a location-aware CSV directory (`backend/bbmp_swm_recipients.csv`) from all 39 BBMP email addresses and updated the mailer to automatically pick the right divisional or zonal BBMP office from the complaint's ward/area/address—falling back safely to the central SWM inbox (`spcomswm@bbmp.gov.in`) when no specific area matches, while keeping general HQ escalation addresses disabled for routine auto-routing and `MAIL_TEST_MODE=true` on by default.

### 2026-12-09 — Added Universal Dark Mode across Landing Page, Citizen App, and Admin Portal
- **Changes**:
  - Created `frontend/theme.js` (loaded synchronously in `<head>` of both `index.html` and `admin.html` to prevent white flash on reload). Reads saved preference (`localStorage.cleanstreet_theme`) or OS `prefers-color-scheme`, syncs across open tabs via `storage` events, and wires all `[data-theme-toggle]` sun/moon buttons.
  - Added theme toggle buttons to the Public Landing Page navbar, Auth screen, Citizen Dashboard topbar, Admin Login card, and Admin Control Room topbar (`frontend/index.html`, `frontend/admin.html`).
  - Added deep forest-charcoal `[data-theme="dark"]` palette tokens and component overrides across `frontend/styles.css`, `frontend/landing.css`, and `frontend/admin.css` for crisp contrast on cards, tables, modals, badges, timelines, inputs, and map containers.
  - Added dark-mode verification test in `backend/tests/test_citizen_features.py` and verified `python3 -m pytest -q`, `node --check frontend/theme.js`, and HTTP 200 route checks.
- **Simple summary**: Added a full Dark Mode toggle that works seamlessly across every single page—landing page, login/signup, citizen dashboard, modals, maps, and the `/meisadmin` Control Room—using a deep forest-charcoal palette that matches CleanStreet's brand, remembers your preference, and stays in sync across tabs with zero flash on reload.

### 2026-12-09 — Upgraded Public Landing Page (`frontend/landing.css`, `index.html`, `citizen_features.js`)
- **Changes**:
  - Created dedicated `frontend/landing.css` (separated from dashboard styles, respecting `prefers-reduced-motion`) and added SEO + Open Graph metadata to `frontend/index.html`.
  - Built all 9 public homepage sections: sticky responsive Navigation Bar (Home, How It Works, Features, About, Sign In, Get Started), Hero ("Cleaner Streets Start With One Report." + product composition illustration), The Problem (3 illustrated cards), Introducing CleanStreet (value + 4-node civic loop), How It Works (5 connected interactive steps: Capture → Locate → Analyse → Report → Track), Platform Features (7 real capabilities with SVG icons), Interactive 5-stage Product Demonstration (with Previous/Next controls and clear sample-data label), Final CTA ("Be Part of Cleaner Streets."), and Footer.
  - Added `IntersectionObserver` scroll-reveal animations and hash deep-link restoration (`#ongoing`, `#history`, `#map`, `#nearby`) for authenticated refreshes in `frontend/app.js`.
  - Updated `backend/tests/test_citizen_features.py` and verified `python3 -m pytest -q` (`129 passed`), `node --check`, and HTTP 200 route smoke tests including `/landing.css` and `/meisadmin`.
- **Simple summary**: We elevated the public homepage into a complete 9-section SaaS product website in its own `landing.css` stylesheet—covering the hero with product preview, the problem, About CleanStreet, a 5-step How It Works track, 7 real feature cards, an interactive 5-stage walkthrough demo, final CTA, and footer—while keeping authenticated dashboard deep-links and `/meisadmin` working smoothly.

### 2026-12-09 — Implemented 5 Citizen Features & Public Landing Page
- **Changes**:
  - **Public Landing Page (`frontend/index.html`, `styles.css`, `citizen_features.js`, `app.js`)**: Logged-out visitors now land on a responsive CleanStreet homepage (hero, Sign In / Get Started CTAs, interactive 3-tab visual demo for AI Detection / Location Pin / Live Tracking, interactive 4-step How Reporting Works, Features grid, How AI Helps section, footer). Sign In / Get Started open the existing Supabase Auth flow (with "← Back to Home"), authenticated users go directly to the citizen dashboard, and Sign Out returns to the landing page.
  - **1. Complaint Tracking (`backend/supabase_schema.sql`, `frontend/citizen_features.js`)**: Added `citizen_list_complaint_events(p_complaint_id)` RPC returning chronological citizen-safe progress events while stripping internal admin notes and admin usernames; displayed inside the new **Track & Follow-up** modal (`#track-modal`).
  - **2. Persistent In-App Notifications (`citizen_notifications` table + `trg_complaint_events_notify` trigger)**: Automatically creates persistent notifications on AI completion/review requests, admin acknowledgements, filing/ward e-mails, status updates, resolution, and nearby citizen support; added topbar bell badge + Notifications modal with mark-read / mark-all-read and click-to-track.
  - **3. Follow-up Evidence (`complaint_followups` table + `guard_and_log_followup` trigger)**: Append-only citizen follow-up messages and photos (validated to `<uid>/` folder) that log to the timeline without overwriting original evidence.
  - **4. Cleanup Verification History (`complaint_verifications` table + upgraded `#ack-modal`)**: Citizens can confirm cleanup with optional after-cleanup photos or reopen complaints while preserving full verification history in `#track-modal`.
  - **5. Privacy-Safe Nearby Complaints Map (`complaint_supports` table + `list_nearby_complaints` & `toggle_complaint_support` RPCs + `#page-nearby`)**: Dedicated MapLibre + OpenFreeMap page (with clustering & offline fallback) showing nearby garbage locations, priority, status, and **Support Report** toggle without exposing private citizen identity or photos.
  - **Tests**: Added `backend/tests/test_citizen_features.py` (5 tests) and verified full suite (`python3 -m pytest -q`) + `node --check` on all frontend JS modules + HTTP route smoke test.
- **Simple summary**: CleanStreet now welcomes logged-out visitors with a modern interactive landing page before login, and gives signed-in citizens five major new tools: a live progress timeline (hiding internal admin notes), persistent notifications with a bell icon, append-only follow-up photos/messages, cleanup verification with optional after-photos and full history, and a privacy-safe Nearby Reports map where citizens can support existing complaints instead of duplicating them.

### 2026-12-09 — Added Admin Delete Complaint (DB RPC + Storage cleanup + UI confirmation)
- **Changes**:
  - Added token-verified `public.admin_delete_complaint(p_token, p_code)` RPC to `backend/supabase_schema.sql` that deletes a spam/abusive complaint (cascading its `complaint_events`) and returns all associated photo/overlay/mask storage paths.
  - Added `POST /admin-api/delete-photos` to `serve_frontend.py` (verifies admin token via `admin_whoami` before deleting objects from the private `complaint-photo` bucket with the service-role key).
  - Added a red **Delete** button with confirmation dialog to the Complaint Detail Modal in `frontend/admin.js`, refreshing Overview/Complaints/Map and updating the open-case badge.
  - Updated `backend/tests/test_audit.py` and verified `python3 -m pytest -q` (`124 passed`), `node --check frontend/admin.js`, and `py_compile serve_frontend.py`.
- **Simple summary**: Admins can now permanently delete spam or troll complaints right from the complaint detail modal (with a confirmation popup so nothing is deleted by mistake). Deleting a complaint also removes its stored photos and AI masks from Supabase Storage so junk uploads don't waste your free storage quota.

### 2026-12-09 — Added Admin Activity Timeline & Audit Log + Admin Complaint Map
- **Changes**:
  - **Immutable Audit Log (`backend/supabase_schema.sql`)**: Added append-only `public.complaint_events` table (RLS enabled, revoked from `anon`/`authenticated`, guarded by `trg_complaint_events_immutable` blocking `UPDATE` and direct `DELETE`), automatic server-side trigger `trg_complaints_audit_log` logging every complaint transition (submission, AI processing start/complete/fail/requeue, duplicate linking, draft generation/approval/edit/filing, authority e-mail queue/send/fail/skip, citizen cleanup acknowledgement, and admin/citizen status changes with server timestamps), idempotent backfill for pre-existing complaints, and token-verified RPCs `admin_acknowledge_complaint` and `admin_list_complaint_events` (plus `app.admin_actor` tracking in `admin_set_status`).
  - **Backend Helper & Tests**: Added `backend/services/audit.py` and `backend/tests/test_audit.py` (8 new tests).
  - **Admin Complaint Map (`frontend/admin.html`, `admin.css`, `admin.js`)**: Added a dedicated **Complaint Map** page powered by **MapLibre + OpenFreeMap** with native GeoJSON clustering, priority-colored markers, Status/Priority/Ward filters, "Fit all pins", offline SVG fallback, and marker-click opening the complaint detail modal.
  - **Complete Complaint Details Modal**: Consolidated citizen info, all photos & per-photo AI overlays, per-photo analysis, citizen cleanup acknowledgement, complaint draft & review flags, filing & authority e-mail details, duplicate links, inline **Admin Acknowledge** action, status actions, and the chronological **Activity Timeline & Audit Log**.
  - **Verified**: `python3 -m pytest -q` (`124 passed`), `node --check frontend/admin.js`, `py_compile`, and HTTP 200 smoke test across `/meisadmin`, `/meisadmin/`, `/admin.css`, `/admin.js`, `/env.js`.
- **Simple summary**: Every complaint now has a permanent, tamper-proof activity log that automatically records everything from submission and AI detection to authority e-mails, citizen cleanup checks, and admin actions—shown as a clean timeline inside the complaint detail modal alongside an Admin Acknowledge button. We also added a dedicated **Complaint Map** page to the Admin Control Room with MapLibre + OpenFreeMap clustering and status/priority/ward filters where clicking any pin opens the full complaint details.

### 2026-12-09 — Polished CleanStreet Admin Control Room UI/UX (`frontend/admin.*`)
- **Changes**:
  - Updated `frontend/admin.html`, `frontend/admin.css`, and `frontend/admin.js` without modifying any backend logic, database schema, auth/RPC contracts, or citizen app files.
  - **Sidebar & Responsive Shell**: Replaced Unicode nav glyphs with uniform SVG icons, added a live open-complaints count pill, refined the bottom admin profile card, and replaced the tall mobile stacked sidebar with a slide-over mobile drawer + backdrop.
  - **Overview & Stat Cards**: Upgraded the 4 KPI cards (Citizens, Complaints, Open Cases, High Priority) with SVG icons, tabular numerals, resolution-rate breakdown, and keyboard/click drill-down to the corresponding filtered view.
  - **Tables & Complaints Management**: Fixed unstyled draft badges (`.badge-draft`, `.badge-approved`, `.badge-filed`), added ellipsis truncation + tooltips for long addresses/wards, added loading spinners & helpful empty states, added a header **Refresh** button, added a **Clear filters** button (also clears citizen drill-down), and added email search on the Citizens page plus role badges on Administrators.
  - Verified with `node --check frontend/admin.js`, `py_compile serve_frontend.py`, and an HTTP 200 smoke test across `/meisadmin`, `/meisadmin/`, `/admin.css`, `/admin.js`, and `/env.js`.
- **Simple summary**: We gave the Admin Control Room a clean SaaS-style visual polish while keeping your exact forest-green and cream palette and all existing backend/auth features untouched. It now has crisp SVG icons, clickable stat cards, fixed draft status badges, truncated long addresses with tooltips, loading and empty states, citizen email filtering, a Refresh button, and a proper slide-out sidebar on phones and tablets.

### 2026-12-09 — Fixed admin login edge cases (`/meisadmin/`, case-insensitive username, CDN guard)
- **Changes**:
  - Updated `admin_authenticate` and `admin_create_admin` in `backend/supabase_schema.sql` to match/store usernames case-insensitively (`lower(trim(...))`) so case or space typos don't cause `"Invalid username or password."`.
  - Updated `serve_frontend.py` so both `/meisadmin` and `/meisadmin/` serve `admin.html`.
  - Added a `window.supabase?.createClient` guard in `frontend/admin.js` so CDN load failures show a readable error instead of crashing the login form.
  - Verified with `node --check frontend/admin.js` and `python3 -m py_compile serve_frontend.py`.
- **Simple summary**: Diagnosed the admin `"Invalid username or password."` error (missing/case-mismatched admin seed row in Supabase), made admin usernames case-insensitive, fixed `/meisadmin/` with a trailing slash, and stopped `admin.js` from silently crashing if the Supabase CDN script fails to load.

### 2026-12-07 — Automatic e-mail of complaint drafts to the authority
- **Changes**:
  - **Mailer** (`backend/services/mailer.py`, new): SMTP sender (STARTTLS on 587, SSL on 465, e.g. Gmail app password), ward → officer e-mail directory (`WARD_EMAILS_PATH` JSON + `DEFAULT_AUTHORITY_EMAIL`), message builder that attaches the photos and AI overlay under a size cap. **Test mode on by default**: everything goes to `MAIL_TEST_RECIPIENT` with a `[TEST]` subject.
  - **Worker**: clean drafts (no review flags) are queued for e-mail on creation; a send loop claims queued rows, sends, retries with back-off, marks `sent` / `failed` / `skipped`, and in live mode marks the draft `filed` (channel `auto-email`). Stuck `sending` rows are re-queued by the stale-job check.
  - **Schema**: `email_status` + recipient/sent-at/Message-ID/test-mode/error/attempt/next-attempt columns. The citizen guard trigger keeps them server-only, **queues a flagged draft when the citizen approves it**, and removes it from the queue when an approved draft is edited or filed manually. Duplicates are never queued.
  - **Citizen app**: e-mail status line in the draft panel, "E-mailed" / "Test e-mail sent" badge on the card, updated approve message.
  - **Admin portal**: "Auto e-mail" row in the complaint detail.
  - **Config/docs**: mail settings in `backend/.env.example`, `backend/ward_emails.example.json`, README section.
  - **Tests**: `backend/tests/test_mailer.py` (24 tests) — suite now `116 passed`.
- **Needs:** re-run `backend/supabase_schema.sql`; add SMTP settings to `backend/.env`; restart the worker.
- **Simple summary**: When the AI's complaint letter needs no corrections, the worker now e-mails it, with the photos, to the ward office on its own. If the letter was flagged for checking, it is e-mailed once the citizen approves it. While testing, every e-mail goes to your own inbox instead of real officials, until you switch test mode off.

### 2026-12-07 — Automated backend tests
- **Changes**:
  - **Test suite** (`backend/tests/`): 92 `pytest` tests across priority bands, mask size, reportability rules, location resolution (incl. real EXIF GPS written by Pillow), complaint drafts, ward lookup and Nominatim handling, the full job pipeline, and the worker (locking, stale-job reclaim, owner-folder check, failure handling, duplicates).
  - **Fakes** (`backend/tests/conftest.py`): a recording Supabase client, a fake SAM 3 detector that draws square masks, and an image helper, so tests run in under a second with no GPU, network or database.
  - **Setup**: `pytest.ini` (run `python3 -m pytest` from the root) and `backend/requirements-test.txt` (pytest, numpy, pillow, requests; no torch).
  - **Docs**: "Automated Tests" section in the README and the command in `COMMANDS.md`.
- **Verified:** `92 passed in 0.28s` in a clean virtualenv with only the test requirements.
- **Simple summary**: The backend now has a set of automatic checks that run in under a second on any laptop. If a future change breaks priority rules, drafts, location handling or the worker, the tests will catch it.

### 2026-12-07 — Duplicate complaint detection
- **Changes**:
  - **Matching** (`backend/services/duplicates.py`, new): after the AI step, a reportable complaint is compared with earlier open, processed, non-duplicate complaints from any user within `DUPLICATE_RADIUS_M` (default 40 m; bounding-box query + haversine). The oldest match becomes the original.
  - **Worker** (`backend/worker.py`, `services/supabase_client.py`, `.env.example`): stores `duplicate_of` / `duplicate_of_code` / `duplicate_distance_m`, writes an explanatory authority note, still adds address/ward, but skips the complaint draft. A failed check never fails the job.
  - **Schema**: the three new columns + indexes; the citizen guard trigger keeps them server-only; `admin_set_status` now applies the same status to every report linked to the complaint it changes.
  - **Citizen app**: "Already reported" badge and a banner naming the original complaint and distance.
  - **Admin portal**: "dup of …" tag in the complaint tables; detail panel shows "Duplicate of" and "Linked reports" with clickable codes.
  - **Tests**: `backend/tests/test_duplicates.py` (distance, radius, oldest-root choice, skipping resolved/duplicate/self) — all pass.
- **Needs a DB update:** re-run `backend/supabase_schema.sql`, then restart the worker.
- **Simple summary**: If someone reports a garbage pile that is already reported (within 40 m and still open), the app no longer files a second complaint. It tells the citizen "already reported as CS-…", shows officials which reports belong together, and closing the original closes all of them.

### 2026-12-07 — Private AI results, local-only dev server, sturdier worker
- **Changes**:
  - **Storage policy** (`backend/supabase_schema.sql`): `results/<complaint id>/...` overlays and masks are now readable only by the owner of that complaint (previously any signed-in user could read every result).
  - **Dev server** (`serve_frontend.py`): binds to `127.0.0.1` by default; pass a host as the second argument (`python3 serve_frontend.py 8000 0.0.0.0`) to expose it on the network on purpose.
  - **Worker** (`backend/worker.py`): a failed "mark job failed" update, a failed poll, or a failed stale-job check is now logged instead of crashing the loop.
- **Needs a DB update:** re-run `backend/supabase_schema.sql`.
- **Simple summary**: Other users can no longer open your AI result images, the local website is no longer visible to everyone on the same Wi-Fi unless you ask for it, and a short internet hiccup no longer stops the AI worker.

### 2026-12-07 — Admin portal: login lockout, session tokens, working photos
- **Changes**:
  - **Schema** (`backend/supabase_schema.sql`): `admins` gains `failed_attempts` / `locked_until`; new `admin_sessions` table (SHA-256 of the token, 8-hour expiry). `admin_authenticate` now never raises (so failed attempts are actually counted), locks an account for 15 minutes after 5 wrong passwords, and returns a session token. All other admin RPCs take `p_token` instead of username+password; new `admin_logout` and `admin_whoami`. `admin_check_actor` is no longer callable from the browser. Minimum new-admin password raised to 10 characters. Old function signatures are dropped by the script.
  - **Photo signing** (`serve_frontend.py`): `POST /admin-api/sign-photos` verifies the admin token and signs storage URLs with the service-role key from `backend/.env` (admins have no Supabase auth user, so storage RLS refused them before).
  - **Portal** (`frontend/admin.js`, `admin.html`): stores only the token in `sessionStorage`, re-validates it on reload, logs out server-side, sends you back to login when the session expires, and fetches photo URLs through the new endpoint.
- **Needs:** re-run `backend/supabase_schema.sql`; `SUPABASE_SERVICE_ROLE_KEY` must be set in `backend/.env` on the machine running `serve_frontend.py`. Existing admins must sign in again.
- **Simple summary**: Someone guessing admin passwords now gets locked out after 5 tries, the admin's password is no longer kept in the browser after login, and complaint photos now show up in the admin portal for every citizen.

### 2026-12-07 — Security fixes from the codebase review
- **Changes**:
  - **Column guard** (`backend/supabase_schema.sql`): new `guard_citizen_complaint_write` trigger. On insert, citizens' AI/priority/processing/draft fields are reset to defaults and every photo path must be inside their own `<uid>/` folder. On update, only `status` (to `resolved`/`reopened`), `acknowledgment`, `authority_note`, `address`, `ward`, `complaint_draft` and `draft_status` (once a draft exists) can change. The worker (service role) and admin RPCs are unaffected.
  - **Worker** (`backend/worker.py`): refuses jobs whose photo paths are outside the complaint owner's folder, so the service-role key can't be used to read other users' photos.
  - **XSS** (`frontend/app.js`): complaint cards, map details, the complaint picker and place-search results now pass title/address/ward/notes/place names through `escapeHtml()`.
- **Needs a DB update:** re-run `backend/supabase_schema.sql` in the Supabase SQL Editor.
- **Simple summary**: Citizens can no longer edit their own complaint's priority or AI result from the browser console, can't trick the AI worker into processing someone else's photo, and street names coming from the map search can't inject code into the page.

### 2026-12-07 — Admin Control Room (hidden govt portal for all users & complaints)
- **Changes**:
  - **Hidden entry point** (`serve_frontend.py`): `/meisadmin` now serves `frontend/admin.html`. The route is not linked from the citizen app, and the page carries `noindex`.
  - **Schema / backend** (`backend/supabase_schema.sql`): new `admins` table (username + bcrypt `password_hash` via pgcrypto, RLS enabled with no policies so it can only be touched by functions), plus security-definer RPCs — `admin_authenticate` (login), `admin_create_admin` (add a new admin, only callable by a valid admin), `admin_list_admins`, `admin_list_users` (reads `auth.users` + per-citizen complaint counts), `admin_list_complaints` (every complaint, all columns, optional user/search filter), `admin_set_status` (move a case between ongoing/reopened/resolved/closed). Each call carries the admin username/password and is verified server-side with `crypt()`, so the anon key alone grants nothing and no credential is stored in frontend code.
  - **Portal UI** (`frontend/admin.html`, `admin.css`, `admin.js`): dedicated login card on a forest-green backdrop, then a Control Room shell in the same palette — sidebar (Overview / All Complaints / Citizens / Administrators), stat cards, filterable complaint table (search, status, priority, draft), complaint detail modal (all photos + AI overlay with signed URLs, per-photo AI analysis, the drafted letter + review reasons, GPS link, authority note, status actions), citizens table with "View complaints" drill-down, and an add-administrator form. Same colour scheme, badges and button styles as the citizen app.
  - **Security note in README:** new "Admin Control Room" section (setup, URL, how the auth works) and a Security Notes bullet.
  - **Verified:** `python3 -m py_compile serve_frontend.py`, `node --check frontend/admin.js`, route smoke test (`/meisadmin` → 200 with the admin page, `admin.css`/`admin.js`/`env.js` all 200), and a browser pass confirming the login card renders, `[hidden]` correctly hides the shell (added a global `[hidden]{display:none!important}` rule after the detail modal overlapped the page), and a failed login surfaces a readable error. **Login itself is pending the SQL migration + the admin seed row.**
- **Needs a DB update:** re-run `backend/supabase_schema.sql` (admins table + RPCs), then insert your first admin with the one-line seed query from the README (kept out of git on purpose).
- **Simple summary**: There is now a secret back door for officials: open `localhost:8000/meisadmin` (it appears nowhere in the normal site), sign in with a dedicated admin username and password, and you get a full control room — every citizen, every complaint with its photos, AI result, priority and the drafted letter, plus buttons to mark cases resolved or reopened. You can create more admin accounts from inside the portal. The password check happens inside the database, so nobody can peek at the page source and read a password or simply ask the website for other people's data.

### 2026-12-07 — Merged the drafting / assisted-filing branch and adapted it to multi-photo
- **Changes**:
  - **Merge**: cherry-picked the six newest commits from `https://github.com/NoCache-69/bs` (fetched as `bs/main`) onto `8f748ee` — stuck-job reclaim, Nominatim + ward geocoding, complaint-draft builder, draft review panel, assisted filing (PDF/photo downloads, filing channels), storage bucket-name fix, and the matching docs. Conflicts resolved in `backend/supabase_schema.sql` (kept the `photo_paths` migration alongside the new `processing_attempts`/`complaint_draft`/`draft_status` ones), `frontend/app.js` (kept the multi-photo strip and added the draft panel block) and `markdown.md` (change-log entries ordered newest first).
  - **Multi-photo adaptation of the merged features**: the review modal now renders every photo (`Your photo N of M`) with the AI overlay figure kept separate, **Download Photos** saves each file as `<code>-N.jpg` (label switches to "Download Photo" for a single photo), and the print/PDF page includes every photo with a caption. `build_complaint_draft()` now carries `photo_paths` + `photo_count` in its fields and says "N photos of the site are attached." when there is more than one, falling back to `photo_path` for old rows.
  - **Verified**: `py_compile` on all backend files and `node --check` on every frontend file; draft builder unit-tested offline for both a 2-photo and a 1-photo complaint; browser smoke test of the **Review Draft** modal (2 photo figures + hidden overlay figure, "Download Photos" label, print button, all 4 filing channels, complaint text reading "2 photos of the site are attached.") with the test complaint removed afterwards. A phantom `FILING_CHANNELS` import error turned out to be a stale browser cache of `config.js`, cleared with CDP.
  - **Needs a DB update:** re-run `backend/supabase_schema.sql` in the Supabase SQL Editor (adds `processing_attempts`, `complaint_draft`, `draft_status`).
- **Simple summary**: The other developer's branch — which writes the complaint letter for you, shows it for review in the app, and helps you file it (print to PDF, download the photos, open the government portal or email) — has been merged into our repo and made to work with multiple photos. The draft now shows all your photos, downloads them all with sensible names, and the letter says "2 photos of the site are attached" when you sent more than one. Everything was syntax-checked and tried in the browser; the database still needs one SQL update before the new draft fields are stored.

### 2026-12-07 — Live end-to-end verification of the multi-photo flow (real submission)
- **Changes**:
  - **Migration applied**: ran the updated `backend/supabase_schema.sql` in the Supabase SQL Editor (adds `photo_paths jsonb` to `complaints` + backfills existing `photo_path` rows).
  - **Automated worker test**: inserted a synthetic 2-photo pending row via the service role, ran `worker.py --once` → downloaded `input_0.jpg`/`input_1.jpg`, ran SAM 3 on each (photo 0: 6 piles, photo 1: 1 pile), aggregated `priority = high`, `photo_count = 2`, and uploaded `results/<job>/photo_0|photo_1/{overlay.png, mask_*.png}` (signed-URL fetch of an overlay returned a valid PNG). Test row and all test storage objects were deleted afterwards.
  - **Real browser test**: signed in at `localhost:8000` and submitted **CMP-2026-14232** with 2 photos → the worker locked it within ~1s and returned `processing_status = completed`, `priority = high`, `garbage_detected = true`, `photo_count = 2`, `pile_count = 6`, with per-photo overlays under `results/<job>/photo_N/`. This exercised the full frontend upload path (`createRemoteComplaint` multi-upload + `photo_paths` insert).
  - **UI checks**: photo grid attach / per-photo remove / "Remove All" all work; complaint cards show the photo strip with an "N photos" chip. `node --check` on every frontend file and `py_compile` on the backend are clean.
  - **Docs & cleanup**: README quick-start, journey, ASCII flow diagram and worker description now describe the multi-photo flow (up to 4 photos, per-photo SAM 3, median aggregation, `results/<job>/photo_N/` artifacts). Added `.playwright-mcp/` (browser-test output) to `.gitignore`, and stopped the local frontend + worker processes when finished.
- **Simple summary**: We applied the database update, pushed a two-photo complaint through the whole system from a real browser session, and confirmed the AI analysed each photo separately and saved an overlay picture for each one. Your complaint came back marked "high priority" within about a second. All test data was cleaned up and the local servers were stopped afterwards.

### 2026-12-07 — Multi-photo complaints: up to 4 photos, SAM 3 per photo, median priority
- **Changes**:
  - **Schema** (`backend/supabase_schema.sql`): added a `photo_paths jsonb` column to `complaints` with an idempotent `alter table ... add column if not exists` + a backfill that wraps existing `photo_path` rows into `[photo_path]`. `photo_path` is kept as the first photo so old rows/code keep working. **Re-run this block in the Supabase SQL Editor before testing a multi-photo upload.**
  - **Capture UI** (`frontend/index.html`, `styles.css`, `app.js`): the complaint form now takes up to **4 photos** — the file input is `multiple`, live-camera captures append to the set, and attached photos render as a thumbnail grid with per-photo ✕ buttons, numbered index chips, and a **Remove All** action. EXIF GPS is read per photo (the first photo that carries it becomes the location fallback), and complaint cards show the extra photos as a small strip with an "N photos" chip.
  - **Upload** (`frontend/data.js`): `createRemoteComplaint()` uploads each photo to `<uid>/<code>/<index>.jpg` and writes `photo_paths` (plus `photo_path` = first photo); `fetchUserComplaints()` signs all paths in one `createSignedUrls()` call and maps them into `photoDataUrls`. Storage RLS already keys off the first folder (the uid), so no policy change was needed.
  - **Backend** (`backend/worker.py`, `backend/services/job_processor.py`, `backend/services/storage.py`): the worker downloads every photo (`input_0.jpg`, `input_1.jpg`, …), `JobProcessor.process_images()` runs the full SAM 3 pipeline per photo, and results are aggregated — **priority = median band across photos** (rated photos only, never summed/maxed, per the project plan), `pile_count` = max, `garbage_detected`/`reportable_garbage` = true if any photo qualifies, `needs_review` = any photo or location flag. Per-photo detail (overlays, masks, metrics) lives in `ai_result.photos`; multi-photo jobs write to `outputs/<job>/photo_N/`, single-photo jobs keep the old flat layout. `run_local.py --image a.jpg b.jpg` now accepts multiple images.
  - **Verified**: `py_compile` on touched Python files, `node --check` on every frontend JS file, unit checks on `median_priority()` (`['low','high','medium'] → medium`, `['high','high','low'] → high`, `['not_rated','not_rated'] → not_rated`), a real 2-photo run (`local_test_multi`: 7 detections, priority `high`, `photo_0/` + `photo_1/` artifacts) and a 1-photo run (`local_test_single`) confirming backward-compatible output paths.
- **Simple summary**: You can now attach up to four photos of the same garbage spot (from the camera or your files) instead of just one, because one blurry angle is often not enough. Each photo is analysed separately by SAM 3, and the app combines them by taking the middle ("median") priority rather than adding them up, so a single close-up shot can't wrongly push a complaint to the top of the queue. The background worker now downloads and processes every attached photo, saves an overlay for each, and stores the per-photo detail alongside the single overall priority.

### 2026-12-06 — Complaint drafting, review & assisted filing; stuck-job recovery; bucket-name fix
- **Changes**:
  - **Stuck jobs** (`backend/worker.py`, `services/supabase_client.py`, `supabase_schema.sql`): new `reclaim_stale_jobs()` runs on startup and about once a minute. Jobs in `processing` longer than `WORKER_STALE_JOB_TIMEOUT_SEC` (default 600) go back to `pending`; after `WORKER_MAX_JOB_ATTEMPTS` (default 3) they are marked `failed`. New `processing_attempts` column, incremented when a job is locked.
  - **Location enrichment** (new `backend/services/geocoding.py`): `reverse_geocode()` gets the street address from OpenStreetMap Nominatim (1.1 s spacing, in-process cache, `NOMINATIM_USER_AGENT`). `WardLookup` does a pure-Python point-in-polygon test against a ward GeoJSON (`WARD_GEOJSON_PATH`) and flags when the GPS accuracy circle crosses a ward boundary.
  - **Complaint draft** (new `backend/services/complaint_draft.py`): `build_complaint_draft()` fills a fixed template (subject, body, structured fields, review reasons) for reportable garbage only. The worker writes `address`, `ward`, `complaint_draft` and `draft_status = 'draft'`; enrichment errors never fail the AI job. New `complaint_draft` and `draft_status` (`none/draft/approved/filed`) columns.
  - **Review panel** (`frontend/app.js`, `data.js`, `index.html`, `styles.css`): "Draft ready" badge and **Review Draft** button on cards; modal with photo + AI overlay, review warnings, editable address/ward/subject/text (address/ward edits update the text), confirmation tick, Save / Approve / Mark as Filed. Editing after approval sends it back to `draft`.
  - **Assisted filing** (`frontend/app.js`, `config.js`): Print / Save as PDF (print-friendly page with photo + overlay), Download Photo, and filing channels from `FILING_CHANNELS` (CPGRAMS, GBA/BBMP site, ward email via `mailto:`, helpline 1533). Records channels opened, channel used and the portal reference number.
  - **Bug fix:** worker defaulted to storage bucket `complaint-photos`, but the schema, policies and frontend use `complaint-photo`; worker defaults and `backend/.env.example` now match.
  - **Docs:** README updated (journey steps, project structure, worker env vars, new "Complaint Drafting & Filing" section, troubleshooting rows, roadmap).
  - Verified: `py_compile` on backend files; draft builder and ward lookup tested offline with a sample `result.json` and a synthetic two-ward GeoJSON; JS files syntax-checked with QuickJS; body-line rewrite logic unit-tested. **Not yet tested end-to-end** against Supabase/Nominatim or in a browser.
  - **Needs a DB update:** re-run `backend/supabase_schema.sql` (or its `alter table ... add column if not exists` lines).
- **Simple summary**: When the AI confirms garbage, the app now writes the complaint for you — with the street address, ward (if you add a ward map), GPS link, priority and what was found. You check it next to the photo, fix anything, tick "I confirm", and approve it. Then you can save it as a PDF, email it, or open the government portal with the text already copied, and note the complaint number you get back. Also, if the AI worker crashes halfway through a photo, that photo is now retried automatically instead of being stuck forever, and a mismatched storage folder name that could stop the worker from finding photos was fixed.

### 2026-12-06 — Doubtful-detection colors (backend overlay + frontend) & near-instant worker polling
- **Changes**:
  - **Backend overlay colors** (`backend/utils/image_utils.py`): `save_mask_overlay()` now takes per-pile `confidences`. Confident piles (confidence ≥ 0.50) get a solid red "garbage" color; doubtful piles get a plain random neutral color (grey/teal/sand) — still marked as garbage but with no priority/danger styling. Added `CONFIDENT_COLOR`, `DOUBTFUL_COLORS`, `DOUBTFUL_CONFIDENCE` constants.
  - **Frontend match** (`frontend/map.js`, `styles.css`, `index.html`, `app.js`): `not_rated` complaints now render as a plain neutral dot (`#9AA39B`, uniform small radius — no size/intensity signal), badge text shows **"Needs Review"** instead of literal `not_rated priority`, and the map legend gained a grey "Needs Review" entry. Confident priorities keep their red/amber/green styling.
  - **Worker latency:** created `backend/.env` with `WORKER_POLL_INTERVAL_SEC=1` (gitignored; root `.env` still supplies Supabase URL/key via fallback load) so a submitted complaint is picked up within ~1s instead of 5s. Documented that `worker.py` (no `--once`) must be left running for continuous processing.
  - Verified: `py_compile` on touched Python files, `node --check` on `map.js`/`app.js`, fresh `run_local.py` run producing `backend/outputs/local_test_v3/` (`result.json`, `overlay.png`, `mask_1..6.png`).
- **Simple summary**: When the AI isn't very sure a pile is garbage, it's now shown as a plain grey "Needs Review" dot/badge with no scary red priority styling — confident detections keep the strong colors, both on the saved overlay image and on the web map. We also sped up the background worker so it notices your new complaint within a second instead of waiting 5 seconds, as long as the worker terminal is left running.

### 2026-12-05 — Dropped Depth Anything V2; mask-only SAM 3 priority (area + pile count)
- **Changes**:
  - **Deleted** `backend/ai/depth_estimator.py` entirely.
  - **Rewrote** `backend/ai/volume_estimator.py`: no depth input used; returns per-pile `area_ratio`, `area_px`, and `cutoff_at_edge` from the SAM 3 mask only (`depth_m` param kept as ignored no-op for call-site compatibility).
  - **Rewrote** `backend/ai/priority.py`: priority = combination of single-pile **area band** (low &lt;1%, medium 1–5%, high &gt;5% of frame) and **pile-count band** (3+ piles → at least medium, 6+ → at least high); takes whichever band is higher. Adds boundary + low-confidence review flags and a `signals` dict (`area_ratio`, `area_band`, `pile_count`, `count_band`) for the UI. Removed all `ground_fit_ok` / m³ logic.
  - **Rewrote** `backend/services/job_processor.py`: removed `DepthEstimator` import/instantiation and all depth hooks; now passes `area_ratio` + `pile_count` into `assign_priority`; added top-level `pile_count` and per-detection `area_px`/`area_ratio`/`priority_reason`/`priority_signals` into `result.json` / `ai_result`.
  - **Docs:** updated `COMMANDS.md` next-steps (removed Phase 2 depth integration, added priority-threshold tuning), `markdown.md` project-setup blurb, and noted the pivot here. Project plan doc left as historical reference.
  - Verified: no remaining `DepthEstimator`/`depth_estimator` imports in backend Python; `node`/`py_compile` checks + local `run_local.py` pipeline re-run.
- **Simple summary**: We removed the Depth Anything depth model from the project completely. SAM 3 still finds and masks garbage piles exactly as before, but now we decide High/Medium/Low priority just from those masks — how much of the photo one pile covers and how many separate piles there are (a street full of scattered litter ranks higher than one small pile). The worker, JSON output, and docs are updated; no fake cubic-metre numbers are shown anymore.

### 2026-12-05 — Fixed Supabase RLS & GRANT permissions (frontend upload + backend worker both working)
- **Changes**:
  - Diagnosed two runtime errors end-to-end: (1) frontend upload failed with `permission denied for table complaints` (RLS insert policy missing/not matching), and (2) backend `worker.py --once` failed first with `PGRST205 Could not find the table` (schema never executed) and then with `42501 permission denied` + `GRANT ... TO service_role` hint (table-level grants missing — `service_role` bypasses RLS but still needs Postgres GRANTs).
  - Ran a single idempotent SQL block in Supabase SQL Editor that creates `public.complaints` (if missing), re-creates all three per-user RLS policies (`select`/`insert`/`update` with `auth.uid() = user_id`), grants `SELECT/INSERT/UPDATE/DELETE` on the table to `service_role` and `authenticated`, grants `USAGE` on schema `public`, ensures the private `complaint-photo` bucket + storage policies exist, and grants full `storage.objects`/`storage.buckets` access to `service_role` and `authenticated`.
  - Confirmed `backend/.env` is missing — the worker correctly falls back to root `.env` for `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`; noted creating `backend/.env` as a future hardening step so the service-role key isn't mixed with the public anon key file.
  - Verified both paths work: signed-in frontend upload inserts a `pending` row + photo into Storage, and `python backend/worker.py --once` polls, locks, and processes the job without permission errors.
- **Simple summary**: The web app couldn't save complaints and the GPU worker couldn't read them because the Supabase table was either missing or locked down without the right database permissions. We ran one all-in-one SQL script that creates the table, sets up per-user security rules, and gives both the browser (logged-in user) and the local Python worker (service key) exactly the access they need — now uploads and AI processing both work end-to-end.

### 2026-12-05 — Connected Supabase DB & Storage (`complaints` + `complaint-photo`)
- **Changes**:
  - Created `backend/supabase_schema.sql` defining `public.complaints` (with location, photo path, AI queue/result columns, `updated_at` trigger, and per-user RLS policies) and the private `complaint-photo` Storage bucket with authenticated upload/read policies.
  - Installed `supabase==2.34.1` in the `sam3` conda environment and verified `create_supabase_client()` connects using `.env`.
  - Updated `frontend/data.js`, `frontend/app.js`, and `frontend/styles.css` so signed-in users upload complaint photos to Supabase Storage, insert `pending` jobs into `public.complaints`, load their real complaints with signed photo URLs, and save cleanup acknowledgments directly to Postgres (while keeping `localStorage` for Preview Mode).
- **Simple summary**: We set up the database schema and private photo storage bucket plan, installed the Supabase Python client for your GPU worker, and wired the web dashboard so logged-in users' photos and complaints save straight to Supabase instead of just browser storage.

### 2026-12-04 — Built modular Python AI `backend/` (Phase 1) & verified local SAM 3 run
- **Changes**:
  - Created `backend/ai/` (`detector.py`, `depth_estimator.py`, `volume_estimator.py`, `priority.py`), `backend/services/` (`supabase_client.py`, `storage.py`, `job_processor.py`), `backend/utils/` (`image_utils.py`, `validation.py`), `backend/run_local.py`, `backend/worker.py`, `backend/requirements.txt`, and `backend/.env.example`.
  - Implemented union-find mask merging in `GarbageDetector` (no `scipy` dependency needed) so overlapping prompt detections merge into distinct piles.
  - Left `depth_estimator.py` and `volume_estimator.py` cleanly stubbed for Phase 2 Depth Anything V2 integration.
  - Verified syntax (`py_compile`) across all 11 backend Python files and ran `backend/run_local.py --image images/garbage.jpg --job-id local_test` on the RTX 5050 Laptop GPU: merged 158 raw detections into 6 piles (`4264 MB` peak VRAM, `2292.6 ms`), saved `mask_1.png`–`mask_6.png`, `overlay.png`, and `result.json` in `backend/outputs/local_test/`.
  - Updated `COMMANDS.md` with `backend/run_local.py` and `backend/worker.py` commands.
- **Simple summary**: We built the modular `backend/` Python package with separate files for SAM 3 detection, location/reporting validation, Supabase job polling, and clean placeholder hooks for Depth Anything V2. Testing it locally on your RTX 5050 produced structured JSON, merged 158 raw mask hits into 6 distinct garbage piles, and saved the masks and overlay cleanly.

### 2026-12-03 — Tested precise concrete prompts (`taco_50_v2`): Recall 54% → 88%, IoU 0.32 → 0.51
- **Changes**:
  - Added `PRECISE_PROMPTS` (10 concrete prompts) to `eval_sam3/config.py` and `--precise-prompts` + `--conf-threshold` (default `0.35`) to `eval_sam3/run_inference.py`.
  - Ran `taco_50_v2` on the same 50 TACO images on RTX 5050 Laptop GPU (`1166 ms/img`, `6.57 GiB` peak VRAM).
  - Results jumped from `54.0%` → **`88.0%` Recall** (`TP=44, FN=6`) and `0.3192` → **`0.5073` Mean Mask IoU**. Strongest new prompts were `"plastic wrapper"` (30% recall) and `"plastic bottle"` (28% recall), while lowering `confidence_threshold` to `0.35` boosted `"litter"` (42% → 56%) and `"plastic waste"` (34% → 42%).
  - Generated `eval_outputs/taco_50_v2/gallery.html`.
- **Simple summary**: Adding precise everyday litter prompts (like `"plastic bottle"`, `"plastic wrapper"`, `"aluminum can"`) and lowering SAM 3's internal threshold from 0.50 to 0.35 boosted Recall from 54% to 88% and Mask IoU from 0.32 to 0.51 on the exact same 50 TACO images. Next, we need clean-road and hard-negative photos to make sure Precision stays >= 90%.

### 2026-12-03 — Ran 50-image TACO SAM 3 benchmark (`taco_50`)
- **Changes**: Ran `eval_sam3/run_inference.py --run-name taco_50 --limit 50`, `evaluate.py`, and `report.py` on the RTX 5050 Laptop GPU (`sam3` conda env) across all 4 prompts. Results: **671.0 ms/image** avg latency, **6.13 GiB (6280 MB)** peak VRAM (zero OOMs), **54.0% recall** (`TP=27, FN=23`), **0.3192 Mean Mask IoU** against TACO COCO polygons (per-prompt recall: `"litter"` 42%, `"plastic waste"` 34%, `"trash bag"` 16%, `"garbage pile"` 4%). Precision was 100% only because TACO contains no clean-road negative images. Saved visual gallery to `eval_outputs/taco_50/gallery.html`.
- **Simple summary**: We tested SAM 3 on the first 50 TACO images on your RTX 5050. Speed and memory look great (0.67s per image, 6.13 GB peak VRAM out of 8 GB). Recall was 54% with 0.32 Mask IoU because TACO is full of tiny single litter items rather than big roadside piles—so the next key step is adding your real local roadside photos (both garbage piles and clean/hard-negative roads) to measure true Precision and Recall.

### 2026-12-03 — Passed SAM 3 RTX 5050 GPU smoke test (`smoke_test`)
- **Changes**: Ran `eval_sam3/run_inference.py --smoke-test --run-name smoke_test` in the `sam3` conda environment on **NVIDIA GeForce RTX 5050 Laptop GPU** across all 4 prompts (`"garbage pile"`, `"litter"`, `"trash bag"`, `"plastic waste"`). Recorded **4.16 GiB (4264 MB) peak VRAM** (well within 8 GB) and **1,983 ms** latency (cold first pass) with `max_score = 0.852` and `33.36%` union mask area. Updated `COMMANDS.md` with `conda activate sam3`.
- **Simple summary**: We ran our first real GPU smoke test of SAM 3 on your RTX 5050 across all four garbage prompts. It passed easily—using only 4.16 GB of your 8 GB VRAM and taking ~2 seconds on the very first image with a strong 0.85 confidence detection.

### 2026-12-02 — Downloaded TACO dataset (200 images) & created `COMMANDS.md`
- **Changes**:
  - Created `COMMANDS.md` with all key commands (frontend server, `.env` sync, Phase 0 SAM 3 testing, TACO download, Git workflow, and upcoming backend/deployment commands).
  - Cloned official `pedropro/TACO` into gitignored `datasets/taco_repo/`, added a resilient multi-threaded `eval_sam3/download_taco.py` helper (preferring full-res `flickr_url` so polygon masks align with `annotations.json`), downloaded 200/200 TACO images with 0 failures into `datasets/taco/data/`, and generated `datasets/manifest.csv`.
- **Simple summary**: We put all your important project commands into one easy-to-use `COMMANDS.md` cheat sheet, cloned the official TACO repo, and downloaded 200 real TACO litter images (with their polygon mask annotations) into `datasets/taco/data/` so you can start testing SAM 3 right away.

### 2026-12-02 — Built Phase 0 SAM 3 evaluation pipeline (`eval_sam3/`)
- **Changes**:
  - Created `eval_sam3/config.py`, `eval_sam3/prepare_dataset.py`, `eval_sam3/run_inference.py`, `eval_sam3/evaluate.py`, and `eval_sam3/report.py`.
  - Created gitignored `datasets/raw/<category>/`, `datasets/taco/`, `datasets/annotations/`, and `eval_outputs/` directories and added `datasets/` & `eval_outputs/` to `.gitignore`.
  - Added automatic TACO COCO dataset ingestion (`annotations.json` + `batch_*`), session-grouped 60/20/20 train/val/test splitting (zero session leakage), single-image multi-prompt SAM 3 inference (`bfloat16`, feature reuse across `"garbage pile"`, `"litter"`, `"trash bag"`, `"plastic waste"`, latency & peak VRAM logging), validation threshold sweeping (`score_threshold` + `min_area_ratio`), COCO polygon Mask IoU calculation, and an interactive `gallery.html` visual review page.
  - Verified syntax (`py_compile`) and unit-tested grouped splitting & Precision/Recall/F1 math.
- **Simple summary**: We built the full Phase 0 testing toolkit for SAM 3 so you can drop in your local phone photos and the TACO dataset, split them cleanly into train/val/test without duplicates leaking, run SAM 3 across all four prompts while measuring speed and GPU memory, calculate Precision/Recall/F1/IoU, and visually inspect every mask in a filterable HTML gallery.

### 2026-12-01 — Moved Supabase URL & key to `.env` for safe Git commits
- **Changes**: Moved `SUPABASE_URL` and `SUPABASE_ANON_KEY` out of `frontend/config.js` into gitignored `.env`, added `.env.example`, created `serve_frontend.py` to serve `frontend/` and inject `/env.js` from `.env`, added `<script src="./env.js"></script>` to `frontend/index.html`, and added `frontend/env.js` to `.gitignore`. Verified `serve_frontend.py` and `.env` parsing.
- **Simple summary**: We pulled your Supabase URL and key out of the tracked JS file and into a private `.env` file so they won't be pushed to GitHub. Running `python3 serve_frontend.py` automatically feeds those `.env` values to the browser at runtime.

### 2026-12-01 — Verified live Supabase + Resend 6-digit OTP auth end-to-end
- **Changes**: Configured Supabase project URL and public publishable key in `frontend/config.js` with Resend custom SMTP (`smtp.resend.com:465`) in Supabase Dashboard. Verified live 6-digit email OTP signup, account activation, and password login on `http://localhost:8000`.
- **Simple summary**: Connected the frontend to your live Supabase project and Resend email SMTP, and confirmed that signing up with a 6-digit email OTP and logging into CleanStreet works end-to-end.

### 2026-12-01 — Upgraded signup to Name + Email + Password with 6-digit OTP & resend timer
- **Changes**:
  - Updated `frontend/index.html`, `frontend/auth.js`, `frontend/app.js`, and `frontend/styles.css` for the Resend-backed Supabase 6-digit OTP signup flow.
  - Added a **Full name** field (`#reg-name`) to signup, storing `full_name` in Supabase user metadata (`options.data.full_name`) and displaying the user's name and initials in the sidebar after login.
  - Enforced strict 6-digit numeric OTP input (`pattern="[0-9]{6}"`, `maxlength="6"`, live non-digit stripping) and verified via `supabase.auth.verifyOtp({ email, token, type: "signup" })`.
  - Added a 60-second **Resend OTP** countdown timer (`Resend OTP (59s)`) with disabled styling and refined error handling for incorrect, invalid, and expired OTPs.
  - Verified JS syntax (`node --check`) and OTP error classification checks.
- **Simple summary**: We updated the signup screen to ask for full name, email, and password, and tightened the email verification step to a clean 6-digit OTP with a 60-second resend cooldown timer. Once verified via your Resend + Supabase SMTP setup, the user's name shows up in the sidebar and they go straight into CleanStreet.

### 2026-11-30 — Added Supabase Email & Password Auth with initial OTP verification
- **Changes**:
  - Created `frontend/config.js` (public `SUPABASE_URL` / `SUPABASE_ANON_KEY` config; never stores service keys) and `frontend/auth.js` wrapping `@supabase/supabase-js` v2 (`persistSession`, `autoRefreshToken`, `flowType: "pkce"`).
  - Implemented registration with email + password and one-time initial email OTP verification (`signUp` → `verifyOtp(type: "signup")` + `resend`), standard email + password login for verified users without repeat OTP (`signInWithPassword`), and email-based forgot-password reset (`resetPasswordForEmail` + `PASSWORD_RECOVERY` → `updateUser`).
  - Handled incorrect credentials, unverified emails (with one-click resend OTP shortcut), expired/invalid OTPs, and password strength validation; cleared password fields immediately and never stored passwords in plain text.
  - Added mobile-friendly auth views and sidebar Sign Out / user email display in `frontend/index.html`, `frontend/styles.css`, and `frontend/app.js` (with a Preview Mode button shown only while Supabase keys are not yet configured).
  - Verified all JS files with `node --check` and unit-checked error classification & password validation helpers.
- **Simple summary**: We added login and signup powered by Supabase Auth. New users register with email and password, enter a one-time email OTP to activate their account, and from then on sign in directly with just email and password. We also added forgot-password email resets, clear handling for wrong passwords, unverified emails, and expired OTPs, plus a Sign Out button in the sidebar.

### 2026-11-28 — Added Nearby Location Search to manual map picker
- **Changes**: Added `searchNearbyLocations()` to `frontend/location.js` using Komoot Photon (free OpenStreetMap-based typeahead geocoder biased to the current map center) with a built-in offline landmark fallback. Added the search input and live suggestions dropdown to `#manual-picker-box` in `frontend/index.html`, styled them in `frontend/styles.css`, and wired debounced search + auto-pan/zoom (`setCenter(..., 16)`) + **Confirm Location** in `frontend/app.js`. Verified JS syntax with `node --check`.
- **Simple summary**: We added a live search bar right above the manual pin map so users can type a street, building, or landmark, see matching nearby suggestions as they type, tap one to jump the map and pin straight there, fine-tune by zooming/dragging, and hit Confirm Location to save it.

### 2026-11-28 — Simplified complaint form & added 3-tier location detection
- **Changes**:
  - Updated `frontend/index.html`, `frontend/styles.css`, and `frontend/app.js` so registering a complaint only asks for a **photo** (live camera or file upload) and a **short note**—no manual ward/address/coordinate typing.
  - Added `frontend/location.js` with `BrowserLocationWatcher` (`navigator.geolocation.watchPosition`, accuracy ≤ 50 m & freshness ≤ 10 s validation) and a client-side JPEG EXIF GPS (`0x8825`) extractor fallback.
  - Added `LocationPickerMap` to `frontend/map.js` using MapLibre + OpenFreeMap (with a draggable/zoomable offline fallback), a fixed centre pin, live pin coordinates, a "Use Current Location" button, and pin confirmation.
  - Added `location_utils.py` and wired `resolve_location()` into `test_sam3.py` so location metadata (`source`, `lat`, `lon`, `accuracy_m`, `confirmed`, `needs_manual_selection`) is resolved alongside SAM 3 detection and saved to `outputs/<stem>_report.json` (also removed the unused `ImageDraw` import).
  - Verified all JS files (`node --check`), Python syntax (`py_compile`), and unit assertions on `location_utils.py`.
- **Simple summary**: Users now just attach a photo and a quick note to file a complaint. The app automatically tries browser GPS first (checking that it's accurate and fresh), falls back to GPS hidden inside the photo's EXIF data if needed, and if neither works it opens a map with a fixed center pin so the user can slide the map into place and confirm the spot. The same location check is also connected to the SAM 3 Python script and saved in a JSON report.

### 2026-11-28 — Built initial frontend dashboard (`frontend/`)
- **Changes**: Created `frontend/index.html`, `frontend/styles.css`, `frontend/data.js`, `frontend/map.js`, and `frontend/app.js`. Implemented 4 views (Dashboard, Ongoing Complaints, Complaints History, Complaint Map), cleanup acknowledgment modal ("Yes, garbage is cleaned" vs "No, garbage is still there" with optional note and `localStorage` persistence), priority/status filters & search, sample complaint registration modal, and MapLibre/OpenFreeMap integration with an interactive offline SVG map fallback. Applied the base color palette (`#15370D`, `#728E6D`, `#E5CD82`, `#FFF2B4`). Verified all JS modules with `node --check`.
- **Simple summary**: We built the first version of the web dashboard with four screens—Dashboard, Ongoing Complaints, History, and a Complaint Map—styled in your green, sage, sand, and cream colors. Users can check their active complaints, click an acknowledgment button to confirm whether the garbage was actually cleaned or still there, filter past history, and view each complaint's pin on the map (with a built-in preview map that still works even without internet).

### 2026-11-28 — Cleaned up `markdown.md` format
- **Changes**: Simplified wording and layout across `markdown.md`, removed the 6-phase plan section, and added a plain-language summary under every changelog entry.
- **Simple summary**: We tidied up this tracker so it's shorter and easier to scan, dropped the 6-phase roadmap notes, and set a rule to include a quick, plain-English tech summary after each logged change.

### 2026-11-28 — Read `Roadside_Garbage_Detector_Project_Plan.md`
- **Changes**: Added `Roadside_Garbage_Detector_Project_Plan.md` to the project setup list and reviewed its contents (mobile web capture + GPS, local RTX 5050 SAM 3 + Depth Anything V2 worker, free-tier web/DB/map stack, and assisted complaint filing).
- **Simple summary**: We read through the project plan doc to understand the overall goal—capturing roadside garbage photos with GPS, running SAM 3 and depth estimation on a local GPU to rank pile size, showing them on a map, and preparing complaints.

### 2026-11-28 — Initial project check & tracker created
- **Changes**: Inspected `sam3/`, `test_sam3.py`, `.gitignore`, `images/`, `models/`, and `outputs/`. Ran `py_compile` on `test_sam3.py`, checked git status, verified BPE asset, and created `markdown.md`.
- **Simple summary**: We checked what files are in the workspace, confirmed the SAM 3 test script has valid Python syntax and its vocab file is present, and set up this log file to record all future changes.
