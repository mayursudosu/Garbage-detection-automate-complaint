"""Resilient, multi-threaded TACO image downloader (stdlib only).

Reads annotations.json from datasets/taco/data/annotations.json (copying from
datasets/taco_repo/data/annotations.json if present) and downloads images in
parallel with automatic fallback from flickr_url to flickr_640_url.

Usage:
    python3 eval_sam3/download_taco.py --limit 200
    python3 eval_sam3/download_taco.py --limit 0     # download all 1,500 images
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from config import DATASETS_DIR, TACO_DIR

REPO_ANN = DATASETS_DIR / "taco_repo" / "data" / "annotations.json"
TARGET_DATA_DIR = TACO_DIR / "data"
TARGET_ANN = TARGET_DATA_DIR / "annotations.json"


def download_one(img: dict, data_dir: Path, timeout: int = 15) -> tuple[str, str]:
    file_name = img["file_name"]
    dest = data_dir / file_name
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.is_file() and dest.stat().st_size > 0:
        return file_name, "cached"

    # Prefer flickr_url first so image dimensions match annotations.json polygon coordinates
    urls = [u for u in (img.get("flickr_url"), img.get("flickr_640_url")) if u]
    for url in urls:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "CleanStreet-TACO-Eval/1.0"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                if resp.status != 200:
                    continue
                data = resp.read()
                if not data:
                    continue
            part = dest.with_suffix(dest.suffix + ".part")
            part.write_bytes(data)
            os.replace(part, dest)
            return file_name, "downloaded"
        except Exception:
            continue
    return file_name, "failed"


def main() -> None:
    parser = argparse.ArgumentParser(description="Download TACO images into datasets/taco/data/.")
    parser.add_argument("--limit", type=int, default=200, help="Number of images to download (0 = all)")
    parser.add_argument("--workers", type=int, default=8, help="Parallel download threads")
    args = parser.parse_args()

    TARGET_DATA_DIR.mkdir(parents=True, exist_ok=True)
    if not TARGET_ANN.is_file():
        if not REPO_ANN.is_file():
            raise FileNotFoundError(
                f"Missing {TARGET_ANN} and {REPO_ANN}. Clone https://github.com/pedropro/TACO.git into datasets/taco_repo first."
            )
        shutil.copy2(REPO_ANN, TARGET_ANN)
        print(f"Copied annotations.json -> {TARGET_ANN}")

    coco = json.loads(TARGET_ANN.read_text(encoding="utf-8"))
    images = coco.get("images", [])
    if args.limit > 0:
        images = images[: args.limit]

    downloaded = 0
    cached = 0
    failed = 0
    total = len(images)
    print(f"Downloading {total} TACO images into {TARGET_DATA_DIR} ({args.workers} threads)...")

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = [pool.submit(download_one, img, TARGET_DATA_DIR) for img in images]
        for idx, fut in enumerate(as_completed(futures), start=1):
            _fname, status = fut.result()
            if status == "downloaded":
                downloaded += 1
            elif status == "cached":
                cached += 1
            else:
                failed += 1
            if idx % 25 == 0 or idx == total:
                print(f"Progress: {idx}/{total} (downloaded={downloaded}, cached={cached}, failed={failed})")

    print(f"Done! Ready in {TARGET_DATA_DIR}: {downloaded + cached} images ({failed} failed/skipped).")


if __name__ == "__main__":
    main()
