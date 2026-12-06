# Roadside Garbage Detector: Project Plan

Nov 27, 2026 · @Chethan Gowda

## Overview

Build a free web app that records location at capture, rates each garbage pile's priority, and shows it as a red dot on a map. Volume will be a rough estimate, because SAM 3 masks alone can't measure it.

**Goal:** a user photographs or films roadside garbage. The system confirms it, locates it within 100 m, ranks it by estimated volume, and prepares a complaint for the responsible local body.

**Version 1 scope (assumed):** web app used in a phone browser, free tools and free APIs only, one pilot city in India, photos first and then video. The user approves each complaint before it goes out.

**Report pipeline** (location is locked at capture, before upload)

1. **Capture in web app:** photo or video frames, each with location.
2. **Upload from web app:** images and location records; job queued.
3. **Check location:** accuracy and age of the fix within limits. *If it fails:* pin and manual review, then continue to detection.
4. **Detect on local PC (RTX 5050):** SAM 3 masks, scores and reporting rules. *If there is no reportable garbage:* close and tell the user.
5. **Rate priority and map it:** volume band, red dot, duplicates and ward. *If it is a duplicate:* attach to the open report.
6. **Draft complaint and approve:** a template fills the text; a person approves.
7. **Submit and track:** official channel; save the reference number.

## Pinpointing the location

Your web page should read the phone's location while its own camera view is open, and send it with each image. Browsers provide this through the free Geolocation API.

| Priority | Location source                                   | Used when                  | Complaint handling                           |
|----------|---------------------------------------------------|----------------------------|----------------------------------------------|
| 1        | Browser location at capture                       | Live camera in the web app | Eligible if it passes the checks below       |
| 2        | GPS stored inside the file                        | Uploaded photo             | User confirms the pin on a map               |
| 3        | Pin placed by the user                            | No usable GPS              | Manual review                                |
| Never    | Uploader's location at upload time, or IP address | Not used                   | The user may be far from the garbage by then |

### Browser rules

- Serve the site over HTTPS. [Location requests fail on insecure pages](https://www.w3.org/TR/geolocation/).

- Request `enableHighAccuracy`. It is [only a hint](https://www.w3.org/TR/geolocation/), so still check every reading.

- Keep the page visible and the screen awake. [Location updates are dropped while a page is hidden](https://www.w3.org/TR/geolocation/). Try the Screen Wake Lock API.

- Support capture on phones first. Treat laptop locations as unverified.

- Don't expect a reliable fake-location check in the browser. Use rate limits, duplicate checks and review, and recheck limits on the server.

### What "within 100 m" means

The specification defines browser accuracy [at a 68% confidence level](https://www.w3.org/TR/geolocation/), so it isn't a guarantee. Test how real phones and browsers report it.

**Photo rule (proposed):** stand still, with accuracy of 50 m or better and a fix no more than 10 seconds old. With an idealised circular error, 50 m at 68% is about 81 m at 95%. Allowing 15 m from the photographer to the garbage gives about 96 m.

**Moving video rule (proposed):** accuracy of 30 m or better and a fix no more than 2 seconds old. The same estimate is about 49 m, plus 15 m, plus 22 m of travel at 40 km/h: about 86 m. Real errors can be worse, so field-test both rules. Ask users not to zoom in on distant garbage.

### Capture code

Use a live camera view, not a file picker, for new reports. A picture drawn to a canvas shouldn't be expected to carry GPS metadata, so the location travels as a separate record. This code passed a syntax check but hasn't run on phones yet.

```javascript
// Runs only on HTTPS. video = <video autoplay playsinline muted>
let fix = null;
export async function startCamera(video, onError) {
  navigator.geolocation.watchPosition(p => { fix = p; }, onError,
    { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
  video.srcObject = await navigator.mediaDevices.getUserMedia(
    { video: { facingMode: "environment" }, audio: false });
}
export function capture(video, maxAccuracy = 50, maxAgeMs = 10000) {
  if (!fix) return null;
  const ageMs = Date.now() - fix.timestamp;
  if (fix.coords.accuracy > maxAccuracy || ageMs > maxAgeMs) return null;
  const record = {
    lat: fix.coords.latitude, lon: fix.coords.longitude,
    accuracy_m: fix.coords.accuracy, fix_age_s: ageMs / 1000,
    captured_at: new Date().toISOString(), source: "live_web"
  };
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth; canvas.height = video.videoHeight;
  canvas.getContext("2d").drawImage(video, 0, 0);
  return new Promise(done =>
    canvas.toBlob(image => done({ image, record }), "image/jpeg", 0.85));
}
```

### Video mode

Don't upload whole videos. While the live camera runs, call `capture(video, 30, 2000)` about once a second and upload only those frames. Each frame already has its own location, so you don't need to sync a separate GPS track. It also saves free storage. At 40 km/h, frames are about 11 m apart, so test whether this misses small piles.

### Uploaded photos

Read GPS on the server when the file still has it. Phones or sharing apps may remove it; for example, Android's photo picker has [stripped location by default](https://androidauthority.com/new-android-photo-picker-api-coming-3701717). Test uploads in your target browsers. Metadata can also be faked. This Python reader was tested on generated JPEG samples:

```python
from PIL import Image
import math

def exif_gps(path):
    gps = Image.open(path).getexif().get_ifd(0x8825)  # GPS block
    if not all(k in gps for k in (1, 2, 3, 4)):
        return None
    def deg(dms, ref):
        d, m, s = (float(x) for x in dms)
        v = d + m / 60 + s / 3600
        return -v if ref in ("S", "W") else v
    lat, lon = deg(gps[2], gps[1]), deg(gps[4], gps[3])
    if not (math.isfinite(lat) and math.isfinite(lon)) or (lat == 0 and lon == 0):
        return None
    return lat, lon
```

Version 1 leaves out uploads of existing videos.

## Detection with SAM 3

SAM 3 is a sensible starting point, but prove it on your own roadside photos before building around it. It takes [text or example-image prompts](https://voxel51.com/blog/what-sam-3-means-for-annotation) and finds every matching instance in images and video.

**Setup:** the [official repository](https://github.com/facebookresearch/sam3) lists Python 3.12+, PyTorch 2.7+ and an NVIDIA GPU with CUDA 12.6+. You must request checkpoint access on Hugging Face. It also lists SAM 3.1, released 27 March 2026, mainly improving multi-object video tracking. The [SAM License](https://github.com/facebookresearch/sam3/blob/main/LICENSE) is royalty-free but custom, with use restrictions. Read it before release.

**Baseline test (do this first):**

1.  Collect 500 local images, including at least 150 without litter. Cover day, dusk, rain and different road types.

2.  Include hard negatives: dry leaves, rubble, construction material, clean bins, roadside stalls and parked items.

3.  Try short prompts one at a time: "garbage pile", "litter", "trash bag", "plastic waste".

4.  Choose thresholds on one half of the images and measure precision and recall on the other half.

**Decision gate (proposed):** at image level, precision of at least 90% and recall of at least 75%. If it misses, adjust prompts and thresholds, then compare a smaller dedicated detector. Don't plan to fully fine-tune SAM 3 on this PC: a user reported about 18 GB of GPU memory at batch size 1. [TACO](https://arxiv.org/abs/2003.06975v2) is an open litter dataset to supplement your data. Its paper reported only 1,500 images, so check the current size and image licences.

Fine-tuning memory report: [SAM 3 GitHub discussion](https://github.com/facebookresearch/sam3/issues/163).

**Turning masks into a decision:** finding trash isn't enough to justify a complaint. Report only if it covers a meaningful area or has several items, and doesn't sit properly inside a bin. A person should check that the scene is a roadside until you can test that automatically.

**Video:** run image detection on the frames captured in the browser, about one per second. Group nearby detections into one event. Version 1 doesn't need SAM 3 video tracking.

## Volume and priority

> **Decision (2026-12-05):** Depth Anything V2 was dropped from v1. Priority is estimated from SAM 3 masks alone — per-pile area ratio and total pile count (see `backend/ai/priority.py`). True m³ volume is out of scope until a depth model is reintroduced.

Larger piles get higher priority, but SAM 3 masks alone give only the area in the picture. A small pile close up can look bigger than a large pile far away. ~~Add a depth model to estimate size. [Depth Anything V2 Small is under Apache-2.0, while its larger models are non-commercial](https://github.com/DepthAnything/Depth-Anything-V2). Start with its [outdoor metric version](https://huggingface.co/depth-anything/Depth-Anything-V2-Metric-VKITTI-Small), which estimates distance in metres, and test it on your streets.~~ *(Removed — mask-only priority in v1.)*

1.  Merge the SAM 3 masks from all prompts, so the same garbage isn't counted twice.

2.  Estimate the depth of each pixel.

3.  Convert pixels to 3D points using the camera's focal length. Don't assume the browser provides it: calibrate your test phones, and treat other phones as less certain.

4.  Fit a flat ground surface to a ring of clear road or soil around the pile.

5.  Add up the height above ground over small 5 cm squares.

6.  If the pile is cut off by the image edge, ask for a retake.

| Priority (proposed) | Estimated visible volume | Red dot                  |
|---------------------|--------------------------|--------------------------|
| Low                 | Under 0.25 m³            | Light red, small         |
| Medium              | 0.25 to 1 m³             | Bright red, medium       |
| High                | Over 1 m³                | Dark red, large          |
| Not rated           | No reliable estimate     | Grey; a reviewer decides |

**This is an estimate, not a measurement.** One photo can't show a pile's hidden back, gaps or inside. In my test on made-up box shapes with exact depth, fully visible shapes came out 5% to 23% too high. A 10% depth error changed estimates by about 30%. One pile cut off by the frame came out 69% too low. Real garbage and predicted depth are likely to do worse. Show users Low, Medium or High, not litres. Send values near a band limit to review.

**Accuracy gate:** measure at least 50 real piles by hand, using length, width and height. Require at least 80% in the correct band, with no High pile rated Low. If this fails, let the reviewer choose the band and show the model's value only as a suggestion.

For several frames of one pile, use the median of the clear estimates; never add them. Use report age only to order piles within the same band.

Geometry core, tested only on the made-up shapes. It expects aligned depth and mask arrays, and a clean ground ring:

```python
import numpy as np

def pile_volume(depth, pile, ring, fx, fy, cx, cy, cell=0.05):
    """depth in metres (along camera axis); pile/ring are boolean masks"""
    if pile[0].any() or pile[-1].any() or pile[:,0].any() or pile[:,-1].any():
        return None                         # cut off: ask for a retake
    v, u = np.indices(depth.shape)
    pts = np.dstack(((u - cx) / fx * depth, (v - cy) / fy * depth, depth))
    g = pts[ring]
    centre = g.mean(0)
    _, _, vt = np.linalg.svd(g - centre, full_matrices=False)
    n = vt[2]                               # ground plane normal
    if np.dot(-centre, n) < 0: n = -n       # point towards camera
    p = pts[pile] - centre
    h = p @ n
    xy = np.floor(p @ vt[:2].T / cell).astype(int)
    top = {}
    for key, height in zip(map(tuple, xy), h):
        top[key] = max(top.get(key, 0.0), height)
    return sum(top.values()) * cell * cell
```

On real roads, add outlier removal (such as RANSAC) before fitting the ground. Slopes, kerbs and walls can break the flat-ground assumption. Run this once per separate pile.

## Architecture and data model

Users capture and upload in the web app, and your local PC with an RTX 5050 does all the AI processing. The PC collects waiting jobs from a free hosted database, so you don't need a separate API server or queue service.

| Part                     | Free choice                                                                         | Job and limit                                                                                                           |
|--------------------------|-------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------|
| Web app                  | HTML and JavaScript, or React with Vite                                             | Camera, location, report status, map and review page                                                                    |
| Website hosting          | Cloudflare Pages                                                                    | HTTPS hosting; [static file requests are free and unlimited](https://developers.cloudflare.com/pages/functions/pricing) |
| Sign-in, database, files | Supabase Free                                                                       | Login, Postgres and image storage                                                                                       |
| Location queries         | [PostGIS in Supabase](https://supabase.com/docs/guides/database/extensions/postgis) | Ward and duplicate checks                                                                                               |
| Job queue                | A status column in Postgres                                                         | Worker locks one waiting report at a time                                                                               |
| AI worker                | Python on your local PC (RTX 5050)                                                  | SAM 3, depth, priority and blurring                                                                                     |
| Map                      | [MapLibre with OpenFreeMap](https://openfreemap.org)                                | No API key; the public service states no view or request limits                                                         |
| Complaint text           | Fixed template                                                                      | No paid AI API                                                                                                          |

**Free-tier limits:** [Supabase Free](https://supabase.com/pricing) includes a 500 MB database, 1 GB of files, 50 MB per upload and 5 GB of egress, plus 5 GB cached. It pauses projects after a week of inactivity. At an assumed 300 KB per image, 1 GB holds about 3,300 images. Compress uploads and delete rejected or old images. Stay on free plans and recheck limits before launch. A free map service can still change or go offline.

### Local PC processing (RTX 5050)

The RTX 5050 is a reasonable choice, but confirm the memory fit before building further. Both [desktop and laptop versions have 8 GB](https://www.pcworld.com/article/2825838/nvidias-geforce-rtx-5050-is-official-8gb-250-coming-in-july.html). Reports for SAM 3 differ: one user saw [about 6 GB in the single-image example, but about 14.5 GB in the batched one](https://github.com/facebookresearch/sam3/issues/235). A [third-party guide reports about 4 GB](https://smeltcore.com/recipes/sam-3-on-rtx-5060-promptable-image-and-video-segmentation/). Neither is a test on your PC.

- Process one image at a time, with no batching. Use mixed precision.

- Load SAM 3 once. Reuse each image's features for all text prompts.

- ~~Run Depth Anything V2 Small only when garbage is found. If both models don't fit together, move SAM 3 out of GPU memory first, or run depth on the CPU.~~ *(Depth model removed from v1 — SAM 3 only.)*

- Install a PyTorch build for CUDA 12.8, as the [SAM 3 setup steps](https://github.com/facebookresearch/sam3) do. Close other GPU-heavy programs.

**Memory test:** put a roadside photo named `test.jpg` beside this script, after setting up SAM 3 and checkpoint access. It passed a syntax check but hasn't run on a GPU.

```python
import torch
from PIL import Image
from sam3.model_builder import build_sam3_image_model
from sam3.model.sam3_image_processor import Sam3Processor

assert torch.cuda.is_available(), "PyTorch can't see the GPU"
print(torch.cuda.get_device_name(0))
processor = Sam3Processor(build_sam3_image_model())
image = Image.open("test.jpg").convert("RGB")

torch.cuda.reset_peak_memory_stats()
with torch.inference_mode(), torch.autocast("cuda", dtype=torch.bfloat16):
    state = processor.set_image(image)
    for prompt in ["garbage pile", "litter", "trash bag", "plastic waste"]:
        processor.reset_all_prompts(state)
        out = processor.set_text_prompt(state=state, prompt=prompt)
        print(prompt, len(out["scores"]))
print(f"peak reserved: {torch.cuda.max_memory_reserved() / 1024**3:.1f} GiB")
```

**Pass (proposed):** 100 mixed photos run without a memory error, including the depth step. Record peak memory and seconds per image. The script covers only SAM 3, and its reading leaves out some other GPU memory use.

**Keeping the worker reliable:**

1.  The worker checks Supabase every few seconds over an outgoing connection. You don't need to open ports or expose your PC to the internet.

2.  It locks one waiting job, downloads the image, processes it and writes back the result.

3.  If the PC is off, jobs stay waiting and the web app shows "Waiting for processing".

4.  Return jobs stuck in processing for over 10 minutes to the queue. After three failures, send them to review.

5.  Keep the PC from sleeping during pilot hours. Keep the secret key in a local environment file, never in the code repository.

Video mode can create about 60 jobs per minute of recording. Measure the processing speed, then limit recording length or skip near-identical frames so the queue can catch up. There is no cloud GPU fee, though electricity and internet still cost money.

**Security:** turn on row-level security and keep images private. The browser gets only the public key. The secret service key stays on the worker. The server must validate location limits because browser data can be changed.

### Red dots on the map

Each confirmed report appears as a dot at its capture location, which approximates where the garbage is. Darker and larger means higher priority. Size and a text label help people who can't tell the shades apart. Clicking a dot should show the photo (blurred), priority, accuracy circle and status. Keep the map attribution visible. Load the MapLibre script and stylesheet, give the map box a height, and supply `reportsGeoJSON`. Coordinates go in longitude, latitude order. This snippet passed a syntax check only:

```javascript
const map = new maplibregl.Map({ container: "map",
  style: "https://tiles.openfreemap.org/styles/liberty",
  center: [77.5946, 12.9716], zoom: 12 });
map.on("load", () => {
  map.addSource("reports", { type: "geojson", data: reportsGeoJSON });
  map.addLayer({ id: "dots", type: "circle", source: "reports", paint: {
    "circle-color": ["match", ["get", "priority"],
      "high", "#8b0000", "medium", "#e02020", "low", "#ff9a9a", "#888888"],
    "circle-radius": ["match", ["get", "priority"],
      "high", 12, "medium", 9, "low", 6, 6],
    "circle-stroke-color": "#ffffff", "circle-stroke-width": 2 } });
});
```

### Data and checks

An example upload record:

```json
{
  "capture_id": "uuid",
  "source": "live_web",
  "lat": 12.9716,
  "lon": 77.5946,
  "accuracy_m": 8.5,
  "captured_at": "2026-11-27T06:29:00Z",
  "fix_age_s": 1.2
}
```

The worker adds the file hash, model versions, scores, estimated volume, priority, any reviewer change, ward, status and complaint reference number. If an upload fails, keep it in the browser (IndexedDB) and retry while the app is open.

- **Duplicates:** use PostGIS to find open reports within about 30 m. Compare photos before merging. Recheck priority if the pile has grown or shrunk.

- **Ward:** test which official boundary polygon contains the point. Get boundaries from the pilot city. [OpenStreetMap ward data was reported as not very accurate](https://asdofindia.github.io/downloading-wards-from-osm) in 2023.

- **Near a boundary:** if the accuracy circle crosses two wards, send it to review.

- **Address text (optional):** coordinates are enough for the map. The free public Nominatim server has a [strict usage policy](https://operations.osmfoundation.org/policies/nominatim/): at most 1 request per second across all users, an identifying User-Agent or Referer, attribution and ODbL data terms. Cache results. It bans autocomplete, systematic queries and sending personal or confidential data, discourages bulk or periodic requests, and can withdraw access. Apps must be able to switch it off without an update. Use it only for occasional user-triggered lookups.

## Complaint automation

Start with assisted filing: the app prepares everything, and the user submits through the official channel. My searches found no public API for third-party filing to Swachhata or CPGRAMS. That doesn't prove none exists, so ask the authorities.

- [Swachhata-MoHUA](https://apps.apple.com/sa/app/swachhata-mohua/id1124033628) is the housing ministry's civic complaint app. It has a "Garbage dump" category and already takes a photo and location. Compare your product with it; your additions could be automatic detection, video and duplicate handling.

- [CPGRAMS](https://pgportal.gov.in/signin), the central grievance portal, shows captcha and OTP options at sign-in. Don't design around bypassing them.

- Some local bodies may run [DIGIT Complaint Management](https://docs.digit.org/complaints-resolution), which publishes API specifications. You would still need that deployment's permission and access.

| Level                    | How it files                                                                           | Move up when                                  |
|--------------------------|----------------------------------------------------------------------------------------|-----------------------------------------------|
| 1\. Assisted             | App creates the text, photo and map link; user submits and enters the reference number | Used for the pilot                            |
| 2\. Official integration | API or agreed email route with the local body                                          | The body agrees in writing                    |
| 3\. Browser automation   | A script fills the web form; user handles sign-in checks                               | The portal owner permits it and no API exists |

Build one adapter per destination with the same `submit` and `status` functions. Replace AI writing with a fixed template, which is free and adds no invented details: "Roadside garbage seen at {latitude}, {longitude} on {time}, ward {ward}. Estimated priority: {priority}. Photo and map link attached. Please inspect and clear it." Leave out any unknown field. Detection and priority still use AI. Send higher-priority reports to review first. Submit each approved report once, and log what was sent.

## Phases and timeline

The web app plan runs 22 weeks from 30 November 2026. It assumes one or two part-time developers, so adjust it to your team and deadline. Each phase ends with a test it must pass. All targets are proposals.

**Project timeline** (30 November 2026 to 2 May 2027)

| Phase | Dates |
|---|---|
| 0. Prove detection | Nov 30 to Dec 13 |
| 1. Capture and location | Dec 14 to Jan 10 |
| 2. Detection and map | Jan 11 to Feb 21 |
| 3. Complaints | Feb 22 to Mar 21 |
| 4. Video | Mar 22 to Apr 4 |
| 5. Pilot | Apr 5 to May 2 |

| Phase                           | Main work                                                                                     | Pass before moving on                                                                                                                                         |
|---------------------------------|-----------------------------------------------------------------------------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------|
| 0\. Prove detection             | SAM 3 access, RTX 5050 memory and speed test, local dataset, baseline; contact the pilot city | SAM 3 runs on the RTX 5050; precision at least 90%, recall at least 75%, or a chosen fallback                                                                 |
| 1\. Capture and location        | Web camera page, browser location, upload retry, map pin                                      | 100 or more outdoor captures at known points; at least 95% of accepted pins within 100 m of the target                                                        |
| 2\. Detection, priority and map | Supabase, GPU worker, reporting rules, volume estimate, red dots, review page                 | A photo reaches the map without manual file handling; at least 80% of 50 measured piles get the right band, with no High rated Low, or reviewers set priority |
| 3\. Complaints                  | Ward lookup, duplicates, template draft, assisted filing                                      | Ward is correct on all test points away from boundaries; no unapproved or repeat submissions                                                                  |
| 4\. Video                       | Browser frame capture, location per frame, event grouping                                     | At least 95% of video pins within 100 m in drive tests                                                                                                        |
| 5\. Pilot                       | Blurring, privacy notice, limited users in one area                                           | Review of false reports, pin errors, filing time, outcomes and free-limit use per report                                                                      |

**First week:**

- [ ] Request SAM 3 checkpoint access and run the memory test on the RTX 5050

- [ ] Choose the pilot city and find its garbage complaint channel

- [ ] Take the first 100 roadside photos

- [ ] Build a one-page web app over HTTPS that saves a photo with latitude, longitude and accuracy

- [ ] Compare those pins with the true spots on a map

## Risks and open decisions

The biggest risks are false complaints, wrong pins, wrong priority, limited GPU memory, the PC being offline and no permitted way to file automatically.

| Risk                                     | Mitigation                                                                        |
|------------------------------------------|-----------------------------------------------------------------------------------|
| False detections or wrong priority       | Local test set, measured piles, reporting rules, reviewer approval and override   |
| Poor GPS near tall buildings or trees    | Accuracy limit, retake prompt, map confirmation                                   |
| Fake or old photos                       | Prefer live capture, file hashes, duplicate checks, rate limits                   |
| Faces, number plates, home locations     | Blur before sharing, restrict originals, delete on a set schedule                 |
| Unsafe capture on roads                  | Tell users not to film while driving; use a passenger or fixed mount              |
| Free limits, 8 GB GPU memory, PC offline | One image at a time, job retries, compress and delete files, cap users and frames |
| No filing access                         | Keep assisted filing as the supported route                                       |

Photos linked to people and places can involve personal data. The main obligations under India's [DPDP Rules, such as notice and consent, are due from May 2027](https://www.mondaq.com/india/privacy-protection/1759134/). Build for them from the start and get legal advice before a public launch. Blurred public or complaint copies should also have unneeded metadata removed.

**Decisions for you:**

- [ ] Which city or ward will be the pilot?

- [ ] How many people are building this, and is there a deadline?

- [ ] Is this a college project, a public service or a product?

- [ ] During which hours will the processing PC stay on?

- [ ] Must filing be fully automatic, or is user submission acceptable for version 1?
