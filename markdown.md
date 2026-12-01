# SAM3 Project Log (`markdown.md`)

A simple tracker for what is in this project and every change we make.

---

## Project Setup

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
