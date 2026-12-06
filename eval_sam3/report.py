"""Generate a local HTML visual inspection gallery for Phase 0 SAM 3 evaluation.

Shows Original | Binary Mask | Overlay | Scores | TP/FP/FN/TN tag for every image,
with filter buttons so you can immediately inspect False Positives & False Negatives.

Usage:
    python3 eval_sam3/report.py --run-name baseline_v1
"""

from __future__ import annotations

import argparse
import html
import json
from pathlib import Path

from config import EVAL_OUTPUTS_DIR
from evaluate import predict_from_record


def build_gallery(run_dir: Path) -> Path:
    preds_path = run_dir / "predictions.jsonl"
    metrics_path = run_dir / "metrics.json"
    if not preds_path.is_file():
        raise FileNotFoundError(f"Missing {preds_path}")

    records = [json.loads(line) for line in preds_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    metrics = json.loads(metrics_path.read_text(encoding="utf-8")) if metrics_path.is_file() else {}
    thr = metrics.get("chosen_thresholds", {"score_threshold": 0.5, "min_area_ratio": 0.0025})

    cards_html: list[str] = []
    for r in records:
        gt = int(r["has_garbage"])
        pred = predict_from_record(r, thr["score_threshold"], thr["min_area_ratio"])
        outcome = "TP" if (gt == 1 and pred == 1) else "FP" if (gt == 0 and pred == 1) else "FN" if (gt == 1 and pred == 0) else "TN"

        prompt_rows = "".join(
            f"<span><b>{html.escape(p)}</b>: {info['max_score']:.2f} ({info['area_ratio']*100:.1f}%)</span>"
            for p, info in r.get("per_prompt", {}).items()
        )
        vis = r.get("visuals", {})
        cards_html.append(
            f"""
            <article class="card" data-outcome="{outcome}">
              <div class="card-head">
                <strong>{html.escape(r['image_id'])}</strong>
                <span class="tag tag-{outcome}">{outcome}</span>
                <span class="meta">{html.escape(r['category'])} · {html.escape(r['split'])} · {r['inference_ms']} ms · {r['peak_vram_mb']} MB</span>
              </div>
              <div class="img-row">
                <figure><img src="{html.escape(vis.get('original', ''))}" loading="lazy" /><figcaption>Original</figcaption></figure>
                <figure><img src="{html.escape(vis.get('mask', ''))}" loading="lazy" /><figcaption>Mask ({r['union_area_ratio']*100:.2f}%)</figcaption></figure>
                <figure><img src="{html.escape(vis.get('overlay', ''))}" loading="lazy" /><figcaption>Overlay</figcaption></figure>
              </div>
              <div class="scores">{prompt_rows}</div>
            </article>
            """
        )

    t = metrics.get("combined_test", {})
    summary_text = (
        f"Precision: {t.get('precision', 0)*100:.1f}% | Recall: {t.get('recall', 0)*100:.1f}% | "
        f"F1: {t.get('f1', 0)*100:.1f}% | Mean IoU: {metrics.get('mean_mask_iou', 'N/A')} | "
        f"Avg Time: {metrics.get('avg_inference_ms', 0)} ms | Peak VRAM: {metrics.get('peak_vram_mb', 0)} MB"
    )

    page = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>SAM 3 Phase 0 Visual Review — {html.escape(run_dir.name)}</title>
<style>
  body {{ font-family: system-ui, sans-serif; margin: 0; background: #F7F6F0; color: #182914; }}
  header {{ background: #15370D; color: #FFF2B4; padding: 18px 24px; }}
  header h1 {{ margin: 0 0 6px; font-size: 1.25rem; }}
  header p {{ margin: 0; font-size: 0.88rem; color: #E5CD82; }}
  .bar {{ display: flex; gap: 8px; padding: 14px 24px; background: #fff; border-bottom: 1px solid #DCE2D8; flex-wrap: wrap; }}
  .bar button {{ border: 1px solid #728E6D; background: #fff; color: #15370D; padding: 6px 12px; border-radius: 999px; cursor: pointer; font-weight: 600; }}
  .bar button.active {{ background: #15370D; color: #FFF2B4; }}
  main {{ padding: 20px 24px; display: flex; flex-direction: column; gap: 16px; max-width: 1200px; margin: 0 auto; }}
  .card {{ background: #fff; border: 1px solid #DCE2D8; border-radius: 12px; padding: 14px; }}
  .card-head {{ display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }}
  .meta {{ color: #566852; font-size: 0.82rem; }}
  .tag {{ font-size: 0.75rem; font-weight: 700; padding: 2px 8px; border-radius: 999px; }}
  .tag-TP {{ background: #E6F4EA; color: #1E6B34; }}
  .tag-TN {{ background: #EBF0E8; color: #15370D; }}
  .tag-FP {{ background: #FDECEB; color: #B83227; }}
  .tag-FN {{ background: #FFF3DC; color: #9E5A10; }}
  .img-row {{ display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }}
  figure {{ margin: 0; }}
  figure img {{ width: 100%; height: 220px; object-fit: cover; border-radius: 8px; border: 1px solid #DCE2D8; background: #111; }}
  figcaption {{ font-size: 0.76rem; color: #566852; margin-top: 4px; text-align: center; }}
  .scores {{ display: flex; gap: 10px; flex-wrap: wrap; margin-top: 10px; font-size: 0.8rem; background: #FFFDF4; padding: 8px 10px; border-radius: 8px; border: 1px solid #E5CD82; }}
</style>
</head>
<body>
  <header>
    <h1>SAM 3 Visual Review — {html.escape(run_dir.name)}</h1>
    <p>{html.escape(summary_text)}</p>
  </header>
  <div class="bar">
    <button class="active" onclick="filterCards('ALL', this)">All ({len(records)})</button>
    <button onclick="filterCards('FP', this)">False Positives (FP)</button>
    <button onclick="filterCards('FN', this)">False Negatives (FN)</button>
    <button onclick="filterCards('TP', this)">True Positives (TP)</button>
    <button onclick="filterCards('TN', this)">True Negatives (TN)</button>
  </div>
  <main>
    {''.join(cards_html)}
  </main>
  <script>
    function filterCards(type, btn) {{
      document.querySelectorAll('.bar button').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      document.querySelectorAll('.card').forEach(c => {{
        c.style.display = (type === 'ALL' || c.dataset.outcome === type) ? '' : 'none';
      }});
    }}
  </script>
</body>
</html>
"""

    out_path = run_dir / "gallery.html"
    out_path.write_text(page, encoding="utf-8")
    return out_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Build HTML visual review gallery.")
    parser.add_argument("--run-name", type=str, default="baseline_v1")
    args = parser.parse_args()
    out_path = build_gallery(EVAL_OUTPUTS_DIR / args.run_name)
    print(f"Visual review gallery saved to: {out_path}")


if __name__ == "__main__":
    main()
