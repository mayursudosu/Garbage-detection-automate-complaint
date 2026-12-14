# CleanStreet — Complete Local Setup Guide (`SETUP.md`)

This guide walks you step by step from a **brand-new clone** to running the full **CleanStreet** project locally (Public Landing Page, Citizen Portal, Admin Control Room, SAM 3 AI Worker, and Automated Location-Based BBMP Emailing).

---

## Before Deleting Your Old Local Copy (Quick Backup Reminder)

Your code is safely stored on GitHub, and your database + photos live in Supabase. The only things **not** in GitHub (intentionally gitignored for security) are:

1. **Your `.env` and `backend/.env` values** — you can always re-copy `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` from your Supabase Dashboard (**Project Settings → API**).
2. **Your Gmail App Password** (or you can generate a fresh one in 1 minute).
3. **SAM 3 model weights** (~3.4 GB) — re-downloaded automatically from Hugging Face once you log in.

---

## Prerequisites

- **Git**
- **Python 3.10+** (for running the frontend server and tests)
- **Miniconda / Conda** (recommended for the PyTorch + SAM 3 AI worker)
- **GPU**: NVIDIA GPU with ~8 GB+ VRAM recommended for fast SAM 3 inference *(CPU works too, just slower)*
- **Free Accounts**:
  - [Supabase](https://supabase.com/) (Database, Auth, Storage)
  - [Hugging Face](https://huggingface.co/) (with approved access to `facebook/sam3`)
  - [Gmail](https://myaccount.google.com/apppasswords) (free App Password for sending complaint emails)
  - Optional: [Resend](https://resend.com/) (free custom SMTP in Supabase Auth for reliable 6-digit signup OTP emails)

---

## Step 1 — Clone the Project

```bash
git clone https://github.com/mayursudosu/Garbage-detection-automate-complaint.git
cd Garbage-detection-automate-complaint
```

---

## Step 2 — Set Up the AI Environment (Conda + PyTorch + SAM 3)

Create an isolated Conda environment for the AI worker:

```bash
conda create -n sam3 python=3.12 -y
conda activate sam3
```

### 2a. Install PyTorch
- **With NVIDIA GPU (CUDA 12.4 example — match your `nvidia-smi` CUDA version):**
  ```bash
  pip install torch torchvision --index-url https://download.pytorch.org/whl/cu124
  ```
- **CPU-only machine:**
  ```bash
  pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
  ```

### 2b. Install SAM 3 & Backend Dependencies
```bash
git clone https://github.com/facebookresearch/sam3.git
pip install -e ./sam3
pip install -r backend/requirements.txt
```

### 2c. Authenticate with Hugging Face (to download SAM 3 weights)
1. Request access to **`facebook/sam3`** on Hugging Face (if you haven't already).
2. Log in once from your terminal:
   ```bash
   huggingface-cli login
   ```
   Paste your Hugging Face Read token. The first time the worker runs, it will automatically download the SAM 3 checkpoint into your local Hugging Face cache.

---

## Step 3 — Set Up Supabase (Database, Auth, Storage & Admin)

*(If you are reusing your existing Supabase project, you can skip creating a new one and jump straight to Step 4!)*

1. Create a new free project at [supabase.com](https://supabase.com/).
2. Open **SQL Editor → New Query**, paste the entire contents of **`backend/supabase_schema.sql`**, and click **Run**.
   - This creates all tables (`complaints`, `admins`, `admin_sessions`, `complaint_events`, `citizen_notifications`, `complaint_followups`, `complaint_verifications`, `complaint_supports`, `complaint_progress_updates`), RLS policies, table `GRANT`s, triggers, RPCs, and the private `complaint-photo` storage bucket.
3. **Create your first Admin account** (run this once in SQL Editor, replacing the username and a 10+ character password):
   ```sql
   insert into public.admins (username, password_hash)
   values ('admin', extensions.crypt('ChooseAStrongPassword123!', extensions.gen_salt('bf')))
   on conflict (username) do update set password_hash = excluded.password_hash;
   ```
4. **Enable 6-Digit Email OTP Signup**:
   - In Supabase Dashboard → **Authentication → Email Templates → Confirm signup**, include `{{ .Token }}` in the email body so new users receive a 6-digit code.
   - *(Recommended)* Under **Project Settings → Authentication → SMTP Settings**, enable **Custom SMTP** (e.g. Resend: host `smtp.resend.com`, port `465`, user `resend`, password = your Resend API key) so signup OTP emails don't hit Supabase's default rate limits.

---

## Step 4 — Create Your Local `.env` Files

You need **two** `.env` files (both are gitignored and stay only on your machine).

### 4a. Root `.env` (for the Frontend)
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```
Open `.env` and fill in your **public** Supabase keys (from **Supabase Dashboard → Project Settings → API**):
```env
SUPABASE_URL=https://YOUR_PROJECT_ID.supabase.co
SUPABASE_ANON_KEY=YOUR_PUBLIC_ANON_OR_PUBLISHABLE_KEY
```

### 4b. `backend/.env` (for the AI Worker & Emailer)
Copy `backend/.env.example` to `backend/.env`:
```bash
cp backend/.env.example backend/.env
```
Open `backend/.env` and fill in your **Service Role key** + **Gmail App Password**:
```env
SUPABASE_URL=https://YOUR_PROJECT_ID.supabase.co
SUPABASE_SERVICE_ROLE_KEY=YOUR_SERVICE_ROLE_SECRET_KEY
SUPABASE_STORAGE_BUCKET=complaint-photo

WORKER_POLL_INTERVAL_SEC=5
WORKER_STALE_JOB_TIMEOUT_SEC=600
WORKER_MAX_JOB_ATTEMPTS=3
DUPLICATE_RADIUS_M=40
NOMINATIM_USER_AGENT=CleanStreet-worker/1.0

# Automatic BBMP SWM Complaint Emails (Gmail App Password)
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=yourgmail@gmail.com
SMTP_PASSWORD=your16charapppassword
MAIL_FROM=yourgmail@gmail.com
MAIL_FROM_NAME=CleanStreet Complaints

# Safety lock: true = sends to MAIL_TEST_RECIPIENT only; false = sends live to BBMP!
MAIL_TEST_MODE=true
MAIL_TEST_RECIPIENT=yourgmail@gmail.com
```

> **Note:** You do **not** need to set `WARD_EMAILS_PATH` — CleanStreet automatically loads `backend/bbmp_swm_recipients.csv` (39 Bengaluru BBMP SWM divisional, zonal, and central offices).

#### How to Get a Free Gmail App Password (1 Minute)
1. Go to [myaccount.google.com/security](https://myaccount.google.com/security) and make sure **2-Step Verification** is **On**.
2. Go to [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords).
3. Enter `CleanStreet`, click **Create**, and paste the 16-character password (without spaces) into `SMTP_PASSWORD`.

---

## Step 5 — Run CleanStreet Locally

Open **two terminals** inside the project folder:

### Terminal 1 — Start the Frontend & Admin API Server
```bash
python3 serve_frontend.py
```
- **Public Landing Page & Citizen Portal:** `http://127.0.0.1:8000/`
- **Hidden Admin Control Room:** `http://127.0.0.1:8000/meisadmin`

*(To use a different port, run `python3 serve_frontend.py 5173`. To access from a phone on the same Wi-Fi, run `python3 serve_frontend.py 8000 0.0.0.0`.)*

### Terminal 2 — Start the AI & Auto-Email Worker
```bash
conda activate sam3
python backend/worker.py
```
Leave this terminal running. It polls Supabase every 5 seconds, runs SAM 3 on new complaints, reverse-geocodes the GPS coordinates, matches the Bengaluru BBMP SWM office, and emails the complaint with photos + AI overlay attached.

---

## Step 6 — Run Automated Tests (Optional Sanity Check)

The test suite runs **135 tests** in under 1 second with **no GPU, no SAM 3 weights, and no Supabase connection required**:

```bash
pip install -r backend/requirements-test.txt
python3 -m pytest -q
```

---

## Step 7 — Quick End-to-End Test Walkthrough

1. **Public Landing Page & Dark Mode**: Open `http://127.0.0.1:8000/` while logged out → try the interactive walkthrough and the Light/Dark toggle.
2. **Citizen Sign Up / Login**: Click **Get Started** → register with email & password → verify with the 6-digit OTP → land on the Citizen Dashboard.
3. **Register a Complaint**: Click **+ Register Complaint** → upload a garbage photo + short note → confirm the pin on the map → submit.
4. **Watch AI + Auto-Email**: Watch Terminal 2 (`worker.py`) detect garbage and send the email. Refresh the dashboard to see the **✓ Email sent** assurance banner right on the complaint card.
5. **Admin Control Room**: Open `http://127.0.0.1:8000/meisadmin` → sign in with your admin username/password → open the complaint → test **Update complaint progress** (both Standard Status and Custom Progress Update with photo evidence) and the **Complaint Map**.
6. **Citizen Timeline & Notifications**: Return to `http://127.0.0.1:8000/` → check the **Notifications Bell** and click **Track & Follow-up** to see the highlighted **Latest Update**, chronological timeline, and clickable admin evidence photos.

---

## Switching to Live BBMP Emails

- Keep **`MAIL_TEST_MODE=true`** in `backend/.env` while testing so test emails only go to `MAIL_TEST_RECIPIENT`.
- Only change **`MAIL_TEST_MODE=false`** (and restart `backend/worker.py`) when you are submitting real complaints meant for actual BBMP Solid Waste Management offices.

---

## Common Issues & Quick Fixes

| Problem | Fix |
|---|---|
| `Supabase Auth is not configured` | Start the site with `python3 serve_frontend.py` (don't open `index.html` directly) and check root `.env`. |
| Notifications bell stays empty | Re-run `backend/supabase_schema.sql` (includes the `GRANT` statements in Section 7b) and hard-refresh (`Ctrl+Shift+R`). |
| Admin login says `Invalid username or password` | Make sure you ran the `insert into public.admins ...` SQL command in Step 3. |
| Worker says `Auto e-mail disabled` | Check that `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`, and `MAIL_FROM` are set in `backend/.env` (and `MAIL_TEST_RECIPIENT` if `MAIL_TEST_MODE=true`). |
| `torch.cuda.is_available()` is `False` | Reinstall PyTorch with the CUDA wheel matching your GPU driver (`nvidia-smi`), or run on CPU. |
| Admin photo upload fails | Make sure `SUPABASE_SERVICE_ROLE_KEY` is set in `backend/.env` and restart `serve_frontend.py`. |
