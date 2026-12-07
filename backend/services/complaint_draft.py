"""Builds a complaint draft from the AI result using a fixed template.

No LLM is used on purpose: every sentence comes from a known field, so the
draft can never invent details. Unknown fields are left out, not guessed.
A person reviews and approves the draft before it is filed anywhere.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

IST = timezone(timedelta(hours=5, minutes=30))

CATEGORY = "Garbage dump / uncleared roadside waste"

PRIORITY_TEXT = {
    "high": "High: a large pile or many piles covering a big part of the frame",
    "medium": "Medium: a noticeable pile or several scattered piles",
    "low": "Low: a small amount of litter",
    "not_rated": "Not rated automatically",
}


def _format_time(iso: str | None) -> str | None:
    if not iso:
        return None
    try:
        dt = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(IST).strftime("%d %b %Y, %I:%M %p IST")


def _waste_types(detections: list[dict[str, Any]]) -> list[str]:
    seen: list[str] = []
    for det in detections:
        for label in [det.get("label"), *(det.get("matched_labels") or [])]:
            if label and label not in seen:
                seen.append(label)
    return seen


def build_complaint_draft(
    result: dict[str, Any],
    complaint: dict[str, Any],
    address: dict[str, Any] | None = None,
    ward_info: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Return a draft dict, or None if the result is not reportable garbage.

    ``result``     the worker's result.json dict
    ``complaint``  the complaints DB row (code, title, created_at, ...)
    ``address``    output of geocoding.reverse_geocode, or None
    ``ward_info``  output of WardLookup.lookup, or None
    """
    if not result.get("reportable_garbage"):
        return None

    loc = result.get("location") or {}
    lat, lon = loc.get("lat"), loc.get("lon")
    detections = result.get("detections") or []
    priority = result.get("overall_priority", "not_rated")
    ward = (ward_info or {}).get("ward")

    review_reasons: list[str] = []
    if result.get("needs_review"):
        review_reasons.append("AI result flagged for review (low confidence or near a priority boundary).")
    if ward_info and ward_info.get("near_boundary"):
        review_reasons.append("GPS accuracy circle crosses a ward boundary; confirm the ward.")
    if ward_info is not None and not ward:
        review_reasons.append("Location is outside the known ward boundaries.")
    if not address:
        review_reasons.append("Street address could not be looked up; add it manually.")

    observed_at = _format_time(loc.get("captured_at") or complaint.get("created_at"))
    maps_link = f"https://www.google.com/maps?q={lat:.6f},{lon:.6f}" if lat is not None and lon is not None else None
    accuracy = loc.get("accuracy_m")
    waste = _waste_types(detections)
    note = (complaint.get("title") or "").strip()
    if note == "Roadside garbage reported via photo":
        note = ""

    photo_paths = [p for p in (complaint.get("photo_paths") or []) if p]
    if not photo_paths and complaint.get("photo_path"):
        photo_paths = [complaint["photo_path"]]

    fields: dict[str, Any] = {
        "reference": complaint.get("code") or result.get("job_id"),
        "category": CATEGORY,
        "observed_at": observed_at,
        "address": (address or {}).get("display_name"),
        "landmark_road": (address or {}).get("road"),
        "area": (address or {}).get("suburb") or (address or {}).get("neighbourhood"),
        "city": (address or {}).get("city"),
        "postcode": (address or {}).get("postcode"),
        "ward_name": ward.get("name") if ward else None,
        "ward_number": ward.get("number") if ward else None,
        "latitude": lat,
        "longitude": lon,
        "gps_accuracy_m": accuracy,
        "location_source": loc.get("source"),
        "maps_link": maps_link,
        "priority": priority,
        "pile_count": result.get("pile_count", len(detections)),
        "waste_types": waste,
        "coverage_percent": round(100 * (result.get("metrics") or {}).get("union_area_ratio", 0), 1),
        "citizen_note": note or None,
        "photo_path": photo_paths[0] if photo_paths else None,
        "photo_paths": photo_paths,
        "photo_count": len(photo_paths),
        "overlay_path": result.get("overlay_remote_path"),
    }

    subject_place = fields["area"] or fields["landmark_road"] or fields["ward_name"] or "reported location"
    subject = f"Uncleared roadside garbage at {subject_place} [{fields['reference']}]"

    lines = ["To the concerned Health / Solid Waste Management Officer,", ""]
    lines.append(
        "I would like to report uncleared roadside garbage at the location below. "
        "Please arrange for it to be inspected and cleared."
    )
    lines.append("")
    lines.append(f"Reference: {fields['reference']}")
    lines.append(f"Category: {CATEGORY}")
    if observed_at:
        lines.append(f"Observed on: {observed_at}")
    if fields["address"]:
        lines.append(f"Address: {fields['address']}")
    if fields["ward_name"]:
        ward_label = fields["ward_name"]
        if fields["ward_number"] is not None:
            ward_label = f"{fields['ward_number']} - {ward_label}"
        lines.append(f"Ward: {ward_label}")
    if lat is not None and lon is not None:
        coord = f"GPS: {lat:.6f}, {lon:.6f}"
        if accuracy:
            coord += f" (accuracy about {round(accuracy)} m)"
        lines.append(coord)
        lines.append(f"Map: {maps_link}")
    lines.append(f"Priority: {PRIORITY_TEXT.get(priority, priority)}")
    pile_word = "pile" if fields["pile_count"] == 1 else "piles"
    detail = f"Detected: {fields['pile_count']} {pile_word}"
    if waste:
        detail += f" ({', '.join(waste[:5])})"
    lines.append(detail)
    if fields["citizen_note"]:
        lines.append(f"Citizen's note: {fields['citizen_note']}")
    lines.append("")
    if len(photo_paths) > 1:
        lines.append(f"{len(photo_paths)} photos of the site are attached.")
    else:
        lines.append("A photo of the site is attached.")
    lines.append("")
    lines.append("Thank you.")

    return {
        "version": 1,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "needs_review": bool(review_reasons),
        "review_reasons": review_reasons,
        "subject": subject,
        "body": "\n".join(lines),
        "fields": fields,
    }
