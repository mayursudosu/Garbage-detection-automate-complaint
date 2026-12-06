"""Local CLI runner to test the backend JobProcessor on any image without Supabase.

Usage:
    python backend/run_local.py --image images/garbage.jpg
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from ai.detector import GarbageDetector  # noqa: E402
from services.job_processor import JobProcessor  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Run CleanStreet backend pipeline on a local image.")
    parser.add_argument(
        "--image",
        type=Path,
        nargs="+",
        default=[Path("images/garbage.jpg")],
        help="One or more complaint photos of the same pile (aggregated by median priority).",
    )
    parser.add_argument("--job-id", type=str, default="local_test")
    parser.add_argument("--cpu", action="store_true", help="Force CPU execution")
    args = parser.parse_args()

    print("Loading SAM 3 detector...")
    detector = GarbageDetector(use_cpu=args.cpu)
    processor = JobProcessor(detector=detector)

    result = processor.process_images(image_paths=args.image, job_id=args.job_id)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
