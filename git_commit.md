# Git Commit Guide (`git_commit.md`)

What was committed, how the history is structured, and — importantly — what was **deliberately left out** of GitHub and why.

---

## Commit History (after this push)

| # | Commit | What it contains |
|---|--------|------------------|
| 1 | `Add Phase 0 SAM 3 evaluation pipeline with TACO dataset support` | `eval_sam3/` (6 files) + `.gitignore` rules for `datasets/`, `eval_outputs/` |
| 2 | `Add modular AI backend with SAM 3 detection and Supabase worker` | `backend/` (16 files: detector, priority, volume, worker, services, utils, schema) + `.gitignore` rules for `backend/outputs/`, `backend/.env` |
| 3 | `Add Supabase-backed complaint upload, sync, and acknowledgment to frontend` | `frontend/data.js` + `frontend/app.js` (Supabase integration parts only) |
| 4 | `Add neutral Needs Review styling for low-confidence detections` | `frontend/map.js`, `styles.css`, `index.html` + the 2 badge-styling lines of `app.js` |
| 5 | `Update project docs: depth model removal, commands, change log` | `markdown.md`, `COMMANDS.md`, `Roadside_Garbage_Detector_Project_Plan.md` |
| 6 | `Add git commit guide` | this file (`git_commit.md`) |

The frontend was split so that each commit is a single coherent feature: commit 3 carries only the Supabase data-sync logic, commit 4 carries only the visual styling change. The `app.js` diff was temporarily split across the two commits to keep the history readable.

---

## What was committed

### Code
- **`eval_sam3/`** — Phase 0 evaluation pipeline: dataset prep with leakage-free 60/20/20 splits, multi-prompt SAM 3 inference with latency/VRAM logging, Precision/Recall/F1/Mask-IoU metrics, threshold sweeping, HTML visual review gallery, TACO downloader.
- **`backend/`** — production AI worker:
  - `ai/detector.py` — SAM 3 multi-prompt detection (10 validated prompts, confidence 0.35), union-find mask merging into distinct piles, bfloat16 autocast, VRAM/latency stats.
  - `ai/priority.py` — **mask-only** priority (area band + pile count band; Depth Anything removed).
  - `ai/volume_estimator.py` — 2D mask size signals (area ratio, edge cutoff).
  - `services/job_processor.py` — validation → detection → priority → `result.json`.
  - `services/worker.py` — Supabase polling worker (lock job → process → upload results).
  - `services/supabase_client.py`, `services/storage.py` — DB/Storage clients.
  - `utils/` — EXIF-safe image loading, overlay rendering (solid red when confident, neutral tint when doubtful), location validation, reportability rules.
  - `run_local.py` — local CLI test without Supabase.
  - `supabase_schema.sql` — complaints table + RLS + storage bucket (secrets-free, policies only).
  - `.env.example`, `requirements.txt` — templates/deps (no real keys).
- **`frontend/`** — Supabase upload/sync for complaints, Needs-Review neutral styling.
- **Docs** — `markdown.md` change log, `COMMANDS.md` cheat sheet, updated project plan (depth removal).

### Configuration
- **`.gitignore`** — extended to exclude datasets, eval outputs, backend outputs, backend secrets.

---

## What was NOT committed, and why

| Excluded | Why |
|----------|-----|
| **`sam3/`** (upstream Meta repo) | Cloned third-party repository, not our code. Managed separately at pinned commit `0570b3a`. |
| **SAM 3 model weights** (`.ckpt`/`.pt` in `~/.cache/huggingface/` and anywhere under `models/`) | Large multi-GB binaries. Weights are **gated on Hugging Face** (access must be requested) and the SAM License has use restrictions — redistributing them on GitHub would violate both size practicality and the license. Each developer downloads them via `huggingface-cli` after getting access. |
| **`.env` / `backend/.env` / `frontend/env.js`** | Contain your real **Supabase URL, anon key, and service-role key**. Committing these would leak full database write access to anyone with repo access. `.env.example` / `backend/.env.example` are committed instead as fill-in templates. |
| **`datasets/`** (TACO images, raw photos) | Hundreds of MB of image data; TACO is re-downloadable via `eval_sam3/download_taco.py`. Local phone photos are not ours to publish. |
| **`eval_outputs/`** | Generated artifacts (metrics, galleries, overlays) — regenerable with one command. |
| **`backend/outputs/`** | Per-job run artifacts (masks, overlays, `result.json`) — regenerable, also contains location data from real complaints. |
| **`outputs/`, `images/`** | User-provided input images and their mask outputs (privacy + size). `.gitkeep` files are committed to keep the folders. |
| **`__pycache__/`, `*.pyc`** | Python bytecode caches — never belong in git. |
| **`opencode.json`** | Local AI-tool configuration for this coding session, not part of the CleanStreet app. (It contains no secrets — the API key is an `{env:...}` reference — but it is tool config, not project code.) |

### Rule of thumb used
> If it is **secret** → ignored. If it is **multi-MB binary or downloadable** → ignored. If it is **regenerable output** → ignored. If it is **our source/docs** → committed.

---

## Verification performed before push

- `git status` reviewed file-by-file; only intended files staged.
- Grepped the staged diff for JWT-looking strings (`eyJ...`), Hugging Face tokens (`hf_...`), and `sk-` keys → **0 matches**.
- Confirmed `.env`, `backend/.env`, `frontend/env.js` are all untracked/ignored (`git check-ignore`).
- Confirmed `backend/outputs/`, `datasets/`, `eval_outputs/`, `sam3/` are all ignored.
- `node --check` passed on all touched frontend files; `py_compile` passed on all touched Python files.

---

## If you ever need to re-check for leaks

```bash
# Anything secret accidentally tracked?
git ls-files | grep -iE "\.env$|env\.js|key|secret"

# Scan history for key-like strings
git log -p | grep -cE "eyJ[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{20,}|SUPABASE_SERVICE_ROLE_KEY=ey"
```

If a key ever *does* land in history, rotating it in the Supabase dashboard is mandatory — deleting the file is not enough, since git history keeps it forever.
