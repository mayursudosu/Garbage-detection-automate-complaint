# CleanStreet — Development Commands Reference

Quick copy-paste commands for running the frontend, managing `.env`, testing SAM 3 (Phase 0), and pushing updates to GitHub.

---

## 1. Frontend & Auth (CleanStreet Web App)

### Start the local frontend server (reads `.env` automatically)
```bash
python3 serve_frontend.py
```
- Opens at: `http://localhost:8000`
- Custom port (optional):
  ```bash
  python3 serve_frontend.py 8080
  ```
- Only this computer can open it by default. To test from a phone on the same Wi-Fi:
  ```bash
  python3 serve_frontend.py 8000 0.0.0.0
  ```

### Regenerate `frontend/env.js` from `.env` (if using `http.server` or Live Server)
```bash
python3 -c "import json; from pathlib import Path; import serve_frontend as sf; env = sf.load_dotenv(Path('.env')); Path('frontend/env.js').write_text(f'window.__SUPABASE_URL__ = {json.dumps(env.get(\"SUPABASE_URL\", \"\"))};\nwindow.__SUPABASE_ANON_KEY__ = {json.dumps(env.get(\"SUPABASE_ANON_KEY\", \"\"))};\n')"
```

### Quick JS syntax check on all frontend files
```bash
node --check frontend/config.js && node --check frontend/auth.js && node --check frontend/location.js && node --check frontend/map.js && node --check frontend/data.js && node --check frontend/app.js
```

---

## 2. Phase 0 — SAM 3 Testing & Evaluation

> Activate your GPU Python/conda environment (the one with `torch` + `sam3`) before running SAM 3 inference commands.

### Check available conda environments
```bash
conda env list
```
```bash
conda activate sam3
```

### Quick RTX 5050 GPU smoke test (uses `images/garbage.jpg` across all 4 prompts)
```bash
python eval_sam3/run_inference.py --smoke-test
```

### Original single-image SAM 3 + location script
```bash
python test_sam3.py
```

### Step 1: Prepare dataset manifest & leakage-free 60/20/20 splits
*(Reads `datasets/raw/<category>/` + `datasets/taco/data/annotations.json`)*
```bash
python3 eval_sam3/prepare_dataset.py --taco-limit 150 --seed 42
```

### Step 2: Run SAM 3 multi-prompt inference on `val` and `test` splits
```bash
python eval_sam3/run_inference.py --run-name baseline_v1 --splits val test
```
*(Optional: limit to first 30 images for a quick mini-pilot)*
```bash
python eval_sam3/run_inference.py --run-name pilot_30 --splits val test --limit 30
```

### Step 3: Compute Precision, Recall, F1, Mask IoU, Latency & Peak VRAM
```bash
python3 eval_sam3/evaluate.py --run-name baseline_v1
```

### Step 4: Generate HTML visual review gallery (`gallery.html`)
```bash
python3 eval_sam3/report.py --run-name baseline_v1
```

### Step 5: View the visual review gallery in your browser
```bash
python3 -m http.server 8001 --directory eval_outputs/baseline_v1
```
- Open `http://localhost:8001/gallery.html` and filter by **False Positives (FP)** / **False Negatives (FN)**.

---

## 3. TACO Dataset (Download / Top-Up Images)

```bash
# Download first 200 TACO images in parallel (default)
python3 eval_sam3/download_taco.py --limit 200

# Download all ~1,500 TACO images
python3 eval_sam3/download_taco.py --limit 0
```

---

## 4. Git & GitHub Workflow

### Check status (verify `.env`, `frontend/env.js`, `datasets/`, `eval_outputs/`, `sam3/` stay ignored)
```bash
git status
```

### Stage, commit, and push a feature
```bash
git add <files>
git commit -m "Describe the feature or fix"
git push origin main
```

### View commit history
```bash
git log --oneline -n 10
```

---

## 5. Backend AI Processing & Worker

### Test the backend pipeline locally on a single image (no Supabase required)
```bash
conda activate sam3
python backend/run_local.py --image images/garbage.jpg --job-id local_test
```

### Run the Supabase polling worker (after configuring `backend/.env`)
```bash
conda activate sam3
python backend/worker.py
```
*(Or process one pending job and exit: `python backend/worker.py --once`)*

---

## 6. Next Development Commands (Upcoming)

- **Priority tuning (mask-only, no depth model):**
  - Adjust area/pile-count thresholds in `backend/ai/priority.py` (`LOW_AREA_MAX`, `HIGH_AREA_MIN`, `BULK_PILE_THRESHOLD`) after collecting local hard-negative photos.
- **Supabase Database & Storage:**
  - Schema + RLS + grants are live (see `backend/supabase_schema.sql`). Re-run the full SQL block if policies are ever reset.
- **Frontend Deployment:**
  - Deploy `frontend/` to Cloudflare Pages over HTTPS so live phone camera + GPS work outdoors.

### Run the backend tests (no GPU / Supabase needed)
```bash
pip install -r backend/requirements-test.txt
python3 -m pytest
```
