"""Image utilities for CleanStreet backend (EXIF orientation, safe resize, visual artifacts)."""

from __future__ import annotations

import random
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

# Solid, unambiguous "this is garbage" color for confident detections
CONFIDENT_COLOR = (255, 60, 60, 130)

# Plain neutral colors for doubtful detections — marked as garbage but with
# no priority/danger styling (grey / teal / sand tones)
DOUBTFUL_COLORS = [
    (150, 150, 150, 110),
    (90, 170, 170, 110),
    (200, 180, 120, 110),
    (140, 160, 200, 110),
    (170, 150, 190, 110),
]

# Confidence below this is "doubtful"
DOUBTFUL_CONFIDENCE = 0.50


def load_image_safe(image_path: str | Path, max_side: int = 1600) -> tuple[Image.Image, float]:
    """Load an image in RGB, apply EXIF orientation, and cap long edge to `max_side`
    to prevent VRAM spikes on 4000px+ phone photos.

    Returns (pil_image, scale_factor).
    """
    img = Image.open(image_path)
    img = ImageOps.exif_transpose(img).convert("RGB")
    w, h = img.size
    longest = max(w, h)
    if max_side > 0 and longest > max_side:
        scale = max_side / float(longest)
        new_size = (max(1, round(w * scale)), max(1, round(h * scale)))
        img = img.resize(new_size, Image.Resampling.LANCZOS)
        return img, scale
    return img, 1.0


def save_binary_mask(mask_bool: np.ndarray, out_path: str | Path) -> Path:
    path = Path(out_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray((mask_bool.astype(np.uint8)) * 255, mode="L").save(path)
    return path


def save_mask_overlay(
    image: Image.Image,
    masks: list[np.ndarray],
    out_path: str | Path,
    confidences: list[float] | None = None,
) -> Path:
    """Paint each pile mask onto the image.

    Confident detections (confidence >= DOUBTFUL_CONFIDENCE) get the solid
    red "garbage" color. Doubtful detections get a plain random neutral color
    so they read as "possible garbage" with no priority styling.
    """
    path = Path(out_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    overlay = image.convert("RGBA")

    for idx, mask_bool in enumerate(masks):
        conf = confidences[idx] if confidences and idx < len(confidences) else 1.0
        if conf >= DOUBTFUL_CONFIDENCE:
            color = CONFIDENT_COLOR
        else:
            color = random.choice(DOUBTFUL_COLORS)

        mask_img = Image.fromarray((mask_bool.astype(np.uint8)) * 255, mode="L")
        layer = Image.new("RGBA", image.size, color)
        layer.putalpha(mask_img.point(lambda v: int(v * 0.45)))
        overlay = Image.alpha_composite(overlay, layer)

    overlay.convert("RGB").save(path)
    return path
