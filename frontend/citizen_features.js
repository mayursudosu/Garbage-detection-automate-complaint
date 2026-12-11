/**
 * Citizen-side features & public landing page controller:
 * 1. Public Landing Page interactive demo & navigation
 * 2. Complaint Progress Tracking Timeline (citizen-safe, no internal admin notes)
 * 3. Persistent In-App Notifications
 * 4. Append-only Follow-up Evidence (photos + messages)
 * 5. Cleanup Verification History (with optional after-cleanup photos)
 * 6. Privacy-Safe Nearby Complaints Map & Citizen Support
 */

import {
  PROGRESS_STAGE_LABEL,
  addComplaintFollowup,
  fetchCitizenComplaintEvents,
  fetchCitizenProgressUpdates,
  fetchComplaintFollowups,
  fetchComplaintVerifications,
  fetchNearbyComplaints,
  fetchNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  statusLabel,
  toggleNearbySupport,
} from "./data.js";

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const AMP = "&";
const ESC = { 38: AMP + "amp;", 60: AMP + "lt;", 62: AMP + "gt;", 34: AMP + "quot;", 39: AMP + "#39;" };
function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c.charCodeAt(0)]);
}

function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

const CITIZEN_EVENT_LABELS = {
  complaint_submitted: "Complaint submitted",
  ai_processing_started: "AI analysis started",
  ai_processing_completed: "AI detection completed",
  ai_processing_failed: "AI check encountered an issue",
  ai_processing_requeued: "Re-queued for AI check",
  duplicate_linked: "Matched with an existing nearby report",
  draft_generated: "Complaint letter prepared",
  draft_approved: "You approved the complaint draft",
  draft_edited: "Complaint draft updated",
  complaint_filed: "Filed with local authority",
  email_queued: "Queued for e-mail to ward office",
  email_sent: "Sent to ward office via e-mail",
  email_failed: "Ward e-mail could not be delivered",
  email_skipped: "Ready for manual portal filing",
  citizen_followup: "Follow-up evidence added",
  citizen_acknowledged: "Cleanup verification submitted",
  admin_acknowledged: "Acknowledged by municipal control room",
  admin_progress_update: "Progress update from authorities",
  admin_status_changed: "Status updated by authorities",
  status_changed: "Complaint status updated",
};

const NEARBY_PIN_COLORS = {
  high: "#B83227",
  medium: "#C89B1E",
  low: "#728E6D",
  not_rated: "#8E9790",
};

/* ---------- 1. Public Landing Page Interactive Controls ---------- */

const DEMO_STAGES = [
  {
    title: "1. Photo submitted with a brief note",
    desc: "A citizen opens CleanStreet in their phone browser, snaps up to 4 angles of a roadside garbage pile, and adds a short observation.",
    kv: [
      ["Sample ID", "SAMPLE-2026-01"],
      ["Attachments", "2 site photos"],
      ["Submission", "Mobile browser"],
      ["Status", "Pending AI check"],
    ],
    visual: `
      <div class="comp-mini-card"><strong>New Citizen Submission (Sample)</strong><span>"Overflowing plastic bags beside the corner footpath"</span></div>
      <div class="comp-bottom-row">
        <div class="comp-mini-card"><strong>Photo 1 of 2</strong><span>Wide roadside angle attached</span></div>
        <div class="comp-mini-card"><strong>Photo 2 of 2</strong><span>Close-up pile angle attached</span></div>
      </div>`,
  },
  {
    title: "2. SAM 3 AI detects garbage & ranks priority",
    desc: "CleanStreet's AI worker runs SAM 3 on each photo independently, highlights waste regions, and computes median priority from visible coverage and pile count.",
    kv: [
      ["Model", "SAM 3 Segmentation"],
      ["Detected Piles", "3 distinct regions"],
      ["Priority Band", "Medium Priority"],
      ["Overlay", "Saved per photo"],
    ],
    visual: `
      <div class="comp-scene" style="height:170px;">
        <div class="comp-road-line"></div>
        <div class="comp-mask-primary"><span class="comp-scan"></span><span class="comp-mask-label">Garbage Pile · 0.89</span></div>
        <div class="comp-mask-secondary"><span class="comp-mask-label">Plastic</span></div>
      </div>`,
  },
  {
    title: "3. Exact location identified & ward matched",
    desc: "Browser GPS locks coordinates at capture time (with photo EXIF and manual OpenFreeMap pin fallbacks), then reverse-geocodes the street and checks for duplicates.",
    kv: [
      ["Location Source", "Browser GPS (±12 m)"],
      ["Duplicate Check", "No open duplicate nearby"],
      ["Map Layer", "MapLibre + OpenFreeMap"],
      ["Privacy", "Citizen identity hidden"],
    ],
    visual: `
      <div class="demo-visual demo-map-scene" style="height:170px;margin:0;">
        <div class="demo-gps-ring"></div>
        <div class="demo-pin-marker"></div>
        <div class="demo-map-chip">Sample Street · GPS ±12 m · Ward Matched</div>
      </div>`,
  },
  {
    title: "4. Structured complaint draft prepared",
    desc: "CleanStreet fills a factual complaint template with location, coordinates, priority, and photos — ready for citizen review, PDF export, portal filing, or ward e-mail.",
    kv: [
      ["Draft Type", "Fixed factual template"],
      ["Review Gate", "Citizen approves edits"],
      ["Export", "PDF + Photo bundle"],
      ["Filing", "Portal or Ward E-mail"],
    ],
    visual: `
      <div class="comp-mini-card"><strong>Subject: Roadside garbage complaint — Sample Ward</strong><span>"Roadside garbage observed near Sample Cross Road. Priority: Medium. 2 site photos and GPS link attached for inspection and clearance."</span></div>
      <div class="comp-mini-card"><strong>Status: Draft Approved → Filed</strong><span>Reference logged for tracking</span></div>`,
  },
  {
    title: "5. Progress tracked & cleanup verified",
    desc: "Citizens follow every update in a chronological timeline, receive in-app notifications, add follow-up photos if needed, and confirm cleanup once cleared.",
    kv: [
      ["Timeline", "Chronological & tamper-proof"],
      ["Notifications", "Persistent in-app alerts"],
      ["Verification", "Confirm cleaned or reopen"],
      ["After-Photo", "Optional proof supported"],
    ],
    visual: `
      <div class="demo-track-scene" style="padding:10px 4px;background:transparent;">
        <div class="demo-step done"><span>✓</span> Submitted with photo &amp; GPS</div>
        <div class="demo-step done"><span>✓</span> AI analysed &amp; complaint filed</div>
        <div class="demo-step done"><span>✓</span> Acknowledged by Municipal Control Room</div>
        <div class="demo-step active"><span>●</span> Citizen confirmed area cleaned</div>
      </div>`,
  },
];

export function initLandingPage({ onOpenAuth }) {
  $$("[data-open-auth]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.openAuth === "register" ? "register" : "login";
      onOpenAuth(mode);
    });
  });

  // Sticky navbar elevation on scroll
  const nav = $("#landing-nav");
  window.addEventListener(
    "scroll",
    () => {
      if (nav) nav.classList.toggle("scrolled", window.scrollY > 12);
    },
    { passive: true }
  );

  // Mobile menu toggle on landing navbar
  const navToggle = $("#landing-nav-toggle");
  const navLinks = $("#landing-nav-links");
  navToggle?.addEventListener("click", () => {
    const isOpen = navLinks?.classList.toggle("open");
    navToggle.setAttribute("aria-expanded", String(Boolean(isOpen)));
  });
  navLinks?.querySelectorAll("a, button").forEach((el) => {
    el.addEventListener("click", () => {
      navLinks.classList.remove("open");
      navToggle?.setAttribute("aria-expanded", "false");
    });
  });

  // Interactive 5-step "How It Works" highlight
  $$(".how-step").forEach((step) => {
    step.addEventListener("click", () => {
      $$(".how-step").forEach((s) => s.classList.toggle("active", s === step));
    });
  });

  // Interactive 5-stage Product Demonstration
  let currentStage = 0;
  function renderDemoStage(idx) {
    currentStage = (idx + DEMO_STAGES.length) % DEMO_STAGES.length;
    const st = DEMO_STAGES[currentStage];
    const vis = $("#demo-stage-visual");
    const title = $("#demo-stage-title");
    const desc = $("#demo-stage-desc");
    const kv = $("#demo-stage-kv");
    if (!vis || !title || !desc || !kv) return;

    vis.innerHTML = st.visual;
    title.textContent = st.title;
    desc.textContent = st.desc;
    kv.innerHTML = st.kv
      .map(([k, v]) => `<div class="demo-kv"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`)
      .join("");

    $$(".demo-stage-btn").forEach((btn) => {
      const active = Number(btn.dataset.demoStage) === currentStage;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });
  }

  $$(".demo-stage-btn").forEach((btn) => {
    btn.addEventListener("click", () => renderDemoStage(Number(btn.dataset.demoStage)));
  });
  $("#demo-prev-btn")?.addEventListener("click", () => renderDemoStage(currentStage - 1));
  $("#demo-next-btn")?.addEventListener("click", () => renderDemoStage(currentStage + 1));
  renderDemoStage(0);

  // Subtle scroll-reveal entrance animations (respects reduced motion)
  const revealEls = $$("[data-reveal]");
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("revealed");
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12 }
    );
    revealEls.forEach((el) => io.observe(el));
  } else {
    revealEls.forEach((el) => el.classList.add("revealed"));
  }
}

/* ---------- 2. Notifications Controller ---------- */

let notificationsCache = [];

export async function refreshNotifications({ user, showToast }) {
  const badge = $("#notif-badge");
  if (!user?.id) {
    notificationsCache = [];
    if (badge) badge.hidden = true;
    return;
  }
  try {
    notificationsCache = await fetchNotifications(user.id);
    const unread = notificationsCache.filter((n) => !n.read_at).length;
    if (badge) {
      badge.textContent = unread > 99 ? "99+" : String(unread);
      badge.hidden = unread === 0;
    }
    renderNotificationsList({ user, showToast });
  } catch (err) {
    console.warn("[CleanStreet] Could not refresh notifications:", err?.message || err);
  }
}

function renderNotificationsList({ user, showToast, onOpenTrack }) {
  const listEl = $("#notifications-list");
  if (!listEl) return;

  if (!notificationsCache.length) {
    listEl.innerHTML = `<div class="empty-state">You have no notifications yet. Updates on your complaints will appear here.</div>`;
    return;
  }

  listEl.innerHTML = notificationsCache
    .map(
      (n) => `
      <div class="notif-item${n.read_at ? "" : " unread"}" data-notif-id="${esc(n.id)}" data-complaint-code="${esc(n.complaint_code || "")}">
        <div class="notif-top">
          <span class="badge badge-notif-${esc(n.kind || "status")}">${esc((n.kind || "update").replace("_", " "))}</span>
          <span class="muted small">${esc(fmtTime(n.created_at))}</span>
        </div>
        <strong>${esc(n.title)}</strong>
        <p class="muted small">${esc(n.body)}</p>
      </div>`
    )
    .join("");

  listEl.querySelectorAll(".notif-item").forEach((el) => {
    el.addEventListener("click", async () => {
      const id = el.dataset.notifId;
      const code = el.dataset.complaintCode;
      const item = notificationsCache.find((x) => x.id === id);
      if (item && !item.read_at) {
        item.read_at = new Date().toISOString();
        try {
          await markNotificationRead(id);
        } catch {}
        const unread = notificationsCache.filter((n) => !n.read_at).length;
        const badge = $("#notif-badge");
        if (badge) {
          badge.textContent = String(unread);
          badge.hidden = unread === 0;
        }
        el.classList.remove("unread");
      }
      if (code && onOpenTrack) {
        $("#notifications-modal").hidden = true;
        onOpenTrack(code);
      }
    });
  });
}

export function initNotificationsUI({ getUser, showToast, onOpenTrack }) {
  $("#open-notifications-btn")?.addEventListener("click", async () => {
    $("#notifications-modal").hidden = false;
    const user = getUser();
    if (user?.id) {
      await refreshNotifications({ user, showToast });
      renderNotificationsList({ user, showToast, onOpenTrack });
    } else {
      renderNotificationsList({ user: null, showToast, onOpenTrack });
    }
  });

  // Auto-refresh notifications when returning to the tab and every 30 seconds while signed in
  window.addEventListener("focus", () => {
    const user = getUser();
    if (user?.id) refreshNotifications({ user, showToast });
  });
  setInterval(() => {
    if (document.visibilityState !== "visible") return;
    const user = getUser();
    if (user?.id) refreshNotifications({ user, showToast });
  }, 30_000);

  $("#mark-all-read-btn")?.addEventListener("click", async () => {
    const user = getUser();
    if (!user?.id) return;
    try {
      await markAllNotificationsRead(user.id);
      notificationsCache = notificationsCache.map((n) => ({ ...n, read_at: n.read_at || new Date().toISOString() }));
      const badge = $("#notif-badge");
      if (badge) badge.hidden = true;
      renderNotificationsList({ user, showToast, onOpenTrack });
      showToast("All notifications marked as read.");
    } catch (err) {
      showToast(`Could not update notifications: ${err.message || err}`);
    }
  });
}

/* ---------- 3. Complaint Tracking, Follow-up Evidence & Verification History ---------- */

let activeTrackComplaint = null;
let followupPhotoDataUrls = [];

function createPreviewDataUrl(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const maxDim = 960;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.8));
      };
      img.onerror = () => resolve(null);
      img.src = reader.result;
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

function buildFallbackEventsForPreview(c) {
  const list = [
    {
      event_type: "complaint_submitted",
      actor_label: "You",
      details: { code: c.id },
      created_at: c.createdAt,
    },
  ];
  if (c.processingStatus === "completed" || c.priority !== "not_rated") {
    list.push({
      event_type: "ai_processing_completed",
      actor_label: "CleanStreet AI",
      details: { priority: c.priority },
      created_at: c.updatedAt,
    });
  }
  if (c.acknowledgment) {
    list.push({
      event_type: "citizen_acknowledged",
      actor_label: "You",
      details: { cleaned: c.acknowledgment.cleaned, note: c.acknowledgment.note },
      created_at: c.acknowledgment.at,
    });
  }
  return list;
}

function renderCitizenTimeline(events, progressUpdates = []) {
  // Merge system/lifecycle events with dedicated admin progress updates chronologically.
  // Exclude duplicate raw `admin_progress_update` event rows when rich progress updates exist.
  const hasRichProgress = Array.isArray(progressUpdates) && progressUpdates.length > 0;
  const normalizedEvents = (events || [])
    .filter((ev) => !(hasRichProgress && ev.event_type === "admin_progress_update"))
    .map((ev) => ({
      kind: "event",
      created_at: ev.created_at,
      ev,
    }));

  const normalizedProgress = (progressUpdates || []).map((u) => ({
    kind: "progress",
    created_at: u.created_at,
    u,
  }));

  const merged = [...normalizedEvents, ...normalizedProgress].sort((a, b) => {
    const ta = new Date(a.created_at || 0).getTime() || 0;
    const tb = new Date(b.created_at || 0).getTime() || 0;
    return ta - tb;
  });

  if (!merged.length) {
    return `<p class="muted small">Timeline updates will appear here as your complaint progresses.</p>`;
  }

  const latestProgress = hasRichProgress ? progressUpdates[progressUpdates.length - 1] : null;
  const latestCard = latestProgress
    ? (() => {
        const isCustom = latestProgress.update_type === "custom";
        const stageLbl = latestProgress.standard_status
          ? PROGRESS_STAGE_LABEL[latestProgress.standard_status] || latestProgress.standard_status
          : "";
        const heading = isCustom
          ? latestProgress.custom_title || "Progress Update"
          : stageLbl || "Status Updated";
        return `
          <div class="ct-latest-banner">
            <div class="ct-latest-head">
              <span class="ct-pill ct-pill-latest">Latest Update</span>
              <span class="ct-pill ${isCustom ? "ct-pill-custom" : "ct-pill-standard"}">${isCustom ? "Custom Update" : "Standard Status"}</span>
              ${isCustom && stageLbl ? `<span class="ct-stage-tag">${esc(stageLbl)}</span>` : ""}
              <span class="muted small" style="margin-left:auto;">${esc(fmtTime(latestProgress.created_at))}</span>
            </div>
            <strong>${esc(heading)}</strong>
            <p>${esc(latestProgress.description || "")}</p>
          </div>`;
      })()
    : "";

  const listHtml = merged
    .map((item, idx) => {
      const isLast = idx === merged.length - 1;
      if (item.kind === "progress") {
        const u = item.u;
        const isCustom = u.update_type === "custom";
        const stageLbl = u.standard_status ? PROGRESS_STAGE_LABEL[u.standard_status] || u.standard_status : "";
        const heading = isCustom ? u.custom_title || "Progress Update" : stageLbl || "Status Update";
        const photos = Array.isArray(u.photoUrls) ? u.photoUrls : [];
        return `
          <li class="ct-item ct-item-progress ${isCustom ? "ct-is-custom" : "ct-is-standard"}${isLast ? " ct-is-latest" : ""}">
            <span class="ct-dot ${isCustom ? "ct-dot-custom" : "ct-dot-standard"}" aria-hidden="true"></span>
            <div class="ct-head">
              <span class="ct-pill ${isCustom ? "ct-pill-custom" : "ct-pill-standard"}">${isCustom ? "Custom Update" : "Standard Status"}</span>
              ${isCustom && stageLbl ? `<span class="ct-stage-tag">${esc(stageLbl)}</span>` : ""}
              <strong>${esc(heading)}</strong>
              <span class="ct-actor">${esc(u.admin_label || "Municipal Officer")}</span>
              <span class="ct-time">${esc(fmtTime(u.created_at))}</span>
            </div>
            ${u.description ? `<p class="ct-desc">${esc(u.description)}</p>` : ""}
            ${
              photos.length
                ? `<div class="followup-photos ct-progress-photos">
                    ${photos
                      .map(
                        (url, i) =>
                          `<img src="${esc(url)}" alt="Progress evidence photo ${i + 1}" data-full-photo="${esc(url)}" loading="lazy" />`
                      )
                      .join("")}
                  </div>`
                : ""
            }
          </li>`;
      }

      const ev = item.ev;
      const title = CITIZEN_EVENT_LABELS[ev.event_type] || ev.event_type;
      const d = ev.details || {};
      const notes = [];
      if (d.from_status && d.to_status) notes.push(`${statusLabel(d.from_status)} → ${statusLabel(d.to_status)}`);
      if (d.priority) notes.push(`Priority: ${d.priority}`);
      if (d.channel) notes.push(`Via ${d.channel}`);
      if (d.reference) notes.push(`Ref: ${d.reference}`);
      if (typeof d.cleaned === "boolean") notes.push(d.cleaned ? "Confirmed cleaned" : "Reported garbage remains");
      if (d.photo_count) notes.push(`${d.photo_count} photo${d.photo_count === 1 ? "" : "s"}`);
      if (d.message) notes.push(d.message);
      if (d.note) notes.push(d.note);
      return `
        <li class="ct-item${isLast ? " ct-is-latest" : ""}">
          <span class="ct-dot" aria-hidden="true"></span>
          <div class="ct-head">
            <strong>${esc(title)}</strong>
            <span class="ct-actor">${esc(ev.actor_label || "CleanStreet")}</span>
            <span class="ct-time">${esc(fmtTime(ev.created_at))}</span>
          </div>
          ${notes.length ? `<div class="ct-meta">${notes.map((n) => `<span>${esc(n)}</span>`).join("")}</div>` : ""}
        </li>`;
    })
    .join("");

  return `${latestCard}<ol class="citizen-timeline">${listHtml}</ol>`;
}

function renderFollowupsList(followups) {
  if (!followups.length) {
    return `<p class="muted small">No follow-up evidence added yet. Original complaint photos are never overwritten.</p>`;
  }
  return followups
    .map(
      (f) => `
      <div class="followup-entry">
        <div class="followup-entry-head">
          <strong>Follow-up update</strong>
          <span class="muted small">${esc(fmtTime(f.created_at))}</span>
        </div>
        ${f.message ? `<p>${esc(f.message)}</p>` : ""}
        ${
          f.photoUrls?.length
            ? `<div class="followup-photos">${f.photoUrls.map((u) => `<img src="${esc(u)}" alt="Follow-up photo" loading="lazy" />`).join("")}</div>`
            : ""
        }
      </div>`
    )
    .join("");
}

function renderVerificationsList(verifications) {
  if (!verifications.length) {
    return `<p class="muted small">No cleanup verifications recorded yet.</p>`;
  }
  return verifications
    .map(
      (v) => `
      <div class="followup-entry">
        <div class="followup-entry-head">
          <span class="badge badge-${v.cleaned ? "resolved" : "reopened"}">${v.cleaned ? "Confirmed Cleaned" : "Garbage Still Present"}</span>
          <span class="muted small">${esc(fmtTime(v.created_at))}</span>
        </div>
        ${v.note ? `<p>${esc(v.note)}</p>` : ""}
        ${
          v.photoUrls?.length
            ? `<div class="followup-photos">${v.photoUrls.map((u) => `<img src="${esc(u)}" alt="After-cleanup verification photo" loading="lazy" />`).join("")}</div>`
            : ""
        }
      </div>`
    )
    .join("");
}

export async function openTrackModal({ complaint, user }) {
  if (!complaint) return;
  activeTrackComplaint = complaint;
  followupPhotoDataUrls = [];
  $("#followup-message").value = "";
  $("#followup-photo-input").value = "";
  $("#followup-photo-preview").innerHTML = "";

  $("#track-modal-title").textContent = `Track Complaint — ${complaint.id}`;
  $("#track-modal-summary").innerHTML = `
    <span class="badge badge-${esc(complaint.status)}">${esc(statusLabel(complaint.status))}</span>
    <span class="badge badge-${esc(complaint.priority)}">${complaint.priority === "not_rated" ? "Needs Review" : `${esc(complaint.priority)} priority`}</span>
    <span class="muted small">${esc(complaint.ward || "")} · ${esc(complaint.address || "")}</span>
  `;

  $("#track-timeline-box").innerHTML = `<p class="muted small">Loading progress timeline…</p>`;
  $("#track-followups-box").innerHTML = `<p class="muted small">Loading follow-ups…</p>`;
  $("#track-verifications-box").innerHTML = `<p class="muted small">Loading verification history…</p>`;
  $("#track-modal").hidden = false;

  if (user?.id && complaint.dbId) {
    const [events, progressUpdates, followups, verifications] = await Promise.all([
      fetchCitizenComplaintEvents(complaint.dbId).catch(() => buildFallbackEventsForPreview(complaint)),
      fetchCitizenProgressUpdates(complaint.dbId).catch(() => []),
      fetchComplaintFollowups(complaint.dbId).catch(() => []),
      fetchComplaintVerifications(complaint.dbId).catch(() => []),
    ]);
    $("#track-timeline-box").innerHTML = renderCitizenTimeline(events, progressUpdates);
    $("#track-timeline-box")
      .querySelectorAll("img[data-full-photo]")
      .forEach((img) => img.addEventListener("click", () => window.open(img.dataset.fullPhoto, "_blank", "noopener")));
    $("#track-followups-box").innerHTML = renderFollowupsList(followups);
    $("#track-verifications-box").innerHTML = renderVerificationsList(verifications);
  } else {
    $("#track-timeline-box").innerHTML = renderCitizenTimeline(
      buildFallbackEventsForPreview(complaint),
      complaint.progressUpdates || []
    );
    $("#track-followups-box").innerHTML = renderFollowupsList(complaint.followups || []);
    $("#track-verifications-box").innerHTML = renderVerificationsList(complaint.verifications || []);
  }
}

export function initTrackingAndFollowupUI({ getUser, showToast, onLocalSave }) {
  $("#followup-photo-input")?.addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []).slice(0, 3);
    followupPhotoDataUrls = [];
    for (const file of files) {
      const url = await createPreviewDataUrl(file);
      if (url) followupPhotoDataUrls.push(url);
    }
    $("#followup-photo-preview").innerHTML = followupPhotoDataUrls
      .map((u) => `<img src="${esc(u)}" alt="Follow-up preview" />`)
      .join("");
  });

  $("#followup-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!activeTrackComplaint) return;
    const msg = $("#followup-message").value.trim();
    if (!msg && !followupPhotoDataUrls.length) {
      showToast("Add a follow-up message or at least one photo.");
      return;
    }

    const btn = $("#followup-submit-btn");
    btn.disabled = true;
    btn.textContent = "Saving…";
    const user = getUser();

    try {
      if (user?.id && activeTrackComplaint.dbId) {
        await addComplaintFollowup({
          complaintDbId: activeTrackComplaint.dbId,
          complaintCode: activeTrackComplaint.id,
          userId: user.id,
          message: msg,
          photoDataUrls: followupPhotoDataUrls,
        });
      } else {
        activeTrackComplaint.followups = activeTrackComplaint.followups || [];
        activeTrackComplaint.followups.push({
          message: msg,
          photoUrls: [...followupPhotoDataUrls],
          created_at: new Date().toISOString(),
        });
        onLocalSave?.();
      }
      showToast("Follow-up evidence added without changing your original report.");
      await openTrackModal({ complaint: activeTrackComplaint, user });
    } catch (err) {
      showToast(`Could not add follow-up: ${err.message || err}`);
    } finally {
      btn.disabled = false;
      btn.textContent = "Add Follow-up Evidence";
    }
  });
}

/* ---------- 4. Nearby Complaints Map (Privacy-Safe) ---------- */

let nearbyMap = null;
let nearbyReady = false;
let nearbyFallback = false;
let nearbyList = [];
let nearbySelected = null;
let nearbyFilters = { status: "all", priority: "all" };

function nearbyToGeoJSON(items) {
  return {
    type: "FeatureCollection",
    features: items
      .filter((c) => Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lon)))
      .map((c) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [Number(c.lon), Number(c.lat)] },
        properties: {
          code: c.code,
          color: NEARBY_PIN_COLORS[c.priority] || NEARBY_PIN_COLORS.not_rated,
          radius: c.priority === "high" ? 10 : c.priority === "medium" ? 8.5 : 7.5,
        },
      })),
  };
}

function renderNearbyFallback(items) {
  const container = $("#nearby-map-container");
  if (!container) return;
  container.innerHTML = `<div class="map-mode-pill">Nearby Map Preview (Offline Grid)</div>`;
  const w = 720;
  const h = 400;
  const pad = 54;
  const pts = items.filter((c) => Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lon)));
  const lats = pts.map((c) => Number(c.lat));
  const lons = pts.map((c) => Number(c.lon));
  const minLat = lats.length ? Math.min(...lats) - 0.008 : 12.92;
  const maxLat = lats.length ? Math.max(...lats) + 0.008 : 12.99;
  const minLon = lons.length ? Math.min(...lons) - 0.01 : 77.57;
  const maxLon = lons.length ? Math.max(...lons) + 0.01 : 77.66;
  const proj = (lat, lon) => ({
    x: pad + ((lon - minLon) / (maxLon - minLon || 1)) * (w - pad * 2),
    y: h - pad - ((lat - minLat) / (maxLat - minLat || 1)) * (h - pad * 2),
  });
  const pins = pts
    .map((c) => {
      const { x, y } = proj(Number(c.lat), Number(c.lon));
      const fill = NEARBY_PIN_COLORS[c.priority] || NEARBY_PIN_COLORS.not_rated;
      return `<g class="fallback-pin" data-nearby-code="${esc(c.code)}" transform="translate(${x.toFixed(1)}, ${y.toFixed(1)})">
        <circle r="9" fill="${fill}" stroke="#FFF2B4" stroke-width="2.2" />
        <text y="-13" text-anchor="middle" font-size="10" font-weight="700" fill="#15370D">${esc(c.code)}</text>
      </g>`;
    })
    .join("");

  const wrap = document.createElement("div");
  wrap.style.width = "100%";
  wrap.style.height = "100%";
  wrap.innerHTML = `<svg class="fallback-map-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice">
    <rect width="${w}" height="${h}" fill="#E6EDE1" />${pins}</svg>`;
  wrap.querySelectorAll("[data-nearby-code]").forEach((el) => {
    el.addEventListener("click", () => selectNearbyItem(el.dataset.nearbyCode));
  });
  container.appendChild(wrap);
}

function ensureNearbyMap() {
  const container = $("#nearby-map-container");
  if (!container || nearbyMap || nearbyFallback) return;
  if (typeof window.maplibregl === "undefined") {
    nearbyFallback = true;
    return;
  }
  container.innerHTML = `<div class="map-mode-pill">Live Map · OpenFreeMap</div>`;
  const mapDiv = document.createElement("div");
  mapDiv.style.width = "100%";
  mapDiv.style.height = "100%";
  container.appendChild(mapDiv);

  try {
    nearbyMap = new window.maplibregl.Map({
      container: mapDiv,
      style: "https://tiles.openfreemap.org/styles/liberty",
      center: [77.605, 12.96],
      zoom: 12,
    });
    nearbyMap.addControl(new window.maplibregl.NavigationControl(), "top-right");
    nearbyMap.on("load", () => {
      nearbyReady = true;
      nearbyMap.addSource("nearby-src", {
        type: "geojson",
        data: nearbyToGeoJSON(getFilteredNearby()),
        cluster: true,
        clusterMaxZoom: 14,
        clusterRadius: 44,
      });
      nearbyMap.addLayer({
        id: "nearby-clusters",
        type: "circle",
        source: "nearby-src",
        filter: ["has", "point_count"],
        paint: {
          "circle-color": "#15370D",
          "circle-radius": 18,
          "circle-stroke-color": "#FFF2B4",
          "circle-stroke-width": 2,
        },
      });
      nearbyMap.addLayer({
        id: "nearby-cluster-count",
        type: "symbol",
        source: "nearby-src",
        filter: ["has", "point_count"],
        layout: { "text-field": ["get", "point_count_abbreviated"], "text-size": 12 },
        paint: { "text-color": "#FFF2B4" },
      });
      nearbyMap.addLayer({
        id: "nearby-points",
        type: "circle",
        source: "nearby-src",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-color": ["get", "color"],
          "circle-radius": ["get", "radius"],
          "circle-stroke-color": "#FFFFFF",
          "circle-stroke-width": 2.2,
        },
      });
      nearbyMap.on("click", "nearby-points", (e) => {
        const code = e.features?.[0]?.properties?.code;
        if (code) selectNearbyItem(code);
      });
      nearbyMap.on("mouseenter", "nearby-points", () => (nearbyMap.getCanvas().style.cursor = "pointer"));
      nearbyMap.on("mouseleave", "nearby-points", () => (nearbyMap.getCanvas().style.cursor = ""));
    });
    nearbyMap.on("error", () => {
      if (!nearbyReady && !nearbyFallback) {
        nearbyFallback = true;
        try { nearbyMap.remove(); } catch {}
        nearbyMap = null;
        renderNearbyFallback(getFilteredNearby());
      }
    });
  } catch {
    nearbyFallback = true;
  }
}

function getFilteredNearby() {
  return nearbyList.filter((c) => {
    const sOk = nearbyFilters.status === "all" || c.status === nearbyFilters.status;
    const pOk = nearbyFilters.priority === "all" || c.priority === nearbyFilters.priority;
    return sOk && pOk;
  });
}

let nearbySupportHandler = null;

function selectNearbyItem(code) {
  nearbySelected = nearbyList.find((c) => c.code === code) || null;
  renderNearbyUI();
  if (nearbySelected && nearbyMap && nearbyReady) {
    nearbyMap.flyTo({ center: [Number(nearbySelected.lon), Number(nearbySelected.lat)], zoom: 14.5, duration: 500 });
  }
}

function renderNearbyUI() {
  const filtered = getFilteredNearby();
  if (nearbyFallback) {
    renderNearbyFallback(filtered);
  } else if (nearbyMap && nearbyReady) {
    const src = nearbyMap.getSource("nearby-src");
    if (src) src.setData(nearbyToGeoJSON(filtered));
  }

  const listEl = $("#nearby-list");
  if (listEl) {
    if (!filtered.length) {
      listEl.innerHTML = `<div class="empty-state">No nearby reports match these filters.</div>`;
    } else {
      listEl.innerHTML = filtered
        .map(
          (c) => `
          <div class="picker-item${nearbySelected?.code === c.code ? " active" : ""}" data-select-nearby="${esc(c.code)}">
            <div class="complaint-top">
              <span class="complaint-id">${esc(c.code)}</span>
              <span class="badge badge-${esc(c.priority)}">${c.priority === "not_rated" ? "Needs Review" : esc(c.priority)}</span>
            </div>
            <strong>${esc(c.address || c.ward || "Reported roadside spot")}</strong>
            <span>${esc(c.ward || "Ward pending")} · ${esc(statusLabel(c.status))} · ${Number(c.support_count || 0)} support${Number(c.support_count || 0) === 1 ? "" : "s"}</span>
          </div>`
        )
        .join("");

      listEl.querySelectorAll("[data-select-nearby]").forEach((el) => {
        el.addEventListener("click", () => selectNearbyItem(el.dataset.selectNearby));
      });
    }
  }

  const detailEl = $("#nearby-selected-card");
  if (detailEl) {
    const item = nearbySelected || filtered[0];
    if (!item) {
      detailEl.innerHTML = `<span class="muted">Select a pin on the map to view status and support an existing report.</span>`;
    } else {
      const count = Number(item.support_count || 0);
      detailEl.innerHTML = `
        <div>
          <strong>${esc(item.code)} · ${esc(item.address || item.ward || "Reported location")}</strong>
          <div class="muted">${esc(item.ward || "Pending ward")} · ${esc(statusLabel(item.status))} · ${count} citizen support${count === 1 ? "" : "s"} ${item.is_mine ? "· Your report" : ""}</div>
        </div>
        <div class="badge-group">
          <span class="badge badge-${esc(item.priority)}">${item.priority === "not_rated" ? "Needs Review" : `${esc(item.priority)} priority`}</span>
          <button class="btn ${item.supported_by_me ? "btn-primary" : "btn-ack"} btn-sm" id="nearby-support-btn" type="button">
            ${item.supported_by_me ? "✓ Supported" : "Support Report"} (${count})
          </button>
        </div>`;
      $("#nearby-support-btn")?.addEventListener("click", () => nearbySupportHandler?.(item));
    }
  }
}

export async function loadNearbyPage({ user, fallbackComplaints, showToast }) {
  ensureNearbyMap();
  if (user?.id) {
    try {
      nearbyList = await fetchNearbyComplaints();
    } catch {
      nearbyList = [];
    }
  } else {
    nearbyList = (fallbackComplaints || []).map((c) => ({
      complaint_id: c.id,
      code: c.id,
      ward: c.ward,
      address: c.address,
      lat: c.lat,
      lon: c.lon,
      priority: c.priority,
      status: c.status,
      support_count: c.supportCount || 1,
      supported_by_me: Boolean(c.supportedByMe),
      is_mine: true,
    }));
  }
  nearbySelected = nearbyList[0] || null;
  renderNearbyUI();
  setTimeout(() => nearbyMap?.resize(), 80);

  nearbySupportHandler = async (item) => {
    if (!item) return;
    if (user?.id && item.complaint_id) {
      try {
        const res = await toggleNearbySupport(item.complaint_id);
        item.supported_by_me = Boolean(res?.supported);
        item.support_count = Number(res?.support_count || 0);
        renderNearbyUI();
        showToast(item.supported_by_me ? `You supported ${item.code}.` : `Support removed from ${item.code}.`);
      } catch (err) {
        showToast(`Could not update support: ${err.message || err}`);
      }
    } else {
      item.supported_by_me = !item.supported_by_me;
      item.support_count = Math.max(0, Number(item.support_count || 0) + (item.supported_by_me ? 1 : -1));
      renderNearbyUI();
      showToast(item.supported_by_me ? `Supported ${item.code} (Preview Mode).` : `Support removed.`);
    }
  };
}

export function initNearbyFilters() {
  $("#nearby-filter-status")?.addEventListener("change", (e) => {
    nearbyFilters.status = e.target.value;
    renderNearbyUI();
  });
  $("#nearby-filter-priority")?.addEventListener("change", (e) => {
    nearbyFilters.priority = e.target.value;
    renderNearbyUI();
  });
}
