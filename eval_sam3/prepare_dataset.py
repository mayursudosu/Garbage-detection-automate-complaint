"""Prepare dataset manifest and leakage-free 60/20/20 train/val/test splits.

Supports:
1. Local phone photos dropped into datasets/raw/<category>/ (optionally in session subfolders)
2. TACO dataset dropped into datasets/taco/ (expects annotations.json + batch_* folders)

Usage:
    python3 eval_sam3/prepare_dataset.py
    python3 eval_sam3/prepare_dataset.py --taco-limit 150 --seed 42
"""

from __future__ import annotations

import argparse
import csv
import json
import random
from collections import defaultdict
from pathlib import Path
from typing import Any

from config import (
    CATEGORY_HAS_GARBAGE,
    DEFAULT_SEED,
    IMAGE_EXTENSIONS,
    MANIFEST_PATH,
    RAW_DIR,
    ROOT,
    SPLIT_RATIOS,
    TACO_DIR,
)


def infer_session_id(category: str, rel_path: Path) -> str:
    """Group images from the same subfolder or filename prefix into one session
    so near-duplicate photos never leak across train/val/test splits."""
    if len(rel_path.parts) > 1:
        # e.g. datasets/raw/garbage_pile/walk_1/img_01.jpg -> garbage_pile/walk_1
        return f"{category}/{rel_path.parts[0]}"

    stem = rel_path.stem
    parts = stem.rsplit("_", 1)
    if len(parts) == 2 and parts[1].isdigit():
        return f"{category}/{parts[0]}"
    return f"{category}/{stem}"


def scan_raw_folders(raw_dir: Path) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    if not raw_dir.is_dir():
        return rows

    for category, has_garbage in CATEGORY_HAS_GARBAGE.items():
        cat_dir = raw_dir / category
        if not cat_dir.is_dir():
            continue
        for img_path in sorted(cat_dir.rglob("*")):
            if not img_path.is_file() or img_path.suffix.lower() not in IMAGE_EXTENSIONS:
                continue
            rel = img_path.relative_to(cat_dir)
            rows.append(
                {
                    "image_id": f"local_{category}_{len(rows):04d}",
                    "image_path": str(img_path.relative_to(ROOT)),
                    "source": "local",
                    "category": category,
                    "has_garbage": has_garbage,
                    "session_id": infer_session_id(category, rel),
                    "coco_annotation_file": "",
                    "coco_image_id": "",
                }
            )
    return rows


def find_taco_annotations(taco_dir: Path) -> Path | None:
    if not taco_dir.is_dir():
        return None
    for candidate in [
        taco_dir / "annotations.json",
        taco_dir / "data" / "annotations.json",
    ]:
        if candidate.is_file():
            return candidate
    matches = sorted(taco_dir.rglob("annotations.json"))
    return matches[0] if matches else None


def scan_taco_dataset(taco_dir: Path, limit: int, seed: int) -> list[dict[str, Any]]:
    ann_path = find_taco_annotations(taco_dir)
    if ann_path is None:
        return []

    data_root = ann_path.parent
    coco = json.loads(ann_path.read_text(encoding="utf-8"))
    images_by_id = {img["id"]: img for img in coco.get("images", [])}

    ann_count_by_img: dict[int, int] = defaultdict(int)
    for ann in coco.get("annotations", []):
        ann_count_by_img[ann["image_id"]] += 1

    candidates: list[dict[str, Any]] = []
    for img_id, img_info in images_by_id.items():
        file_name = img_info.get("file_name", "")
        full_path = data_root / file_name
        if not full_path.is_file():
            continue
        count = ann_count_by_img.get(img_id, 0)
        candidates.append(
            {
                "image_id": f"taco_{img_id}",
                "image_path": str(full_path.relative_to(ROOT)),
                "source": "taco",
                "category": "garbage_pile" if count >= 3 else "scattered_litter",
                "has_garbage": 1 if count > 0 else 0,
                "session_id": f"taco/{img_id}",
                "coco_annotation_file": str(ann_path.relative_to(ROOT)),
                "coco_image_id": str(img_id),
            }
        )

    rng = random.Random(seed)
    rng.shuffle(candidates)
    if limit > 0:
        candidates = candidates[:limit]
    return candidates


def assign_grouped_splits(
    rows: list[dict[str, Any]],
    ratios: tuple[float, float, float] = SPLIT_RATIOS,
    seed: int = DEFAULT_SEED,
) -> list[dict[str, Any]]:
    """Assign train/val/test splits stratified by category while keeping every
    session_id strictly in a single split to prevent data leakage."""
    rng = random.Random(seed)
    train_r, val_r, _ = ratios

    by_category: dict[str, dict[str, list[dict[str, Any]]]] = defaultdict(lambda: defaultdict(list))
    for row in rows:
        by_category[row["category"]][row["session_id"]].append(row)

    result: list[dict[str, Any]] = []
    for category, session_map in sorted(by_category.items()):
        sessions = list(session_map.items())
        rng.shuffle(sessions)

        total_in_cat = sum(len(items) for _, items in sessions)
        target_train = round(total_in_cat * train_r)
        target_val = round(total_in_cat * val_r)

        counts = {"train": 0, "val": 0, "test": 0}
        for _session_id, items in sessions:
            if counts["train"] < target_train:
                split = "train"
            elif counts["val"] < target_val:
                split = "val"
            else:
                split = "test"
            counts[split] += len(items)
            for item in items:
                item["split"] = split
                result.append(item)

    return result


def write_manifest(rows: list[dict[str, Any]], out_path: Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fieldnames = [
        "image_id",
        "image_path",
        "source",
        "category",
        "has_garbage",
        "session_id",
        "split",
        "coco_annotation_file",
        "coco_image_id",
    ]
    with out_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


def main() -> None:
    parser = argparse.ArgumentParser(description="Build manifest.csv with leakage-free 60/20/20 splits.")
    parser.add_argument("--raw-dir", type=Path, default=RAW_DIR)
    parser.add_argument("--taco-dir", type=Path, default=TACO_DIR)
    parser.add_argument("--taco-limit", type=int, default=150, help="Max TACO images to include (0 = all).")
    parser.add_argument("--seed", type=int, default=DEFAULT_SEED)
    parser.add_argument("--output", type=Path, default=MANIFEST_PATH)
    args = parser.parse_args()

    local_rows = scan_raw_folders(args.raw_dir)
    taco_rows = scan_taco_dataset(args.taco_dir, limit=args.taco_limit, seed=args.seed)
    all_rows = local_rows + taco_rows

    if not all_rows:
        print(f"No images found in {args.raw_dir} or {args.taco_dir}.")
        print("Drop local photos into datasets/raw/<category>/ or TACO into datasets/taco/ first.")
        return

    split_rows = assign_grouped_splits(all_rows, seed=args.seed)
    write_manifest(split_rows, args.output)

    split_counts: dict[str, int] = defaultdict(int)
    cat_counts: dict[str, int] = defaultdict(int)
    for r in split_rows:
        split_counts[r["split"]] += 1
        cat_counts[r["category"]] += 1

    print(f"Manifest saved: {args.output} ({len(split_rows)} images: {len(local_rows)} local, {len(taco_rows)} TACO)")
    print("Splits:", dict(split_counts))
    print("Categories:", dict(cat_counts))


if __name__ == "__main__":
    main()
