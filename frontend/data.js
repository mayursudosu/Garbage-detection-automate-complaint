const STORAGE_KEY = "cleanstreet_complaints_v1";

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
