import json
from pathlib import Path

import torch
from PIL import Image
torch.backends.cuda.matmul.allow_tf32 = True
torch.backends.cudnn.allow_tf32 = True
torch.autocast("cuda", dtype=torch.bfloat16).__enter__()

from location_utils import resolve_location
from sam3.model_builder import build_sam3_image_model
from sam3.model.sam3_image_processor import Sam3Processor

ROOT = Path(__file__).parent
IMAGE_DIR = ROOT / "images"
OUTPUT_DIR = ROOT / "outputs"

CHECKPOINT = Path(
    "/home/rms/.cache/huggingface/hub/models--facebook--sam3/"
    "snapshots/3c879f39826c281e95690f02c7821c4de09afae7/sam3.pt"
)
BPE_PATH = ROOT / "sam3" / "sam3" / "assets" / "bpe_simple_vocab_16e6.txt.gz"

OUTPUT_DIR.mkdir(exist_ok=True)

image_paths = [
    p for p in IMAGE_DIR.iterdir()
    if p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}
]

if not image_paths:
    raise FileNotFoundError(f"No images found in {IMAGE_DIR}")

print("Loading SAM 3...")

model = build_sam3_image_model(
    checkpoint_path=str(CHECKPOINT),
    bpe_path=str(BPE_PATH),
    load_from_HF=False,
)
processor = Sam3Processor(model)

image_path = image_paths[0]
image = Image.open(image_path).convert("RGB")
print(f"Processing: {image_path.name}")

# Optional companion sidecar JSON (e.g. images/garbage.json) for browser GPS / manual pin
sidecar_path = image_path.with_suffix(".json")
sidecar_meta = json.loads(sidecar_path.read_text()) if sidecar_path.is_file() else {}
location_info = resolve_location(
    image_path=image_path,
    browser_gps=sidecar_meta.get("browser_gps"),
    manual_pin=sidecar_meta.get("manual_pin"),
)
print(
    f"Location -> source: {location_info['source']}, "
    f"coords: ({location_info['lat']}, {location_info['lon']}), "
    f"confirmed: {location_info['confirmed']}, "
    f"manual_needed: {location_info['needs_manual_selection']}"
)

state = processor.set_image(image)
result = processor.set_text_prompt(state=state, prompt="pile of garbage and scattered trash")

masks = result["masks"]
scores = result["scores"]

print(f"Detected instances: {len(scores)}")

overlay = image.convert("RGBA")
colors = [
    (255, 50, 50, 110),
    (0, 200, 255, 110),
    (50, 255, 100, 110),
    (255, 200, 0, 110),
    (200, 50, 255, 110),
]

for i, mask in enumerate(masks):
    mask_tensor = mask.squeeze().detach().cpu()
    binary_mask = (mask_tensor > 0).to(torch.uint8).numpy() * 255
    mask_image = Image.fromarray(binary_mask, mode="L")

    color_layer = Image.new("RGBA", image.size, colors[i % len(colors)])
    color_layer.putalpha(
        mask_image.point(lambda value: int(value * 0.43))
    )
    overlay = Image.alpha_composite(overlay, color_layer)

output_path = OUTPUT_DIR / f"{image_path.stem}_garbage_masks.png"
overlay.convert("RGB").save(output_path)

report_path = OUTPUT_DIR / f"{image_path.stem}_report.json"
report_payload = {
    "image": image_path.name,
    "mask_output": output_path.name,
    "detected_instances": len(scores),
    "scores": [round(float(s), 4) for s in scores],
    "location": location_info,
}
report_path.write_text(json.dumps(report_payload, indent=2))

print(f"Saved masked image: {output_path}")
print(f"Saved detection + location report: {report_path}")