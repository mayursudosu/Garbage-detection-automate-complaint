"""Central configuration for Phase 0 SAM 3 roadside garbage evaluation."""

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Model paths (override via CLI args or env vars if needed)
DEFAULT_CHECKPOINT = Path(
    "/home/rms/.cache/huggingface/hub/models--facebook--sam3/"
    "snapshots/3c879f39826c281e95690f02c7821c4de09afae7/sam3.pt"
)
DEFAULT_BPE_PATH = ROOT / "sam3" / "sam3" / "assets" / "bpe_simple_vocab_16e6.txt.gz"

# Dataset & output directories (gitignored)
DATASETS_DIR = ROOT / "datasets"
RAW_DIR = DATASETS_DIR / "raw"
TACO_DIR = DATASETS_DIR / "taco"
ANNOTATIONS_DIR = DATASETS_DIR / "annotations"
MANIFEST_PATH = DATASETS_DIR / "manifest.csv"
EVAL_OUTPUTS_DIR = ROOT / "eval_outputs"

# Prompts from Roadside_Garbage_Detector_Project_Plan.md
DEFAULT_PROMPTS = [
    "garbage pile",
    "litter",
    "trash bag",
    "plastic waste",
]

# Expanded precise concrete-noun prompts for higher recall on isolated & mixed litter
PRECISE_PROMPTS = [
    "garbage pile",
    "trash bag",
    "litter",
    "plastic waste",
    "plastic bottle",
    "aluminum can",
    "disposable cup",
    "plastic wrapper",
    "cardboard box",
    "cigarette butt",
]

# Category folders under datasets/raw/<category>/ -> ground-truth image-level label
CATEGORY_HAS_GARBAGE = {
    "garbage_pile": 1,
    "scattered_litter": 1,
    "clean_road": 0,
    "hard_negatives_debris": 0,
    "hard_negatives_other": 0,
}

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}

# Split ratios (60% train/dev, 20% val, 20% test)
SPLIT_RATIOS = (0.60, 0.20, 0.20)
DEFAULT_SEED = 42

# Project decision gate targets (from project plan)
TARGET_PRECISION = 0.90
TARGET_RECALL = 0.75
