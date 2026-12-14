<div align="center">

# 🗑️ CleanStreet

**Free, open roadside-garbage detection that turns up to four photos into a mapped, prioritized civic complaint — powered by Meta SAM 3 on any GPU you have.**

[![Python](https://img.shields.io/badge/Python-3.12-blue?logo=python&logoColor=white)](https://www.python.org/)
[![SAM 3](https://img.shields.io/badge/Segmentation-Meta%20SAM%203-0d1117?logo=meta&logoColor=white)](https://github.com/facebookresearch/sam3)
[![License](https://img.shields.io/badge/License-MIT-green)](#documentation)
[![Supabase](https://img.shields.io/badge/Backend-Supabase%20Free%20Tier-3fcf8e?logo=supabase&logoColor=white)](https://supabase.com)
[![Runs on](https://img.shields.io/badge/Runs%20on-GPU%20%7C%20CPU%20%7C%20Colab-orange)](#quickstart)

**No cloud-GPU bills · No paid APIs · No build step · Privacy-first**

</div>

---

## Why CleanStreet?

Citizens see garbage every day — and filing a complaint usually means typing an address into a portal. CleanStreet flips that:

- 📸 **Up to four photos per complaint** — camera or multi-file upload, GPS locked at capture so location can't drift; each photo is analysed separately and combined by *median* priority (one lucky close-up can't hijack the rating).
- 🧠 **Real segmentation, not image labels** — Meta's SAM 3 finds and outlines *every* pile instance with 10 text prompts.
- ⚡ **Sub-second to ~2s inference** — runs from a laptop GPU all the way to a free Google Colab session.
- 🗺️ **Map-first results** — colored dots sized by priority, with photo, GPS-accuracy ring and cleanup acknowledgment.
- 🔐 **Private by default** — per-user database isolation, private photo bucket, doubtful AI results honestly flagged instead of over-confident.
- 💸 **$0 operating cost** — static frontend + Supabase free tier + your own hardware.

---

## Quickstart

**Three ways to run it — pick yours:**

| 🖥️ Local GPU | 🌐 Google Colab (free) | 🧪 No-DB demo |
|---|---|---|
| Conda env + your CUDA GPU | Open notebook, `pip install`, done | One command, zero setup |
| ~15 min setup | ~5 min | ~1 min |
| [Full guide ↓](#full-setup-guide) | [Colab guide ↓](#running-on-google-colab) | [See below ↓](#testing-the-pipeline-locally-no-supabase) |

**TL;DR for experienced devs:**

```bash
git clone https://github.com/mayursudosu/Garbage-detection-automate-complaint.git
cd Garbage-detection-automate-complaint
conda create -n sam3 python=3.12 -y && conda activate sam3
pip install torch --index-url https://download.pytorch.org/whl/cu128  # or your CUDA version
pip install -r backend/requirements.txt && pip install -e sam3/
# → create free Supabase project, run backend/supabase_schema.sql in SQL Editor
# → fill .env  (cp .env.example .env)
python3 serve_frontend.py                      # terminal 1 → http://localhost:8000
python backend/worker.py                       # terminal 2 → AI worker, polls every 1s
```

Full step-by-step (checkpoint access, Supabase auth, OTP email): **[Full Setup Guide ↓](#full-setup-guide)**

---

## How It Works

```
 📱 CAPTURE          ☁️ SUPABASE              🖥️ AI WORKER (any GPU/CPU)         🗺️ RESULT
┌────────────┐      ┌──────────────┐         ┌────────────────────────┐         ┌──────────────┐
│ Camera +   │─────▶│ Photo in     │────────▶│ SAM 3 · 10 prompts     │────────▶│ Priority dot │
│ GPS locked │      │ private      │  poll   │ → mask merging         │  write  │ on the map   │
│ at click   │      │ bucket +     │  1/s    │ → area + count bands   │  back   │ + photo      │
└────────────┘      │ pending row  │         │ → result.json + masks  │         │ + ack flow   │
                    └──────────────┘         └────────────────────────┘         └──────────────┘
```

**The journey of one complaint:**

1. **Capture** — citizen opens the camera in the browser; GPS is read *while the camera is open* (browser GPS → photo EXIF → manual pin, in that order).
2. **Upload** — photos → private Supabase Storage bucket (`<uid>/<code>/<n>.jpg`); complaint row inserted with `photo_paths` and `processing_status = 'pending'`.
3. **Detect** — the worker polls every second, locks one job, downloads *all* photos, and runs SAM 3 with 10 prompts (`"garbage pile"`, `"plastic bottle"`, …) on each, merging overlapping masks into distinct piles with union-find.
4. **Rank** — per-photo priority from masks only: **area band + pile-count band** (no depth model, no invented m³ numbers). Photos are combined by **median band**, pile counts by max — never summed. Borderline or low-confidence results are flagged **Needs Review**.
5. **Map** — colored dot (red/amber/green, grey = needs review), photo, accuracy circle. Citizens confirm whether cleanup actually happened.
6. **Draft** — for reportable garbage the worker looks up the street address (OpenStreetMap) and ward (optional boundary file), then fills a fixed complaint template — no LLM, so nothing is invented.
7. **Review & file** — the citizen checks the draft next to the photo and AI overlay, edits it, confirms and approves it, then files it themselves (PDF, email, portal or helpline) and records the portal's reference number.

<details>
<summary><b>Deep-dive: full architecture diagram</b></summary>

```
┌─────────────────────────  BROWSER (phone / laptop)  ─────────────────────────┐
│  1. Sign up / log in (email + 6-digit OTP)                                   │
│  2. Open the camera (live view) or pick up to 4 photos                       │
│  3. Location is locked AT CAPTURE:                                           │
│        browser GPS  →  photo EXIF GPS  →  manual map pin (fallback)          │
│  4. Submit → photos to Storage, complaint row with status = 'pending'        │
└──────────────────────────────────┬───────────────────────────────────────────┘
                                   ▼
┌─────────────────────────  AI WORKER (GPU or CPU)  ────────────────────────────┐
│  5. Poll complaints table (default every 1s)                                  │
│  6. Lock one pending job, download every photo                                │
│  7. SAM 3 · 10 text prompts → merged piles, run per photo                     │
│  8. Priority: area band + pile-count band → low/medium/high/needs review      │
│  9. Save mask_*.png + overlay.png + result.json (per photo)                   │
│  10. Upload artifacts, median-priority results back to the DB                 │
└───────────────────────────────────────────────────────────────────────────────┘
                                   ▼
┌─────────────────────────  BACK IN THE BROWSER  ─────────────────────────────┐
│  11. Complaint shows real priority  ·  12. Colored map dot + photo          │
│  13. Citizen acknowledges cleanup  ·  14. Assisted complaint filing         │
└──────────────────────────────────────────────────────────────────────────────┘
```
</details>

---

## 📊 Results

Measured on the TACO-50 benchmark (Phase 0) and real roadside photos:

| Metric | Value |
|---|---|
| **Recall** | **88 %** (target ≥ 75 % ✅) |
| **Precision** | 100 % on TACO (unproven until clean-road negatives added) |
| **F1 score** | **0.94** |
| **Mean mask IoU** | 0.51 |
| **Inference** | ~0.7–2.2 s / image |
| **Peak VRAM** | ~4.2 GB (fits any 6 GB+ GPU; runs on CPU too) |
| **Mask merging** | 158 raw prompt detections → 6 distinct piles |

> 💡 Prompt strategy matters: 10 concrete prompts (`"plastic bottle"`, `"plastic wrapper"`, `"aluminum can"`…) + confidence threshold 0.35 lifted recall from **54 % → 88 %** on the same images.

**Compatibility matrix**

| Environment | Status |
|---|---|
| NVIDIA GPU 6 GB+ (laptop or desktop) | ✅ Primary target — bfloat16 autocast |
| Google Colab (free T4) | ✅ Notebook flow below |
| NVIDIA GPU 8 GB+ | ✅ Headroom for batch experiments |
| CPU-only machine | ✅ Works via `--cpu`, slower (~10–30 s/img) |
| Apple Silicon / ROCm | ⚠️ Untested — SAM 3 upstream may support it |

---

## Project Structure

> Every file, and what it actually does.

```
sam3/
│
├── README.md                          ← You are here
├── git_commit.md                      ← What is/isn't in git, and why (no secrets, no weights)
├── COMMANDS.md                        ← Copy-paste command cheat sheet
├── markdown.md                        ← Day-by-day project change log
├── Roadside_Garbage_Detector_Project_Plan.md   ← Full design doc & timeline
│
├── serve_frontend.py                  ← Local dev server: serves frontend/ + injects .env as /env.js
├── .env / .env.example                ← Supabase URL + keys (real file is gitignored)
│
├── frontend/                          ── WEB APP (no build step) ──
│   ├── index.html                     ← Public landing page, auth screen, citizen portal, modals
│   ├── landing.css                    ← Public homepage layout, interactive demo & animations
│   ├── styles.css                     ← Citizen portal theme (forest / sage / sand / cream + dark mode)
│   ├── theme.js                       ← Synchronous universal Light/Dark theme manager (synced across tabs)
│   ├── config.js                      ← Public Supabase config
│   ├── auth.js                        ← Sign up (name/email/password + 6-digit OTP), login, reset, session
│   ├── app.js                         ← Main citizen controller: views, complaint flow, email assurance banners, PDF export
│   ├── citizen_features.js            ← Progress timeline, notifications, follow-ups, cleanup verification, nearby map
│   ├── data.js                        ← localStorage demo data  +  Supabase CRUD & citizen RPCs
│   ├── location.js                    ← GPS watcher (accuracy + freshness checks), EXIF fallback, nearby search
│   ├── map.js                         ← MapLibre + OpenFreeMap views, fixed-pin picker, offline SVG fallback
│   ├── admin.html / admin.css / admin.js ← Hidden Admin Control Room (/meisadmin): stats, timeline, map, delete
│   └── env.js                         ← Generated at runtime from .env (gitignored)
│
├── backend/                           ── AI WORKER (runs anywhere Python does) ──
│   ├── worker.py                      ← Polling loop: lock job → detect → draft → auto-email → upload
│   ├── run_local.py                   ← Run the whole pipeline on one image, no Supabase needed
│   ├── requirements.txt               ← Python deps (torch, supabase, ...)
│   ├── .env / .env.example            ← Worker credentials, SMTP config & poll interval
│   ├── bbmp_swm_recipients.csv        ← 39 Bengaluru BBMP SWM offices (divisional → zonal → central fallback)
│   ├── supabase_schema.sql            ← Tables, RLS policies, audit log, citizen features, admin RPCs, storage
│   │
│   ├── ai/
│   │   ├── detector.py                ← SAM 3 wrapper: 10 prompts, bfloat16, mask merging, stats
│   │   ├── priority.py                ← Mask-only priority: area band + pile-count band
│   │   └── volume_estimator.py        ← Per-pile 2D size signals (area ratio, edge cutoff)
│   │
│   ├── services/
│   │   ├── job_processor.py           ← Orchestrates: validate → detect → prioritize → result.json
│   │   ├── supabase_client.py         ← Loads .env, builds the service-role client
│   │   ├── storage.py                 ← Download photos / upload masks & overlays
│   │   ├── geocoding.py               ← Address lookup (Nominatim) + ward point-in-polygon lookup
│   │   ├── complaint_draft.py         ← Fixed-template complaint letter from result.json
│   │   ├── mailer.py                  ← Location-based BBMP CSV/JSON recipient router & SMTP sender
│   │   ├── duplicates.py              ← Nearby duplicate complaint detection (40 m radius)
│   │   └── audit.py                   ← Immutable complaint_events audit logging helper
│   │
│   ├── tests/                         ← 135 automated pytest tests (no GPU / Supabase / network required)
│   │
│   ├── utils/
│   │   ├── image_utils.py             ← EXIF-safe loading, mask PNGs, overlay rendering
│   │   └── validation.py              ← Location checks + "is this reportable garbage?" rules
│   │
│   └── outputs/                       ← Per-job results (gitignored): result.json, overlay, masks
│
├── eval_sam3/                         ── PHASE 0 EVALUATION ──
│   ├── config.py                      ← Paths, prompts, split ratios, precision/recall targets
│   ├── download_taco.py               ← Parallel TACO litter-dataset downloader
│   ├── prepare_dataset.py             ← Leakage-free 60/20/20 train/val/test splits
│   ├── run_inference.py               ← Multi-prompt GPU benchmark with latency + VRAM logging
│   ├── evaluate.py                    ← Precision / Recall / F1 / Mask IoU / threshold sweeping
│   └── report.py                      ← Interactive gallery.html to visually review every mask
│
├── test_sam3.py                       ← Original single-image SAM 3 + location test script
├── location_utils.py                  ← Shared GPS validation & EXIF extraction (used by backend)
│
├── sam3/                              ← Upstream facebookresearch/sam3 repo (cloned, gitignored)
├── images/, outputs/, models/         ← Sample photo, mask outputs, model weights (gitignored)
├── datasets/, eval_outputs/           ← TACO data + evaluation results (gitignored)
└── backend/outputs/                   ← Worker job results (gitignored)
```

---

## Full Setup Guide

### Prerequisites

| Requirement | Details |
|---|---|
| **NVIDIA GPU** | 6 GB+ VRAM recommended — *any* generation; CPU fallback exists |
| **Python** | 3.12 via conda (system Python usually lacks torch) |
| **conda** | Miniconda / Anaconda |
| **Supabase account** | Free tier → [supabase.com](https://supabase.com) |
| **Resend account** | Free tier, for OTP emails → [resend.com](https://resend.com) (or any SMTP) |
| **SAM 3 checkpoint** | Request access → [facebook/sam3](https://huggingface.co/facebook/sam3) |
| **Node.js** | Optional, only for `node --check` syntax checks |

### 1. Clone & Enter the Project

```bash
git clone https://github.com/mayursudosu/Garbage-detection-automate-complaint.git
cd Garbage-detection-automate-complaint
```

### 2. Create the Conda Environment

```bash
conda create -n sam3 python=3.12 -y
conda activate sam3

# PyTorch — choose the wheel matching YOUR CUDA version (check: nvcc --version)
pip install torch torchvision --index-url https://download.pytorch.org/whl/cu128
# CPU-only machine?  pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu

# Backend dependencies + SAM 3
pip install -r backend/requirements.txt
git clone https://github.com/facebookresearch/sam3.git
pip install -e sam3/
```

Sanity check — you should see your GPU name (or `cpu`):

```bash
python -c "import torch; print(torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'CPU mode OK')"
```

### 3. Get the SAM 3 Checkpoint

1. Request access at **huggingface.co/facebook/sam3** (gated — approval usually takes a day).
2. Accept the SAM License on the model page (royalty-free, but read the use restrictions).
3. Download:

```bash
pip install -U "huggingface_hub[cli]"
huggingface-cli download facebook/sam3 sam3.pt
```

4. If it landed outside the default cache, point `DEFAULT_CHECKPOINT` in `backend/ai/detector.py` and `eval_sam3/config.py` at your `sam3.pt`.

### 4. Set Up Supabase (Database + Auth + Storage)

**a) Create a project** at [supabase.com/dashboard](https://supabase.com/dashboard) → note **Project URL** and **anon key**.

**b) Create the schema** — **SQL Editor → New Query**, paste all of `backend/supabase_schema.sql`, **Run**. This creates:

- the `complaints` table (with AI queue columns),
- per-user Row-Level Security policies,
- the private `complaint-photo` storage bucket,
- **and the table-level GRANTs** the worker needs (`service_role` bypasses RLS but still requires GRANTs).

**c) Enable email OTP** — **Authentication → Providers → Email** on; in **Email Templates → Confirm signup** include `{{ .Token }}` so users get a 6-digit code. Connect SMTP under **Authentication → SMTP Settings** (Resend: `smtp.resend.com:465`).

**d) Copy keys** — **Project Settings → API**: Project URL, anon key, **service_role key** (secret!).

### 5. Configure Your `.env`

```bash
cp .env.example .env
```

```ini
SUPABASE_URL=https://YOUR-PROJECT.supabase.co
SUPABASE_ANON_KEY=your-anon-public-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-secret-key
```

`backend/.env` controls worker behaviour:

```ini
WORKER_POLL_INTERVAL_SEC=1
WORKER_STALE_JOB_TIMEOUT_SEC=600     # 'processing' jobs older than this are re-queued (worker crashed)
WORKER_MAX_JOB_ATTEMPTS=3            # after this many tries a stuck job is marked 'failed'
DUPLICATE_RADIUS_M=40                # merge reports within this many metres of an open complaint (0 = off)
SUPABASE_STORAGE_BUCKET=complaint-photo
NOMINATIM_USER_AGENT=CleanStreet-worker/1.0   # identify your app to OpenStreetMap
WARD_GEOJSON_PATH=                   # optional ward boundaries file; empty = skip ward lookup
WARD_NAME_PROPERTY=                  # optional; which GeoJSON property holds the ward name
```

> `.env`, `backend/.env`, and `frontend/env.js` are **gitignored** — never commit them. Only `.example` templates are tracked.

### 6. Run the Frontend

```bash
conda activate sam3
python3 serve_frontend.py
# → http://localhost:8000
```

`serve_frontend.py` serves `frontend/` **and** injects your `.env` values as `/env.js` at runtime, so no key ever lives in a tracked file.

Sign up with name + email + password, enter the 6-digit OTP, then **Register Complaint → 1–4 photos (camera or multi-upload) → note → Submit**. You should see `Complaint CMP-xxxx uploaded to Supabase`.

### 7. Run the AI Worker

**Second terminal — leave it running:**

```bash
conda activate sam3
python backend/worker.py
```

```
[worker] Loading SAM 3 detector...
[worker] Ready. Polling every 1s...
[worker] Locked job 073b7a82-...
[worker] Completed job 073b7a82-... (garbage=True, piles=6)
```

The worker: polls for `pending` jobs → locks one → downloads *every* photo (`input_0.jpg`, `input_1.jpg`, …) → runs SAM 3 on each → combines the per-photo bands by **median** → uploads `results/<job>/photo_N/{overlay.png, mask_*.png}` → writes the aggregated results back to the row. Per-photo detail lives in `ai_result.photos`; everything also lands on disk at **`backend/outputs/<job_id>/`** (single-photo jobs keep the flat `overlay.png` layout).

> **Don't use `--once` for real use** — it processes at most one job and exits. It's a debug flag only.

If the worker crashes or is killed mid-job, the next run puts that job back in the queue after `WORKER_STALE_JOB_TIMEOUT_SEC` (it checks on startup and every minute). A job that has already been tried `WORKER_MAX_JOB_ATTEMPTS` times is marked `failed` instead, so a photo that keeps crashing the worker can't loop forever.

### Duplicate reports

When the AI confirms garbage, the worker looks for an **open, confirmed complaint from any citizen within `DUPLICATE_RADIUS_M` (default 40 m)** that was filed earlier. If it finds one, the new report is linked to it (`duplicate_of`, `duplicate_of_code`, `duplicate_distance_m`), gets its address/ward but **no complaint draft** (the original is the one that gets filed), and the citizen sees an "Already reported" badge with the original's code. In the admin portal, duplicates are tagged in the table, the detail panel links both ways, and **changing the original's status also updates every linked report**. Matching logic lives in `backend/services/duplicates.py` and is tested in `backend/tests/test_duplicates.py`.

Refresh the web app → your complaint now shows its AI priority, mask overlay, and colored map dot.

---

## Running on Google Colab (free tier)

No local GPU? Run the whole AI side in a free Colab session:

```python
# Cell 1 — environment
!git clone https://github.com/mayursudosu/Garbage-detection-automate-complaint.git
%cd Garbage-detection-automate-complaint
!pip install -q torch --index-url https://download.pytorch.org/whl/cu128
!pip install -q -r backend/requirements.txt
!pip install -q -e sam3/

# Cell 2 — check the free GPU (T4, ~16 GB — plenty for SAM 3)
import torch; print(torch.cuda.get_device_name(0))

# Cell 3 — upload your checkpoint + an image
from google.colab import files
files.upload()   # upload sam3.pt, then:
# move sam3.pt into the HuggingFace cache, or set DEFAULT_CHECKPOINT to its path

# Cell 4 — run the pipeline on one image (no Supabase needed)
!python backend/run_local.py --image images/garbage.jpg --job-id colab_test

# Cell 5 — view results
from google.colab import files
files.download("backend/outputs/colab_test/overlay.png")
```

**Notes for Colab:**
- Sessions disconnect after ~12 h of inactivity — fine for demos/benchmarks; for 24/7 polling use a local machine or a long-running VPS GPU.
- To run the **worker** against your real Supabase from Colab, create `backend/.env` with your keys (paste or mount from Drive) and run `!python backend/worker.py` instead of cell 4.
- Free T4s comfortably fit SAM 3's ~4.2 GB peak VRAM.

---

## Testing the Pipeline Locally (No Supabase)

Run the full AI pipeline on a single image — zero database setup:

```bash
conda activate sam3
python backend/run_local.py --image images/garbage.jpg --job-id my_test
```

Output (printed + saved to `backend/outputs/my_test/`):

```json
{
  "garbage_detected": true,
  "reportable_garbage": true,
  "pile_count": 6,
  "detections": [
    {
      "pile_index": 1,
      "label": "garbage pile",
      "confidence": 0.8516,
      "area_ratio": 0.3037,
      "priority": "not_rated",
      "needs_review": true,
      "priority_reason": "Pile is cut off by the image edge — ask for a retake..."
    }
  ],
  "overall_priority": "high",
  "metrics": { "detector_ms": 2172.7, "detector_peak_vram_mb": 4264.0 }
}
```

---

## Automated Tests

The backend has a `pytest` suite in `backend/tests/` (**135 tests**, runs in under a second). It needs **no GPU, SAM 3, network or Supabase project**: the detector, the Supabase client and Nominatim are faked in `backend/tests/conftest.py`.

```bash
pip install -r backend/requirements-test.txt   # pytest, numpy, pillow, requests
python3 -m pytest                              # run from the project root
```

| File | Covers |
|---|---|
| `test_priority.py` | area / pile-count bands, boundary + low-confidence review flags, multi-photo median |
| `test_volume_and_validation.py` | mask area ratio, edge cut-off, "is this reportable?" rules |
| `test_location_utils.py` | coordinate checks, browser-GPS accuracy/age limits, EXIF GPS, manual pin → GPS → EXIF → unavailable order |
| `test_complaint_draft.py` | letter text, IST timestamps, missing address/ward flagged instead of guessed, multi-photo wording |
| `test_geocoding.py` | ward polygons (holes, MultiPolygon), boundary ambiguity, Nominatim parsing/caching/errors |
| `test_job_processor.py` | full pipeline with a fake detector: masks/overlay/result.json, multi-photo aggregation, downscaling |
| `test_worker.py` | job locking, stale-job reclaim, foreign photo paths rejected, failure handling, duplicate linking |
| `test_duplicates.py` | distance, radius, choosing the oldest open original |
| `test_mailer.py` | test-mode redirect, BBMP CSV location routing (divisional → zonal → central), `send_enabled`, attachments, SMTP calls, retries |
| `test_audit.py` | immutable `complaint_events` audit logging, admin timeline RPCs, delete complaint & storage cleanup |
| `test_citizen_features.py` | citizen schema RPCs/triggers, landing page sections, citizen modals, and universal dark mode wiring |
| `test_progress_tracking.py` | `complaint_progress_updates` schema/RLS/immutability, 8 standard stages, custom updates, and `/admin-api/upload-progress-photo` auth & image validation |

---

## Running the SAM 3 Evaluation (Phase 0)

Prove detection quality before trusting it (full guide in [`COMMANDS.md`](COMMANDS.md)):

```bash
conda activate sam3

python eval_sam3/run_inference.py --smoke-test              # 1-image GPU smoke test
python eval_sam3/download_taco.py --limit 200               # TACO litter dataset
python3 eval_sam3/prepare_dataset.py --taco-limit 150 --seed 42   # 60/20/20 splits
python eval_sam3/run_inference.py --run-name baseline_v1 --precise-prompts --splits val test
python3 eval_sam3/evaluate.py --run-name baseline_v1        # Precision/Recall/F1/IoU
python3 eval_sam3/report.py --run-name baseline_v1          # Visual gallery
python3 -m http.server 8001 --directory eval_outputs/baseline_v1
# → http://localhost:8001/gallery.html
```

**Targets:** precision ≥ 90 %, recall ≥ 75 %. Latest run: **88 % recall, F1 0.94** — precision stays unproven until clean-road negative photos are added.

---

## How the AI Decides Priority

There is **no depth model** (Depth Anything V2 was deliberately dropped). Priority comes only from the SAM 3 masks:

```
                    ┌───────────────────────────┐
   single pile      │  AREA BAND                │   ┌──────────────┐
   area_ratio  ───► │  < 1 %  → low             │   │              │
                    │  1–5 %  → medium           ├──►│  take the    │──► low / medium / high
                    │  > 5 %  → high            │   │  HIGHER band │    + needs_review flag
   scene pile       └───────────────────────────┘   │  of the two   │
   count        ───► │  COUNT BAND                │   │              │
                    │  3+ piles  → ≥ medium      │   └──────────────┘
                    │  6+ piles  → ≥ high        │
                    └───────────────────────────┘
```

- **Boundary cases** (right at a threshold) and **low confidence** (< 0.50) are flagged `needs_review`.
- **Cut off at image edge** → always `not_rated` — ask the user for a retake.
- **Reportability gate** (`backend/utils/validation.py`): max confidence ≥ 0.40 **and** union area ≥ 0.25 % of frame (or ≥ 2 piles) — no complaints about tiny false detections.
- **Overlay colors**: confident piles solid red; doubtful piles a plain neutral tint with no priority styling — matched in the frontend by a grey **Needs Review** dot.

Thresholds live in `backend/ai/priority.py` (`LOW_AREA_MAX`, `HIGH_AREA_MIN`, `BULK_PILE_THRESHOLD`) — tune them once you have hard-negative photos.

---

## Complaint Drafting & Automated BBMP Emailing

After detection, a reportable complaint gets a structured letter (`complaint_draft` column, `draft_status = 'draft'`):

```
result.json ──► address (Nominatim) ──► fixed template ──► BBMP CSV router (divisional → zonal → central) ──► auto-email (+ photos & AI overlay)
```

- **Template, not an LLM.** Every line comes from a known field; unknown fields are left out, never guessed.
- **Review flags.** If AI confidence is low or address lookup failed, the complaint pauses at `draft` so the citizen can confirm details and click **Approve & Send Email**.
- **Personal records:** Citizens can still **Print / Save as PDF** or **Download Photos** from the report modal for their own records.
- **Privacy:** reverse geocoding sends each complaint's coordinates to OpenStreetMap's public Nominatim server (max 1 request/second).

### Automatic e-mail to Bengaluru BBMP SWM authorities

The worker e-mails each complaint directly to the location-matched BBMP Solid Waste Management office over SMTP (e.g. Gmail with an App Password), with the site photos and AI detection overlay attached.

- **When:** a report with **no review flags** is queued and e-mailed **automatically** (`email_status = 'queued'`). A **flagged** report is queued once the citizen clicks **Approve & Send Email** (enforced by a database trigger). **Duplicates are never e-mailed.**
- **Who:** `backend/bbmp_swm_recipients.csv` (39 BBMP institutional contacts, loaded by default unless overridden by `WARD_EMAILS_PATH`) routes in 3 tiers while skipping any row with `send_enabled=false`:
  1. **Divisional AEE / EO (SWM)** matched from ward, area/suburb, or Nominatim address (26 Bengaluru divisions, e.g. Indiranagar → `aeeswmcvr@gmail.com`, Jayanagar → `aeeswm.jayanagar@gmail.com`, Whitefield → `swm.mahadevapura@gmail.com`).
  2. **Zonal SE (SWM)** fallback (6 legacy zones).
  3. **Central SWM HQ** fallback (`spcomswm@bbmp.gov.in`, or `DEFAULT_AUTHORITY_EMAIL`).
- **Test mode is ON by default** (`MAIL_TEST_MODE=true`): every e-mail goes to `MAIL_TEST_RECIPIENT`, the subject starts with `[TEST]`, the body shows which BBMP office it would have gone to, and the complaint is **not** marked filed. Set `MAIL_TEST_MODE=false` only when ready to e-mail real government offices.
- **Live mode:** a sent e-mail marks the report `filed` (channel `auto-email`, recipient and Message-ID recorded).
- **Email Delivery Assurance:** every citizen complaint card displays a clear status banner (**✓ Email sent to BBMP** with recipient & timestamp, **⏳ Email queued**, **✎ Quick check needed**, or error/retry details), and the Admin Control Room shows the full delivery record.
- **Reliability:** failed sends retry with a growing delay (`MAIL_RETRY_DELAY_SEC` × attempt) up to `MAIL_MAX_ATTEMPTS`; attachments are capped at `MAIL_MAX_ATTACHMENT_MB`.

---

## Citizen Portal, Public Landing Page & Dark Mode

- **Public Landing Page (`/`):** Logged-out visitors see a full product homepage with an interactive 5-stage walkthrough; logged-in citizens go straight to their dashboard, and logout returns to the homepage.
- **Universal Dark Mode (`frontend/theme.js`):** One-click Light/Dark toggle on every page (landing page, auth, citizen dashboard, admin login, and Admin Control Room), persisted in `localStorage` and synced live across tabs with zero white flash on reload.
- **5 Citizen Features (`frontend/citizen_features.js`):**
  1. **Progress Timeline & Admin Updates:** Chronological citizen-safe timeline merging lifecycle events with admin standard 8-stage updates, custom progress messages, clickable evidence photos, and a highlighted **Latest Update** card (never exposes internal admin notes).
  2. **In-App Notifications:** Bell icon with unread badge (auto-refreshes on tab focus & every 30s) for email delivery, admin progress updates, acknowledgements, and status changes.
  3. **Follow-up Evidence:** Append additional photos and notes without overwriting original evidence.
  4. **Cleanup Verification:** Confirm cleanup (with optional after-cleanup photos) or report that garbage remains to reopen while preserving history.
  5. **Nearby Complaints Map:** Privacy-safe map of nearby reports with community **Support (+1)** (never exposes private citizen details).

---

## Admin Control Room (for officials)

A separate, hidden console where a govt official can see **every citizen and every complaint** with full detail (photos, AI overlays, priority, ward/address, drafted letter, auto-email delivery status, citizen verification, and the immutable **Activity Timeline**) and manage cases.

- **URL:** `http://127.0.0.1:5173/meisadmin` (or `http://localhost:8000/meisadmin`) — served by `serve_frontend.py` and not linked anywhere in the citizen app.
- **Login:** a dedicated username/password checked **server-side** in Postgres (`crypt`/bcrypt via the `admins` table + `admin_authenticate` RPC). A successful login returns a random 8-hour session token (only its SHA-256 hash is stored in `admin_sessions`); every other admin RPC takes that token. **5 wrong passwords lock the account for 15 minutes.** New admin passwords must be at least 10 characters.
- **Photos & Deletion:** `serve_frontend.py` exposes `POST /admin-api/sign-photos` (signed URLs), `POST /admin-api/upload-progress-photo` (validated JPEG/PNG/WebP evidence uploads up to 8 MB into `progress/<complaint_id>/...`), and `POST /admin-api/delete-photos` (storage cleanup when an admin deletes fake/spam complaints via `admin_delete_complaint`). The service key never reaches the browser.
- **Progress Tracking & Custom Updates:** Inside any complaint detail modal, admins can publish either **Standard Status Updates** (8 stages: Submitted, Under Review, Acknowledged, Forwarded to Department, Action Initiated, Cleanup in Progress, Resolved, Reopened) or **Custom Progress Updates** (custom title + message + optional evidence photos, without altering main complaint status), backed by immutable `complaint_progress_updates` with double-click idempotency and automatic citizen notifications.
- **Views:** Overview (clickable stat cards + latest complaints), All Complaints (search + status/priority/draft filters, full detail modal with immutable `complaint_events` timeline, acknowledge/status/delete actions), **Complaint Map** (MapLibre + OpenFreeMap with geographic clusters and filters), Citizens, and Administrators.
- **Set-up:** run `backend/supabase_schema.sql` (creates `admins` and the RPCs), then seed your first admin once in the SQL Editor:

```sql
insert into public.admins (username, password_hash)
values ('YOUR_USERNAME', extensions.crypt('YOUR_PASSWORD', extensions.gen_salt('bf')))
on conflict (username) do update set password_hash = excluded.password_hash;
```

---

## Security Notes

- **Public key only in the browser.** `SUPABASE_ANON_KEY` goes to the frontend; the `service_role` key exists only in local `.env` files for the worker.
- **RLS is on.** Users read/update **only their own** complaints; the worker uses the service-role key.
- **Private photo bucket.** Photos are never listable — the app fetches short-lived signed URLs.
- **Admin portal is a separate door.** Hidden route, dedicated `admins` table (bcrypt hashes), login lockout after 5 failed attempts, short-lived session tokens instead of resending the password, all reads via security-definer RPCs that verify the token; no admin data is reachable from the citizen session.
- **Secrets are gitignored.** `.env`, `backend/.env`, `frontend/env.js` never enter git (see [`git_commit.md`](git_commit.md) for the full exclusion list and leak-check commands).
- **Browser data is untrusted.** Location limits are re-checked server-side because GPS fields can be spoofed.
- **Never commit keys.** If one ever lands in history, rotate it in the Supabase dashboard immediately.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `Could not find the table 'public.complaints' (PGRST205)` | Schema SQL never ran | Run `backend/supabase_schema.sql` in the Supabase SQL Editor |
| `permission denied for table complaints (42501)` on **upload** | RLS policies missing | Re-run the schema SQL — it's idempotent and re-creates all policies |
| `permission denied ... GRANT SELECT ... TO service_role` in **worker** | Table GRANTs missing (service_role bypasses RLS but still needs GRANTs) | Run the full schema SQL (includes the GRANT section) |
| Worker runs but **nothing processes** | `--once` flag used (exits after one check) | Run `python backend/worker.py` and leave it running |
| Worker sees no jobs | Frontend insert failed | Check browser console (F12) + `SELECT * FROM complaints ORDER BY created_at DESC` |
| Job stuck `failed` | Read `processing_error` column | Fix the cause, then `UPDATE complaints SET processing_status='pending', processing_attempts=0 WHERE id='...'` |
| Job stays `processing` | Worker crashed mid-job | Restart the worker — it re-queues the job after `WORKER_STALE_JOB_TIMEOUT_SEC` (default 10 min) |
| `column "processing_attempts" / "complaint_draft" does not exist` | Old database schema | Re-run `backend/supabase_schema.sql` (the `alter table ... if not exists` lines add the new columns) |
| No **Review Draft** button | Garbage not reportable, or worker ran before the draft columns existed | Check `reportable_garbage`; re-queue the job after updating the schema |
| Draft has no address | Nominatim unreachable or rate-limited | Type the address in the review panel; it's saved to the complaint |
| Print / Save as PDF does nothing | Pop-ups blocked | Allow pop-ups for the site |
| `torch.cuda.is_available()` is `False` | Wrong torch build | Reinstall with the matching CUDA (or CPU) wheel |
| OTP email never arrives | SMTP not configured | Set Resend SMTP in Supabase Auth; check spam |
| Camera/GPS unavailable | Page not HTTPS (remote devices) | Localhost is fine; deploy over HTTPS (e.g. Cloudflare Pages) |
| Colab session dies mid-run | Free-tier timeout | Re-run cells, or use a local/always-on machine for 24/7 polling |

---

## Project Roadmap

| Phase | Status | Scope |
|---|---|---|
| 0. Prove detection | ✅ Done | SAM 3 eval pipeline, TACO benchmark, 88 % recall |
| 1. Capture & location | ✅ Done | Live camera, GPS at capture, EXIF/manual fallback |
| 2. Detection, priority & map | ✅ Done | Worker, mask-only priority, red dots, review flags |
| 3. Complaints & Portal | ✅ Done | Location-based BBMP SWM auto-emailing (39 offices), email delivery assurance, duplicate merging (40 m), citizen tracking/notifications/follow-ups/verification/nearby map, public landing page, dark mode, Admin Control Room + map + audit timeline |
| 4. Video | ⬜ Planned | Frame capture ~1/s, location per frame, event grouping |
| 5. Pilot | ⬜ Planned | One city/ward, blurring, privacy notice, free-limit monitoring |

Open decisions: pilot city, team size/deadline, processing-hours window, filing fully automatic vs assisted.

---

## Documentation

| File | What's inside |
|---|---|
| [`SETUP.md`](SETUP.md) | Step-by-step fresh local setup guide (clone → Conda/SAM 3 → Supabase → `.env` → run) |
| [`COMMANDS.md`](COMMANDS.md) | Every command — frontend, eval, TACO, git, worker |
| [`markdown.md`](markdown.md) | Chronological change log with plain-English summaries |
| [`git_commit.md`](git_commit.md) | What's in git, what's excluded (weights/secrets) and why |
| [`Roadside_Garbage_Detector_Project_Plan.md`](Roadside_Garbage_Detector_Project_Plan.md) | Full design doc: location rules, accuracy gates, risks, timeline |
| [`backend/supabase_schema.sql`](backend/supabase_schema.sql) | The one SQL script your Supabase project needs |

---

<div align="center">

**CleanStreet** — free tools, any GPU, citizen-powered cleaner streets.

*Built with [Meta SAM 3](https://github.com/facebookresearch/sam3) · [MapLibre](https://maplibre.org) · [OpenFreeMap](https://openfreemap.org) · [Supabase](https://supabase.com)*

</div>
