"""Evaluate SAM 3 predictions: Precision, Recall, F1, Mask IoU, latency, and VRAM.

- Evaluates each prompt individually AND all prompts combined.
- Sweeps (score_threshold, min_area_ratio) on the `val` split to pick best thresholds.
- Applies chosen thresholds to `test` split for final unbiased metrics against
  project targets (Precision >= 90%, Recall >= 75%).
- Computes binary Mask IoU wherever COCO polygon annotations (e.g. TACO / CVAT) exist.

Usage:
    python3 eval_sam3/evaluate.py --run-name baseline_v1
"""

from __future__ import annotations

import argparse
import json
from collections import defaultdict
from pathlib import Path
from typing import Any

from config import EVAL_OUTPUTS_DIR, ROOT, TARGET_PRECISION, TARGET_RECALL


def compute_binary_metrics(y_true: list[int], y_pred: list[int]) -> dict[str, Any]:
    tp = sum(1 for t, p in zip(y_true, y_pred) if t == 1 and p == 1)
    fp = sum(1 for t, p in zip(y_true, y_pred) if t == 0 and p == 1)
    fn = sum(1 for t, p in zip(y_true, y_pred) if t == 1 and p == 0)
    tn = sum(1 for t, p in zip(y_true, y_pred) if t == 0 and p == 0)

    precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
    recall = tp / (tp + fn) if (tp + fn) > 0 else 0.0
    f1 = (2 * precision * recall / (precision + recall)) if (precision + recall) > 0 else 0.0

    return {
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "tn": tn,
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1": round(f1, 4),
    }


def predict_from_record(
    rec: dict[str, Any],
    score_thr: float,
    min_area: float,
    prompt: str | None = None,
) -> int:
    if prompt is not None:
        info = rec.get("per_prompt", {}).get(prompt, {})
        max_s = info.get("max_score", 0.0)
        area = info.get("area_ratio", 0.0)
        return 1 if (max_s >= score_thr and area >= min_area) else 0

    max_s = rec.get("max_score_any", 0.0)
    area = rec.get("union_area_ratio", 0.0)
    return 1 if (max_s >= score_thr and area >= min_area) else 0


def sweep_thresholds(
    records: list[dict[str, Any]],
    prompt: str | None = None,
) -> tuple[dict[str, float], dict[str, Any]]:
    score_grid = [0.20, 0.30, 0.40, 0.50, 0.60, 0.70, 0.80]
    area_grid = [0.0, 0.001, 0.0025, 0.005, 0.01, 0.02]

    y_true = [int(r["has_garbage"]) for r in records]
    best_cfg = {"score_threshold": 0.50, "min_area_ratio": 0.0025}
    best_metrics = compute_binary_metrics(y_true, [0] * len(y_true))
    best_key = (-1.0, -1.0, -1.0)

    for s_thr in score_grid:
        for a_thr in area_grid:
            y_pred = [predict_from_record(r, s_thr, a_thr, prompt=prompt) for r in records]
            m = compute_binary_metrics(y_true, y_pred)
            # Prefer meeting precision target first, then highest F1, then recall
            meets_prec = 1.0 if m["precision"] >= TARGET_PRECISION else 0.0
            key = (meets_prec, m["f1"], m["recall"])
            if key > best_key:
                best_key = key
                best_cfg = {"score_threshold": s_thr, "min_area_ratio": a_thr}
                best_metrics = m

    return best_cfg, best_metrics


def compute_coco_mask_iou(records: list[dict[str, Any]], run_dir: Path) -> float | None:
    """Compute mean binary Mask IoU for records that have COCO polygon annotations."""
    annotated = [r for r in records if r.get("coco_annotation_file") and r.get("coco_image_id")]
    if not annotated:
        return None

    try:
        import numpy as np
        from PIL import Image, ImageDraw
    except ImportError:
        return None

    coco_cache: dict[str, dict[int, list[list[float]]]] = {}
    ious: list[float] = []

    for rec in annotated:
        ann_rel = rec["coco_annotation_file"]
        if ann_rel not in coco_cache:
            ann_path = ROOT / ann_rel
            if not ann_path.is_file():
                coco_cache[ann_rel] = {}
            else:
                coco = json.loads(ann_path.read_text(encoding="utf-8"))
                by_img: dict[int, list[list[float]]] = defaultdict(list)
                for ann in coco.get("annotations", []):
                    seg = ann.get("segmentation")
                    if isinstance(seg, list):
                        for poly in seg:
                            if isinstance(poly, list) and len(poly) >= 6:
                                by_img[int(ann["image_id"])].append(poly)
                coco_cache[ann_rel] = by_img

        polys = coco_cache[ann_rel].get(int(rec["coco_image_id"]), [])
        mask_rel = rec.get("visuals", {}).get("mask")
        if not polys or not mask_rel:
            continue
        pred_mask_path = run_dir / mask_rel
        if not pred_mask_path.is_file():
            continue

        pred_mask = np.array(Image.open(pred_mask_path).convert("L")) > 0
        h, w = pred_mask.shape
        gt_img = Image.new("L", (w, h), 0)
        draw = ImageDraw.Draw(gt_img)
        for poly in polys:
            pts = [(poly[i], poly[i + 1]) for i in range(0, len(poly) - 1, 2)]
            draw.polygon(pts, outline=1, fill=1)
        gt_mask = np.array(gt_img) > 0

        union = int((pred_mask | gt_mask).sum())
        inter = int((pred_mask & gt_mask).sum())
        if union > 0:
            ious.append(inter / union)

    return round(sum(ious) / len(ious), 4) if ious else None


def evaluate_run(run_dir: Path) -> dict[str, Any]:
    preds_path = run_dir / "predictions.jsonl"
    if not preds_path.is_file():
        raise FileNotFoundError(f"Predictions file not found: {preds_path}")

    records = [json.loads(line) for line in preds_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    if not records:
        raise ValueError("predictions.jsonl is empty.")

    prompts = sorted({p for r in records for p in r.get("per_prompt", {}).keys()})

    val_records = [r for r in records if r.get("split") == "val"]
    test_records = [r for r in records if r.get("split") == "test"]
    tune_pool = val_records if val_records else records
    eval_pool = test_records if test_records else records

    best_cfg, val_combined = sweep_thresholds(tune_pool, prompt=None)

    y_true_eval = [int(r["has_garbage"]) for r in eval_pool]
    y_pred_eval = [
        predict_from_record(r, best_cfg["score_threshold"], best_cfg["min_area_ratio"], prompt=None)
        for r in eval_pool
    ]
    test_combined = compute_binary_metrics(y_true_eval, y_pred_eval)

    per_prompt_results: dict[str, Any] = {}
    for p in prompts:
        p_cfg, p_val = sweep_thresholds(tune_pool, prompt=p)
        p_pred = [
            predict_from_record(r, p_cfg["score_threshold"], p_cfg["min_area_ratio"], prompt=p)
            for r in eval_pool
        ]
        per_prompt_results[p] = {
            "chosen_thresholds": p_cfg,
            "val": p_val,
            "test": compute_binary_metrics(y_true_eval, p_pred),
        }

    mean_iou = compute_coco_mask_iou(eval_pool, run_dir)
    avg_latency_ms = round(sum(r.get("inference_ms", 0.0) for r in records) / len(records), 1)
    peak_vram_mb = round(max((r.get("peak_vram_mb", 0.0) for r in records), default=0.0), 1)

    metrics = {
        "total_images": len(records),
        "val_images": len(val_records),
        "test_images": len(test_records),
        "chosen_thresholds": best_cfg,
        "combined_val": val_combined,
        "combined_test": test_combined,
        "mean_mask_iou": mean_iou,
        "avg_inference_ms": avg_latency_ms,
        "peak_vram_mb": peak_vram_mb,
        "gate_targets": {
            "precision": TARGET_PRECISION,
            "recall": TARGET_RECALL,
            "precision_passed": test_combined["precision"] >= TARGET_PRECISION,
            "recall_passed": test_combined["recall"] >= TARGET_RECALL,
        },
        "per_prompt": per_prompt_results,
    }

    metrics_path = run_dir / "metrics.json"
    metrics_path.write_text(json.dumps(metrics, indent=2), encoding="utf-8")
    return metrics


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate SAM 3 Phase 0 predictions.")
    parser.add_argument("--run-name", type=str, default="baseline_v1")
    args = parser.parse_args()

    run_dir = EVAL_OUTPUTS_DIR / args.run_name
    metrics = evaluate_run(run_dir)

    t = metrics["combined_test"]
    print(f"=== SAM 3 Phase 0 Evaluation ({args.run_name}) ===")
    print(f"Thresholds (tuned on val): {metrics['chosen_thresholds']}")
    print(
        f"Combined Test -> Precision: {t['precision']*100:.1f}% (target >= {TARGET_PRECISION*100:.0f}%) | "
        f"Recall: {t['recall']*100:.1f}% (target >= {TARGET_RECALL*100:.0f}%) | F1: {t['f1']*100:.1f}%"
    )
    print(f"Confusion Matrix: TP={t['tp']} FP={t['fp']} FN={t['fn']} TN={t['tn']}")
    print(f"Mean Mask IoU: {metrics['mean_mask_iou'] if metrics['mean_mask_iou'] is not None else 'N/A (no polygon masks)'}")
    print(f"Latency: {metrics['avg_inference_ms']} ms/img | Peak GPU VRAM: {metrics['peak_vram_mb']} MB")
    print("\nPer-prompt test F1:")
    for prompt, info in metrics["per_prompt"].items():
        pt = info["test"]
        print(f"  - {prompt:15s}: P={pt['precision']*100:5.1f}%  R={pt['recall']*100:5.1f}%  F1={pt['f1']*100:5.1f}%")
    print(f"\nSaved metrics to {run_dir / 'metrics.json'}")


if __name__ == "__main__":
    main()
