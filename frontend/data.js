import { getSupabaseClient } from "./auth.js";

const STORAGE_KEY = "cleanstreet_complaints_v1";
const STORAGE_BUCKET = "complaint-photo";

export const INITIAL_COMPLAINTS = [
  {
    id: "CMP-2026-104",
    title: "Large roadside garbage dump near bus shelter",
    ward: "Ward 112 — Indiranagar",
    address: "100 Feet Road, near ESI Hospital Bus Stop",
    lat: 12.9784,
    lon: 77.6408,
    accuracy_m: 12,
    priority: "high",
    volumeBand: "> 1 m³ (High)",
    status: "awaiting_ack",
    createdAt: "2026-11-26 09:15",
    updatedAt: "2026-11-28 11:20",
    authorityNote: "Municipal crew marked this spot cleared. Please confirm.",
    acknowledgment: null,
  },
  {
    id: "CMP-2026-103",
    title: "Scattered plastic bags & food waste along footpath",
    ward: "Ward 151 — Koramangala",
    address: "80 Feet Road, opposite Sony World Signal",
    lat: 12.9352,
    lon: 77.6245,
    accuracy_m: 18,
    priority: "medium",
    volumeBand: "0.25 – 1 m³ (Medium)",
    status: "ongoing",
    createdAt: "2026-11-27 17:40",
    updatedAt: "2026-11-28 08:30",
    authorityNote: "Assigned to Ward 151 sanitation vehicle.",
    acknowledgment: null,
  },
  {
    id: "CMP-2026-102",
    title: "Overflowing corner bin and dry litter pile",
    ward: "Ward 111 — Shanthinagar",
    address: "Double Road, beside Public Park Gate 2",
    lat: 12.9569,
    lon: 77.5937,
    accuracy_m: 9,
    priority: "low",
    volumeBand: "< 0.25 m³ (Low)",
    status: "reopened",
    createdAt: "2026-11-24 08:10",
    updatedAt: "2026-11-27 19:05",
    authorityNote: "Re-flagged by citizen: garbage was still present.",
    acknowledgment: {
      cleaned: false,
      note: "Only top bags were removed; pile is still on the sidewalk.",
      at: "2026-11-27 19:05",
    },
  },
  {
    id: "CMP-2026-098",
    title: "Roadside construction & household trash mound",
    ward: "Ward 112 — Indiranagar",
    address: "12th Main, HAL 2nd Stage",
    lat: 12.9711,
    lon: 77.6382,
    accuracy_m: 14,
    priority: "high",
    volumeBand: "> 1 m³ (High)",
    status: "resolved",
    createdAt: "2026-11-18 10:25",
    updatedAt: "2026-11-20 16:00",
    authorityNote: "Cleared by BBMP tipper truck.",
    acknowledgment: {
      cleaned: true,
      note: "Spot is completely clean now.",
      at: "2026-11-20 16:00",
    },
  },
  {
    id: "CMP-2026-091",
    title: "Dumped cardboard and market waste",
    ward: "Ward 110 — Sampangiram Nagar",
    address: "Mission Road, near Subbaiah Circle",
    lat: 12.9661,
    lon: 77.5892,
    accuracy_m: 22,
    priority: "medium",
    volumeBand: "0.25 – 1 m³ (Medium)",
    status: "resolved",
    createdAt: "2026-11-12 07:50",
    updatedAt: "2026-11-14 12:15",
    authorityNote: "Cleared during morning sweep.",
    acknowledgment: {
      cleaned: true,
      note: "Verified clean on morning walk.",
      at: "2026-11-14 12:15",
    },
  },
  {
    id: "CMP-2026-087",
    title: "Small trash pile near transformer",
    ward: "Ward 151 — Koramangala",
    address: "4th Block, 7th Cross",
    lat: 12.9318,
    lon: 77.6291,
    accuracy_m: 28,
    priority: "low",
    volumeBand: "< 0.25 m³ (Low)",
    status: "closed_unverified",
    createdAt: "2026-11-05 14:10",
    updatedAt: "2026-11-09 09:00",
    authorityNote: "Merged with an earlier open complaint within 30 m.",
    acknowledgment: null,
  },
];

export const ONGOING_STATUSES = new Set(["ongoing", "awaiting_ack", "reopened"]);

export function loadComplaints() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(INITIAL_COMPLAINTS);
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : structuredClone(INITIAL_COMPLAINTS);
  } catch {
    return structuredClone(INITIAL_COMPLAINTS);
  }
}

export function saveComplaints(list) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors in restricted browsing modes
  }
}

export function resetComplaints() {
  const fresh = structuredClone(INITIAL_COMPLAINTS);
  saveComplaints(fresh);
  return fresh;
}

export function statusLabel(status) {
  switch (status) {
    case "awaiting_ack":
      return "Awaiting Your Check";
    case "ongoing":
      return "Ongoing";
    case "reopened":
      return "Not Cleaned — Reopened";
    case "resolved":
      return "Cleaned & Verified";
    case "closed_unverified":
      return "Closed (Merged)";
    default:
      return status;
  }
}

function formatIsoToDisplay(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function dataUrlToBlob(dataUrl) {
  const [header, b64] = dataUrl.split(",");
  const mime = header.match(/:(.*?);/)?.[1] || "image/jpeg";
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

function photoPathsOf(row) {
  const list = Array.isArray(row.photo_paths) ? row.photo_paths.filter(Boolean) : [];
  if (list.length) return list;
  return row.photo_path ? [row.photo_path] : [];
}

function mapRowToComplaint(row, urlMap = {}) {
  const photoPaths = photoPathsOf(row);
  const photoDataUrls = photoPaths.map((p) => urlMap[p]).filter(Boolean);
  return {
    id: row.code || row.id,
    dbId: row.id,
    title: row.title,
    ward: row.ward,
    address: row.address,
    lat: row.lat,
    lon: row.lon,
    accuracy_m: row.accuracy_m,
    location: row.location || {},
    photoPath: photoPaths[0] || null,
    photoPaths,
    photoDataUrl: photoDataUrls[0] || null,
    photoDataUrls,
    priority: row.priority || "not_rated",
    volumeBand: row.volume_band || "Pending AI Check",
    status: row.status || "ongoing",
    processingStatus: row.processing_status || "pending",
    createdAt: formatIsoToDisplay(row.created_at),
    updatedAt: formatIsoToDisplay(row.updated_at),
    authorityNote: row.authority_note || "",
    acknowledgment: row.acknowledgment || null,
    draft: row.complaint_draft || null,
    draftStatus: row.draft_status || "none",
    duplicateOf: row.duplicate_of || null,
    duplicateOfCode: row.duplicate_of_code || null,
    duplicateDistanceM: row.duplicate_distance_m ?? null,
    email: {
      status: row.email_status || "none",
      to: row.email_to || null,
      intendedTo: row.email_intended_to || null,
      sentAt: row.email_sent_at ? formatIsoToDisplay(row.email_sent_at) : null,
      testMode: Boolean(row.email_test_mode),
      error: row.email_error || null,
    },
  };
}

export async function fetchUserComplaints(userId) {
  const sb = getSupabaseClient();
  if (!sb || !userId) return null;

  const { data, error } = await sb
    .from("complaints")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });

  if (error) throw error;

  const rows = data || [];
  const paths = [...new Set(rows.flatMap((r) => photoPathsOf(r)))];
  const urlMap = {};
  if (paths.length) {
    const { data: signed } = await sb.storage.from(STORAGE_BUCKET).createSignedUrls(paths, 3600);
    if (Array.isArray(signed)) {
      signed.forEach((entry) => {
        if (entry?.path && entry?.signedUrl) urlMap[entry.path] = entry.signedUrl;
      });
    }
  }

  return rows.map((r) => mapRowToComplaint(r, urlMap));
}

export async function createRemoteComplaint({ userId, note, loc, photoDataUrls, photoDataUrl }) {
  const sb = getSupabaseClient();
  if (!sb || !userId) throw new Error("Supabase session required.");

  const dataUrls = Array.isArray(photoDataUrls) && photoDataUrls.length
    ? photoDataUrls
    : photoDataUrl
    ? [photoDataUrl]
    : [];
  if (!dataUrls.length) throw new Error("At least one photo is required.");

  const code = `CMP-${new Date().getFullYear()}-${String(Date.now()).slice(-5)}`;
  const photoPaths = dataUrls.map((_, index) => `${userId}/${code}/${index}.jpg`);

  for (let i = 0; i < dataUrls.length; i++) {
    const blob = dataUrlToBlob(dataUrls[i]);
    const { error: uploadErr } = await sb.storage
      .from(STORAGE_BUCKET)
      .upload(photoPaths[i], blob, { contentType: "image/jpeg", upsert: true });
    if (uploadErr) throw uploadErr;
  }

  const payload = {
    code,
    user_id: userId,
    title: note || "Roadside garbage reported via photo",
    ward: "Pending Ward Lookup",
    address: loc.place_label || `GPS ${loc.lat.toFixed(5)}, ${loc.lon.toFixed(5)}`,
    lat: loc.lat,
    lon: loc.lon,
    accuracy_m: loc.accuracy_m,
    location: loc,
    photo_path: photoPaths[0],
    photo_paths: photoPaths,
    priority: "not_rated",
    volume_band: "Pending SAM 3 check",
    status: "ongoing",
    authority_note: "Uploaded. Waiting for SAM 3 AI worker.",
    browser_gps: loc.source === "browser_gps" ? loc : null,
    manual_pin: loc.source === "manual_pin" ? loc : null,
    processing_status: "pending",
  };

  const { data, error } = await sb.from("complaints").insert(payload).select().single();
  if (error) throw error;

  const { data: signed } = await sb.storage
    .from(STORAGE_BUCKET)
    .createSignedUrls(photoPaths, 3600);
  const urlMap = {};
  (Array.isArray(signed) ? signed : []).forEach((entry) => {
    if (entry?.path && entry?.signedUrl) urlMap[entry.path] = entry.signedUrl;
  });

  return mapRowToComplaint(data, urlMap);
}

export async function updateRemoteComplaintAck(dbId, { status, authorityNote, acknowledgment }) {
  const sb = getSupabaseClient();
  if (!sb || !dbId) return;

  const { error } = await sb
    .from("complaints")
    .update({
      status,
      authority_note: authorityNote,
      acknowledgment,
    })
    .eq("id", dbId);

  if (error) throw error;
}

export async function updateRemoteComplaintDraft(dbId, { draft, draftStatus, address, ward }) {
  const sb = getSupabaseClient();
  if (!sb || !dbId) return;

  const update = { complaint_draft: draft, draft_status: draftStatus };
  if (address) update.address = address;
  if (ward) update.ward = ward;

  const { error } = await sb.from("complaints").update(update).eq("id", dbId);
  if (error) throw error;
}

export async function getSignedStorageUrl(path, expiresSec = 3600) {
  const sb = getSupabaseClient();
  if (!sb || !path) return null;
  const { data, error } = await sb.storage.from(STORAGE_BUCKET).createSignedUrl(path, expiresSec);
  return error ? null : data?.signedUrl || null;
}

export async function getSignedStorageUrlMap(paths, expiresSec = 3600) {
  const sb = getSupabaseClient();
  const clean = [...new Set((paths || []).filter(Boolean))];
  if (!sb || !clean.length) return {};
  const { data } = await sb.storage.from(STORAGE_BUCKET).createSignedUrls(clean, expiresSec);
  const map = {};
  (Array.isArray(data) ? data : []).forEach((entry) => {
    if (entry?.path && entry?.signedUrl) map[entry.path] = entry.signedUrl;
  });
  return map;
}

/* ---------- Citizen Feature APIs (Tracking, Notifications, Follow-ups, Verification, Nearby) ---------- */

export async function fetchCitizenComplaintEvents(complaintDbId) {
  const sb = getSupabaseClient();
  if (!sb || !complaintDbId) return [];
  const { data, error } = await sb.rpc("citizen_list_complaint_events", {
    p_complaint_id: complaintDbId,
  });
  if (error) throw error;
  return data || [];
}

export async function fetchNotifications(userId) {
  const sb = getSupabaseClient();
  if (!sb || !userId) return [];
  const { data, error } = await sb
    .from("citizen_notifications")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  return data || [];
}

export async function markNotificationRead(notificationId) {
  const sb = getSupabaseClient();
  if (!sb || !notificationId) return;
  const { error } = await sb
    .from("citizen_notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("id", notificationId);
  if (error) throw error;
}

export async function markAllNotificationsRead(userId) {
  const sb = getSupabaseClient();
  if (!sb || !userId) return;
  const { error } = await sb
    .from("citizen_notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("user_id", userId)
    .is("read_at", null);
  if (error) throw error;
}

async function uploadCitizenPhotos(userId, folderPrefix, photoDataUrls) {
  const sb = getSupabaseClient();
  const paths = [];
  const stamp = Date.now();
  for (let i = 0; i < (photoDataUrls || []).length; i++) {
    const remotePath = `${userId}/${folderPrefix}/${stamp}_${i}.jpg`;
    const blob = dataUrlToBlob(photoDataUrls[i]);
    const { error } = await sb.storage
      .from(STORAGE_BUCKET)
      .upload(remotePath, blob, { contentType: "image/jpeg", upsert: true });
    if (error) throw error;
    paths.push(remotePath);
  }
  return paths;
}

export async function fetchComplaintFollowups(complaintDbId) {
  const sb = getSupabaseClient();
  if (!sb || !complaintDbId) return [];
  const { data, error } = await sb
    .from("complaint_followups")
    .select("*")
    .eq("complaint_id", complaintDbId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  const rows = data || [];
  const allPaths = rows.flatMap((r) => (Array.isArray(r.photo_paths) ? r.photo_paths : []));
  const urlMap = await getSignedStorageUrlMap(allPaths);
  return rows.map((r) => ({
    ...r,
    photoUrls: (Array.isArray(r.photo_paths) ? r.photo_paths : []).map((p) => urlMap[p]).filter(Boolean),
  }));
}

export async function addComplaintFollowup({ complaintDbId, complaintCode, userId, message, photoDataUrls = [] }) {
  const sb = getSupabaseClient();
  if (!sb || !complaintDbId || !userId) throw new Error("Sign in required.");
  const photoPaths = await uploadCitizenPhotos(userId, `${complaintCode || complaintDbId}/followups`, photoDataUrls);
  const { data, error } = await sb
    .from("complaint_followups")
    .insert({
      complaint_id: complaintDbId,
      user_id: userId,
      message: (message || "").trim(),
      photo_paths: photoPaths,
    })
    .select()
    .single();
  if (error) throw error;
  const urlMap = await getSignedStorageUrlMap(photoPaths);
  return {
    ...data,
    photoUrls: photoPaths.map((p) => urlMap[p]).filter(Boolean),
  };
}

export async function fetchComplaintVerifications(complaintDbId) {
  const sb = getSupabaseClient();
  if (!sb || !complaintDbId) return [];
  const { data, error } = await sb
    .from("complaint_verifications")
    .select("*")
    .eq("complaint_id", complaintDbId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  const rows = data || [];
  const allPaths = rows.flatMap((r) => (Array.isArray(r.photo_paths) ? r.photo_paths : []));
  const urlMap = await getSignedStorageUrlMap(allPaths);
  return rows.map((r) => ({
    ...r,
    photoUrls: (Array.isArray(r.photo_paths) ? r.photo_paths : []).map((p) => urlMap[p]).filter(Boolean),
  }));
}

export async function addComplaintVerification({ complaintDbId, complaintCode, userId, cleaned, note, photoDataUrls = [] }) {
  const sb = getSupabaseClient();
  if (!sb || !complaintDbId || !userId) throw new Error("Sign in required.");
  const photoPaths = await uploadCitizenPhotos(userId, `${complaintCode || complaintDbId}/verifications`, photoDataUrls);
  const { data, error } = await sb
    .from("complaint_verifications")
    .insert({
      complaint_id: complaintDbId,
      user_id: userId,
      cleaned: Boolean(cleaned),
      note: (note || "").trim(),
      photo_paths: photoPaths,
    })
    .select()
    .single();
  if (error) throw error;
  const urlMap = await getSignedStorageUrlMap(photoPaths);
  return {
    ...data,
    photoUrls: photoPaths.map((p) => urlMap[p]).filter(Boolean),
  };
}

export async function fetchNearbyComplaints(lat = null, lon = null, radiusKm = 25) {
  const sb = getSupabaseClient();
  if (!sb) return [];
  const { data, error } = await sb.rpc("list_nearby_complaints", {
    p_lat: lat,
    p_lon: lon,
    p_radius_km: radiusKm,
  });
  if (error) throw error;
  return data || [];
}

export async function toggleNearbySupport(complaintDbId) {
  const sb = getSupabaseClient();
  if (!sb || !complaintDbId) throw new Error("Sign in required.");
  const { data, error } = await sb.rpc("toggle_complaint_support", {
    p_complaint_id: complaintDbId,
  });
  if (error) throw error;
  return data;
}

export const PROGRESS_STAGE_LABEL = {
  submitted: "Submitted",
  under_review: "Under Review",
  acknowledged: "Acknowledged",
  forwarded_to_department: "Forwarded to Department",
  action_initiated: "Action Initiated",
  cleanup_in_progress: "Cleanup in Progress",
  resolved: "Resolved",
  reopened: "Reopened",
};

export async function fetchCitizenProgressUpdates(complaintDbId) {
  const sb = getSupabaseClient();
  if (!sb || !complaintDbId) return [];
  const { data, error } = await sb.rpc("citizen_list_progress_updates", {
    p_complaint_id: complaintDbId,
  });
  if (error) throw error;
  const rows = data || [];
  const allPaths = rows.flatMap((r) => (Array.isArray(r.photo_paths) ? r.photo_paths : []));
  const urlMap = await getSignedStorageUrlMap(allPaths);
  return rows.map((r) => ({
    ...r,
    photoUrls: (Array.isArray(r.photo_paths) ? r.photo_paths : []).map((p) => urlMap[p]).filter(Boolean),
  }));
}
