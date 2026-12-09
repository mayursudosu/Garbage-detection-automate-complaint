import {
  addComplaintVerification,
  createRemoteComplaint,
  fetchUserComplaints,
  loadComplaints,
  saveComplaints,
  resetComplaints,
  ONGOING_STATUSES,
  statusLabel,
  updateRemoteComplaintAck,
  updateRemoteComplaintDraft,
  getSignedStorageUrl,
} from "./data.js";
import {
  initLandingPage,
  initNearbyFilters,
  initNotificationsUI,
  initTrackingAndFollowupUI,
  loadNearbyPage,
  openTrackModal,
  refreshNotifications,
} from "./citizen_features.js";
import { ComplaintMapView, LocationPickerMap } from "./map.js";
import { FILING_CHANNELS } from "./config.js";
import {
  BrowserLocationWatcher,
  extractExifGpsFromFile,
  locationSourceLabel,
  searchNearbyLocations,
  validateBrowserFix,
} from "./location.js";
import {
  getActiveSession,
  isAuthReady,
  loginWithPassword,
  logoutUser,
  registerWithEmail,
  resendRegistrationOtp,
  sendPasswordReset,
  subscribeAuthChanges,
  updateUserPassword,
  validatePasswordStrength,
  verifyRegistrationOtp,
} from "./auth.js";

const PAGE_META = {
  dashboard: {
    title: "Dashboard",
    subtitle: "Overview of your registered complaints, cleanup checks, and locations.",
  },
  ongoing: {
    title: "Ongoing Complaints",
    subtitle: "Review active complaints and confirm if the garbage is actually cleaned.",
  },
  history: {
    title: "Complaints History",
    subtitle: "Past complaints that were cleaned, verified, or closed.",
  },
  map: {
    title: "My Map",
    subtitle: "Explore your registered garbage locations and GPS accuracy details.",
  },
  nearby: {
    title: "Nearby Reports",
    subtitle: "See reported roadside garbage in your area and support existing reports.",
  },
};

const state = {
  complaints: loadComplaints(),
  activePage: "dashboard",
  selectedId: null,
  ongoingPriorityFilter: "all",
  historyStatusFilter: "all",
  historySearch: "",
  ackTargetId: null,
  draftTargetId: null,
};

state.selectedId = state.complaints[0]?.id ?? null;

// Map instances
let dashboardMap = null;
let fullMap = null;

// DOM helpers
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    toast.hidden = true;
  }, 3000);
}

function getOngoing() {
  return state.complaints.filter((c) => ONGOING_STATUSES.has(c.status));
}

function getHistory() {
  return state.complaints.filter((c) => !ONGOING_STATUSES.has(c.status));
}

function formatNow() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function navigate(page) {
  if (!PAGE_META[page]) page = "dashboard";
  state.activePage = page;
  if (window.location.hash !== `#${page}`) {
    history.replaceState(null, "", `#${page}`);
  }

  $$(".page").forEach((el) => el.classList.toggle("active", el.id === `page-${page}`));
  $$(".nav-item").forEach((el) => el.classList.toggle("active", el.dataset.page === page));

  $("#page-title").textContent = PAGE_META[page].title;
  $("#page-subtitle").textContent = PAGE_META[page].subtitle;

  closeMobileNav();

  if (page === "dashboard") dashboardMap?.resize();
  if (page === "map") fullMap?.resize();
  if (page === "nearby") {
    loadNearbyPage({
      user: authState.session?.user || null,
      fallbackComplaints: state.complaints,
      showToast,
    });
  }
}

function closeMobileNav() {
  $("#sidebar").classList.remove("open");
  $("#sidebar-backdrop").classList.remove("open");
}

function selectComplaint(id, jumpToMap = false) {
  state.selectedId = id;
  renderAll();
  dashboardMap?.focus(id);
  fullMap?.focus(id);
  if (jumpToMap) {
    navigate("map");
    setTimeout(() => fullMap?.focus(id), 80);
  }
}

let ackPhotoDataUrls = [];

function openAckModal(id) {
  const item = state.complaints.find((c) => c.id === id);
  if (!item) return;
  state.ackTargetId = id;
  ackPhotoDataUrls = [];
  $("#ack-modal-title").textContent = `Verify Area Cleanup — ${item.id}`;
  $("#ack-modal-desc").textContent = `${item.title} (${item.ward}). Has the garbage actually been cleaned in this area?`;
  $("#ack-note").value = "";
  if ($("#ack-photo-input")) $("#ack-photo-input").value = "";
  if ($("#ack-photo-preview")) $("#ack-photo-preview").innerHTML = "";
  const yesRadio = document.querySelector('input[name="ack-status"][value="cleaned"]');
  if (yesRadio) yesRadio.checked = true;
  $("#ack-modal").hidden = false;
}

async function submitAck() {
  const item = state.complaints.find((c) => c.id === state.ackTargetId);
  if (!item) return;

  const choice = document.querySelector('input[name="ack-status"]:checked')?.value || "cleaned";
  const note = $("#ack-note").value.trim();
  const now = formatNow();
  const isCleaned = choice === "cleaned";

  if (isCleaned) {
    item.status = "resolved";
    item.updatedAt = now;
    item.acknowledgment = {
      cleaned: true,
      note: note || "Confirmed cleaned by citizen.",
      at: now,
    };
  } else {
    item.status = "reopened";
    item.updatedAt = now;
    item.authorityNote = "Citizen reported garbage is still present — re-check requested.";
    item.acknowledgment = {
      cleaned: false,
      note: note || "Garbage is still in the area.",
      at: now,
    };
  }

  if (authState.session?.user && item.dbId) {
    setBusy("#ack-submit-btn", true, "Saving…", "Submit Verification");
    try {
      await updateRemoteComplaintAck(item.dbId, {
        status: item.status,
        authorityNote: item.authorityNote,
        acknowledgment: item.acknowledgment,
      });
      await addComplaintVerification({
        complaintDbId: item.dbId,
        complaintCode: item.id,
        userId: authState.session.user.id,
        cleaned: isCleaned,
        note: item.acknowledgment.note,
        photoDataUrls: ackPhotoDataUrls,
      }).catch(() => {});
    } catch (err) {
      setBusy("#ack-submit-btn", false, "Saving…", "Submit Verification");
      showToast(`Failed to save verification: ${err.message || err}`);
      return;
    }
    setBusy("#ack-submit-btn", false, "Saving…", "Submit Verification");
  } else {
    item.verifications = item.verifications || [];
    item.verifications.unshift({
      cleaned: isCleaned,
      note: item.acknowledgment.note,
      photoUrls: [...ackPhotoDataUrls],
      created_at: new Date().toISOString(),
    });
    saveComplaints(state.complaints);
  }

  showToast(
    isCleaned
      ? `${item.id} marked as Cleaned & Verified and moved to History.`
      : `${item.id} reopened as Not Cleaned. Verification history preserved.`
  );

  ackPhotoDataUrls = [];
  $("#ack-modal").hidden = true;
  state.ackTargetId = null;
  renderAll();
}

function complaintPhotoUrls(c) {
  if (Array.isArray(c.photoDataUrls) && c.photoDataUrls.length) return c.photoDataUrls;
  return c.photoDataUrl ? [c.photoDataUrl] : [];
}
// ---------- Complaint draft review ----------

const DRAFT_STATUS_LABEL = {
  draft: "Draft · needs your review",
  approved: "Approved · ready to file",
  filed: "Filed",
};

// One line describing the automatic e-mail to the authority.
function emailStatusText(c) {
  const e = c.email || { status: "none" };
  switch (e.status) {
    case "queued":
    case "sending":
      return "Queued: it will be e-mailed to the ward office automatically in a moment.";
    case "sent":
      return e.testMode
        ? `Test e-mail sent ${e.sentAt || ""} (test mode, not sent to the authority; would go to ${e.intendedTo || "the ward office"}).`
        : `E-mailed to ${e.to} on ${e.sentAt}.`;
    case "failed":
      return `Automatic e-mail failed: ${e.error || "unknown error"}. Approve again to retry, or file it manually below.`;
    case "skipped":
      return `Not e-mailed: ${e.error || "no authority address is configured for this ward"}. File it manually below.`;
    default:
      return c.draftStatus === "draft"
        ? "This draft was flagged for review. It will be e-mailed to the ward office once you approve it."
        : "";
  }
}

function draftWardDefault(c) {
  if (c.draft?.edited?.ward) return c.draft.edited.ward;
  if (c.ward && c.ward !== "Pending Ward Lookup") return c.ward;
  return "";
}

// Replace "Label: ..." in the complaint text, or insert it before the GPS/Priority line.
function setBodyLine(body, label, value) {
  const lines = body.split("\n");
  const idx = lines.findIndex((l) => l.startsWith(`${label}: `));
  if (!value) {
    if (idx >= 0) lines.splice(idx, 1);
    return lines.join("\n");
  }
  const line = `${label}: ${value}`;
  if (idx >= 0) {
    lines[idx] = line;
  } else {
    let at = lines.findIndex((l) => l.startsWith("GPS: "));
    if (at < 0) at = lines.findIndex((l) => l.startsWith("Priority: "));
    if (at < 0) at = lines.length;
    lines.splice(at, 0, line);
  }
  return lines.join("\n");
}

async function openDraftModal(id) {
  const c = state.complaints.find((x) => x.id === id);
  if (!c?.draft) return;
  state.draftTargetId = id;
  const d = c.draft;
  const status = c.draftStatus === "none" ? "draft" : c.draftStatus;
  const locked = status === "filed";

  $("#draft-modal-title").textContent = `Review Complaint Draft · ${c.id}`;
  const badge = $("#draft-status-badge");
  badge.className = `badge badge-draft-${status}`;
  badge.textContent = DRAFT_STATUS_LABEL[status] || status;
  $("#draft-meta").textContent =
    status === "filed" && d.filing?.channel === "auto-email"
      ? `E-mailed to ${d.filing.to}`
      : status === "filed" && d.filing?.reference
      ? `Portal ref: ${d.filing.reference}`
      : `Priority: ${c.priority}`;
  const emailLine = $("#draft-email-status");
  const emailText = c.duplicateOf ? "" : emailStatusText(c);
  emailLine.textContent = emailText;
  emailLine.hidden = !emailText;
  emailLine.className = `draft-email-status email-${c.email?.status || "none"}`;

  const reasons = $("#draft-review-reasons");
  reasons.replaceChildren();
  if (d.review_reasons?.length && status === "draft") {
    const title = document.createElement("strong");
    title.textContent = "Please check before approving:";
    const ul = document.createElement("ul");
    d.review_reasons.forEach((r) => {
      const li = document.createElement("li");
      li.textContent = r;
      ul.appendChild(li);
    });
    reasons.append(title, ul);
    reasons.hidden = false;
  } else {
    reasons.hidden = true;
  }

  const photoBox = $("#draft-photos");
  photoBox.querySelectorAll("figure:not(#draft-overlay-figure)").forEach((f) => f.remove());
  const photoUrls = complaintPhotoUrls(c);
  const overlayFig = $("#draft-overlay-figure");
  photoUrls.forEach((url, i) => {
    const fig = document.createElement("figure");
    const img = document.createElement("img");
    img.src = url;
    img.alt = `Complaint photo ${i + 1}`;
    const cap = document.createElement("figcaption");
    cap.className = "muted";
    cap.textContent = photoUrls.length > 1 ? `Your photo ${i + 1} of ${photoUrls.length}` : "Your photo";
    fig.append(img, cap);
    photoBox.insertBefore(fig, overlayFig);
  });
  $("#draft-photo-btn").textContent = photoUrls.length > 1 ? "Download Photos" : "Download Photo";

  const overlay = $("#draft-overlay");
  overlay.hidden = true;
  overlayFig.hidden = true;
  overlay.removeAttribute("src");
  if (d.fields?.overlay_path) {
    getSignedStorageUrl(d.fields.overlay_path).then((url) => {
      if (url && state.draftTargetId === id) {
        overlay.src = url;
        overlay.hidden = false;
        overlayFig.hidden = false;
      }
    });
  }

  $("#draft-address").value = d.edited?.address ?? d.fields?.address ?? (c.address || "");
  $("#draft-ward").value = draftWardDefault(c);
  $("#draft-subject").value = d.subject || "";
  $("#draft-body").value = d.body || "";
  $("#draft-confirm").checked = status !== "draft";
  $("#draft-filed-ref").value = d.filing?.reference || "";
  renderFilingChannels(d.filing?.channel);

  ["#draft-address", "#draft-ward", "#draft-subject", "#draft-body", "#draft-confirm", "#draft-filed-ref", "#draft-filed-via"].forEach(
    (sel) => ($(sel).disabled = locked)
  );
  $("#draft-filing").hidden = status === "draft";
  $("#draft-save-btn").hidden = locked;
  $("#draft-approve-btn").hidden = status !== "draft";
  $("#draft-filed-btn").hidden = status !== "approved";

  $("#draft-modal").hidden = false;
}

function syncDraftBodyFromFields() {
  let body = $("#draft-body").value;
  body = setBodyLine(body, "Address", $("#draft-address").value.trim());
  body = setBodyLine(body, "Ward", $("#draft-ward").value.trim());
  $("#draft-body").value = body;
}

async function saveDraft(action) {
  const c = state.complaints.find((x) => x.id === state.draftTargetId);
  if (!c?.draft) return;

  const current = c.draftStatus === "none" ? "draft" : c.draftStatus;
  const address = $("#draft-address").value.trim();
  const ward = $("#draft-ward").value.trim();
  const subject = $("#draft-subject").value.trim();
  const body = $("#draft-body").value.trim();
  const nowIso = new Date().toISOString();

  if (!subject || !body) {
    showToast("Subject and complaint text cannot be empty.");
    return;
  }

  let nextStatus = current;
  const draft = { ...c.draft, subject, body, edited: { address, ward, at: nowIso } };

  if (action === "approve") {
    if (!$("#draft-confirm").checked) {
      showToast("Tick the confirmation box to approve the draft.");
      return;
    }
    nextStatus = "approved";
    draft.approval = { confirmed: true, at: nowIso };
  } else if (action === "filed") {
    const ref = $("#draft-filed-ref").value.trim();
    if (!ref) {
      showToast("Enter the portal reference number first.");
      return;
    }
    nextStatus = "filed";
    draft.filing = {
      reference: ref,
      channel: $("#draft-filed-via").value,
      at: nowIso,
      opened_channels: c.draft.opened_channels || [],
    };
  } else if (current === "approved") {
    const changed = subject !== c.draft.subject || body !== c.draft.body;
    if (changed) {
      nextStatus = "draft";
      delete draft.approval;
    }
  }

  const wardChanged = ward && ward !== draftWardDefault(c);
  const addressChanged = address && address !== c.address;

  if (authState.session?.user && c.dbId) {
    try {
      await updateRemoteComplaintDraft(c.dbId, {
        draft,
        draftStatus: nextStatus,
        address: addressChanged ? address : null,
        ward: wardChanged ? ward : null,
      });
    } catch (err) {
      showToast(`Failed to save draft: ${err.message || err}`);
      return;
    }
  }

  c.draft = draft;
  c.draftStatus = nextStatus;
  if (addressChanged) c.address = address;
  if (wardChanged) c.ward = ward;
  if (!authState.session?.user) saveComplaints(state.complaints);

  const msg = {
    approve: `${c.id} approved. It will be e-mailed to the ward office automatically (or file it on the portal yourself).`,
    filed: `${c.id} marked as filed.`,
  }[action] ||
    (current === "approved" && nextStatus === "draft"
      ? "Text changed, so the draft needs approving again."
      : "Draft saved.");
  showToast(msg);

  $("#draft-modal").hidden = true;
  state.draftTargetId = null;
  renderAll();
}

function draftPlainText() {
  return `Subject: ${$("#draft-subject").value.trim()}\n\n${$("#draft-body").value.trim()}`;
}

async function copyDraftText(silent = false) {
  try {
    await navigator.clipboard.writeText(draftPlainText());
    if (!silent) showToast("Complaint text copied.");
    return true;
  } catch {
    const ta = $("#draft-body");
    ta.focus();
    ta.select();
    showToast("Copy blocked by the browser. Text selected; press Ctrl+C.");
    return false;
  }
}

// ---------- Step 4: assisted filing ----------

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}

function renderFilingChannels(selectedId) {
  const box = $("#draft-channels");
  box.replaceChildren();
  FILING_CHANNELS.forEach((ch) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-outline btn-sm";
    btn.textContent = ch.label;
    btn.addEventListener("click", () => openFilingChannel(ch));
    box.appendChild(btn);
  });

  const sel = $("#draft-filed-via");
  sel.replaceChildren();
  [...FILING_CHANNELS, { id: "other", label: "Other" }].forEach((ch) => {
    const opt = document.createElement("option");
    opt.value = ch.id;
    opt.textContent = ch.label;
    sel.appendChild(opt);
  });
  if (selectedId) sel.value = selectedId;
}

async function openFilingChannel(ch) {
  const c = state.complaints.find((x) => x.id === state.draftTargetId);
  if (!c?.draft) return;

  // Remember which channels were opened, so the filing record shows what was tried.
  const opened = new Set(c.draft.opened_channels || []);
  opened.add(ch.id);
  c.draft = { ...c.draft, opened_channels: [...opened] };
  $("#draft-filed-via").value = ch.id;

  const subject = $("#draft-subject").value.trim();
  const body = $("#draft-body").value.trim();

  if (ch.kind === "portal") {
    const copied = await copyDraftText(true);
    window.open(ch.url, "_blank", "noopener");
    if (copied) showToast("Complaint text copied. Paste it into the portal and attach the photo.");
  } else if (ch.kind === "email") {
    const href =
      `mailto:${encodeURIComponent(ch.to || "")}` +
      `?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    window.location.href = href;
    showToast("Mail app opened. Remember to attach the photo.");
  } else if (ch.kind === "phone") {
    window.location.href = `tel:${ch.phone}`;
  }
}

async function downloadDraftPhoto() {
  const c = state.complaints.find((x) => x.id === state.draftTargetId);
  const urls = c ? complaintPhotoUrls(c) : [];
  if (!urls.length) {
    showToast("No photo available for this complaint.");
    return;
  }
  for (let i = 0; i < urls.length; i++) {
    const name = urls.length > 1 ? `${c.id}-${i + 1}.jpg` : `${c.id}.jpg`;
    try {
      const resp = await fetch(urls[i]);
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (urls.length > 1) await new Promise((r) => setTimeout(r, 400));
    } catch {
      window.open(urls[i], "_blank", "noopener");
    }
  }
  if (urls.length > 1) showToast(`${urls.length} photos downloaded as ${c.id}-1.jpg … ${c.id}-${urls.length}.jpg`);
}

function printDraftPdf() {
  const c = state.complaints.find((x) => x.id === state.draftTargetId);
  if (!c?.draft) return;
  const subject = $("#draft-subject").value.trim();
  const body = $("#draft-body").value.trim();
  const overlay = $("#draft-overlay");
  const overlaySrc = !overlay.hidden && overlay.src ? overlay.src : null;
  const photoUrls = complaintPhotoUrls(c);
  const images = [
    ...photoUrls.map(
      (url, i) =>
        `<figure><img src="${escapeHtml(url)}" alt="Site photo ${i + 1}"><figcaption>Site photo${
          photoUrls.length > 1 ? ` ${i + 1} of ${photoUrls.length}` : ""
        }</figcaption></figure>`
    ),
    overlaySrc ? `<figure><img src="${escapeHtml(overlaySrc)}" alt="AI detection"><figcaption>Garbage detected by AI (highlighted)</figcaption></figure>` : "",
  ].join("");

  const win = window.open("", "_blank");
  if (!win) {
    showToast("Pop-up blocked. Allow pop-ups to print the complaint.");
    return;
  }
  win.document.write(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${escapeHtml(c.id)} - Complaint</title>
<style>
  body { font-family: Georgia, "Times New Roman", serif; color: #111; max-width: 720px; margin: 32px auto; padding: 0 20px; }
  h1 { font-size: 1.15rem; margin: 0 0 4px; }
  .meta { color: #555; font-size: 0.85rem; margin-bottom: 18px; }
  pre { white-space: pre-wrap; font-family: inherit; font-size: 0.98rem; line-height: 1.5; }
  .photos { display: flex; gap: 12px; margin-top: 18px; }
  figure { margin: 0; flex: 1; }
  img { width: 100%; border: 1px solid #ccc; }
  figcaption { font-size: 0.78rem; color: #555; margin-top: 4px; }
  @media print { body { margin: 0 auto; } }
</style></head>
<body>
  <h1>${escapeHtml(subject)}</h1>
  <div class="meta">Prepared with CleanStreet · ${escapeHtml(new Date().toLocaleString("en-IN"))}</div>
  <pre>${escapeHtml(body)}</pre>
  <div class="photos">${images}</div>
  <script>
    const imgs = Array.from(document.images);
    Promise.all(imgs.map((i) => i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; })))
      .then(() => { window.focus(); window.print(); });
  <\/script>
</body></html>`);
  win.document.close();
}

function createComplaintCard(c, compact = false) {
  const isSelected = c.id === state.selectedId;
  const photoUrls = complaintPhotoUrls(c);
  const card = document.createElement("article");
  card.className = `complaint-card${isSelected ? " selected" : ""}`;

  const ackPrompt =
    c.status === "awaiting_ack"
      ? `<div class="ack-banner"><strong>Cleanup check needed:</strong> ${escapeHtml(c.authorityNote)}</div>`
      : c.status === "reopened" && c.acknowledgment?.note
      ? `<div class="ack-banner"><strong>Your last check (${escapeHtml(c.acknowledgment.at)}):</strong> ${escapeHtml(c.acknowledgment.note)}</div>`
      : "";

  card.innerHTML = `
    <div class="complaint-top">
      <span class="complaint-id">${escapeHtml(c.id)}</span>
      <div class="badge-group">
        <span class="badge badge-${c.priority}">${c.priority === "not_rated" ? "Needs Review" : `${c.priority} priority`}</span>
        <span class="badge badge-${c.status}">${statusLabel(c.status)}</span>
        ${c.duplicateOf ? `<span class="badge badge-duplicate" title="Merged into an existing complaint">Already reported</span>` : ""}
        ${c.email?.status === "sent" ? `<span class="badge badge-email-sent">${c.email.testMode ? "Test e-mail sent" : "E-mailed"}</span>` : ""}
        ${c.draft && c.draftStatus !== "none" ? `<span class="badge badge-draft-${c.draftStatus}">${c.draftStatus === "draft" ? "Draft ready" : c.draftStatus}</span>` : ""}
      </div>
    </div>
    ${
      !compact && photoUrls.length
        ? `<div class="complaint-photo-strip">
            ${photoUrls
              .map(
                (url, i) =>
                  `<img class="complaint-thumb${photoUrls.length > 1 ? " complaint-thumb-strip" : ""}" src="${escapeHtml(url)}" alt="Complaint photo ${i + 1} for ${escapeHtml(c.id)}" />`
              )
              .join("")}
            ${
              photoUrls.length > 1
                ? `<span class="photo-count-chip">${photoUrls.length} photos</span>`
                : ""
            }
          </div>`
        : ""
    }
    <h3 class="complaint-title">${escapeHtml(c.title)}</h3>
    <div class="complaint-meta">
      <span><strong>Ward:</strong> ${escapeHtml(c.ward)}</span>
      <span><strong>Location:</strong> ${escapeHtml(c.address)}</span>
      ${c.location?.source ? `<span><strong>Loc Source:</strong> ${locationSourceLabel(c.location.source)}${c.location.confirmed ? " (Confirmed)" : " (Needs Review)"}</span>` : ""}
      ${compact ? "" : `<span><strong>Est. Volume:</strong> ${escapeHtml(c.volumeBand)}</span>`}
      <span><strong>Reported:</strong> ${escapeHtml(c.createdAt)}</span>
    </div>
    ${
      c.duplicateOf
        ? `<div class="ack-banner duplicate-banner"><strong>Already reported:</strong> this spot is covered by complaint ${escapeHtml(c.duplicateOfCode || "")}${
            c.duplicateDistanceM != null ? ` (${Math.round(c.duplicateDistanceM)} m away)` : ""
          }. Your photos were added to it, so there is nothing new to file. It will be resolved together with that complaint.</div>`
        : ""
    }
    ${ackPrompt}
    <div class="complaint-actions">
      <button class="btn btn-ack btn-sm" data-ack="${escapeHtml(c.id)}" type="button">
        Verify Cleanup
      </button>
      <button class="btn btn-outline btn-sm" data-track="${escapeHtml(c.id)}" type="button">
        Track &amp; Follow-up
      </button>
      <button class="btn btn-outline btn-sm" data-focus="${escapeHtml(c.id)}" type="button">
        Show on Map
      </button>
      ${c.draft ? `<button class="btn btn-primary btn-sm" data-draft="${escapeHtml(c.id)}" type="button">${c.draftStatus === "draft" ? "Review Draft" : "View Draft"}</button>` : ""}
    </div>
  `;

  card.querySelector(`[data-draft="${c.id}"]`)?.addEventListener("click", () => openDraftModal(c.id));
  card.querySelector(`[data-track="${c.id}"]`)?.addEventListener("click", () =>
    openTrackModal({ complaint: c, user: authState.session?.user || null })
  );

  card.querySelector(`[data-ack="${c.id}"]`).addEventListener("click", () => openAckModal(c.id));
  card.querySelector(`[data-focus="${c.id}"]`).addEventListener("click", () => {
    selectComplaint(c.id, !compact);
  });

  return card;
}

function renderMapDetails(container) {
  const item = state.complaints.find((c) => c.id === state.selectedId) || state.complaints[0];
  if (!item) {
    container.innerHTML = `<span class="muted">No complaint selected.</span>`;
    return;
  }

  const isOngoing = ONGOING_STATUSES.has(item.status);
  const srcText = item.location?.source
    ? ` · ${locationSourceLabel(item.location.source)}${item.location.confirmed ? " ✓" : " (unconfirmed)"}`
    : "";
  const accText = item.accuracy_m != null ? ` (±${item.accuracy_m} m)` : "";
  container.innerHTML = `
    <div>
      <strong>${escapeHtml(item.id)} · ${escapeHtml(item.title)}</strong>
      <div class="muted">${escapeHtml(item.address)} (${escapeHtml(item.ward)}) · GPS: ${item.lat.toFixed(4)}, ${item.lon.toFixed(4)}${accText}${srcText}</div>
    </div>
    <div class="badge-group">
      <span class="badge badge-${item.status}">${statusLabel(item.status)}</span>
      ${isOngoing ? `<button class="btn btn-ack btn-sm" data-map-ack="${escapeHtml(item.id)}" type="button">Acknowledge</button>` : ""}
    </div>
  `;

  const ackBtn = container.querySelector(`[data-map-ack="${item.id}"]`);
  if (ackBtn) ackBtn.addEventListener("click", () => openAckModal(item.id));
}

function renderStats() {
  const ongoing = getOngoing();
  const awaiting = ongoing.filter((c) => c.status === "awaiting_ack").length;
  const resolved = state.complaints.filter((c) => c.status === "resolved").length;

  $("#nav-ongoing-count").textContent = ongoing.length;

  $("#dashboard-stats").innerHTML = `
    <div class="stat-card accent-forest">
      <div class="stat-label">Total Registered</div>
      <div class="stat-value">${state.complaints.length}</div>
      <div class="stat-hint">All complaints filed by you</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Ongoing</div>
      <div class="stat-value">${ongoing.length}</div>
      <div class="stat-hint">Active or waiting cleanup</div>
    </div>
    <div class="stat-card accent-cream">
      <div class="stat-label">Needs Your Check</div>
      <div class="stat-value">${awaiting}</div>
      <div class="stat-hint">Confirm if actually cleaned</div>
    </div>
    <div class="stat-card accent-warn">
      <div class="stat-label">Cleaned &amp; Verified</div>
      <div class="stat-value">${resolved}</div>
      <div class="stat-hint">Confirmed resolved spots</div>
    </div>
  `;
}

function renderDashboard() {
  const ongoing = getOngoing();
  const listEl = $("#dashboard-ongoing-list");
  listEl.innerHTML = "";

  if (!ongoing.length) {
    listEl.innerHTML = `<div class="empty-state">No ongoing complaints right now. All spots are verified!</div>`;
  } else {
    ongoing.slice(0, 3).forEach((c) => listEl.appendChild(createComplaintCard(c, true)));
  }

  // Recent history preview
  const history = getHistory().slice(0, 3);
  $("#dashboard-history-preview").innerHTML = renderHistoryTableMarkup(history);
  wireHistoryTableActions($("#dashboard-history-preview"));
}

function renderOngoingPage() {
  const ongoing = getOngoing().filter(
    (c) => state.ongoingPriorityFilter === "all" || c.priority === state.ongoingPriorityFilter
  );

  $("#ongoing-summary-text").textContent = `Showing ${ongoing.length} ongoing complaint${ongoing.length === 1 ? "" : "s"}`;

  const container = $("#ongoing-full-list");
  container.innerHTML = "";

  if (!ongoing.length) {
    container.innerHTML = `<div class="empty-state">No ongoing complaints match this filter.</div>`;
    return;
  }

  ongoing.forEach((c) => container.appendChild(createComplaintCard(c, false)));
}

function renderHistoryTableMarkup(items) {
  if (!items.length) {
    return `<div class="empty-state">No complaint history matches your filter.</div>`;
  }

  const rows = items
    .map(
      (c) => `
      <tr>
        <td><span class="complaint-id">${c.id}</span></td>
        <td>
          <strong>${c.title}</strong>
          <div class="muted">${c.address}</div>
        </td>
        <td>${c.ward}</td>
        <td><span class="badge badge-${c.priority}">${c.priority === "not_rated" ? "Needs Review" : c.priority}</span></td>
        <td><span class="badge badge-${c.status}">${statusLabel(c.status)}</span></td>
        <td>${c.updatedAt}</td>
        <td>
          <div class="badge-group">
            <button class="btn btn-outline btn-sm" data-table-track="${escapeHtml(c.id)}" type="button">Track</button>
            <button class="btn btn-outline btn-sm" data-table-map="${escapeHtml(c.id)}" type="button">Map</button>
          </div>
        </td>
      </tr>
    `
    )
    .join("");

  return `
    <table>
      <thead>
        <tr>
          <th>ID</th>
          <th>Complaint</th>
          <th>Ward</th>
          <th>Priority</th>
          <th>Status</th>
          <th>Last Updated</th>
          <th>Location</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

function wireHistoryTableActions(container) {
  container.querySelectorAll("[data-table-map]").forEach((btn) => {
    btn.addEventListener("click", () => selectComplaint(btn.dataset.tableMap, true));
  });
  container.querySelectorAll("[data-table-track]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const comp = state.complaints.find((c) => c.id === btn.dataset.tableTrack);
      if (comp) openTrackModal({ complaint: comp, user: authState.session?.user || null });
    });
  });
}

function renderHistoryPage() {
  const query = state.historySearch.trim().toLowerCase();
  const items = getHistory().filter((c) => {
    const statusOk = state.historyStatusFilter === "all" || c.status === state.historyStatusFilter;
    const textOk =
      !query ||
      c.id.toLowerCase().includes(query) ||
      c.title.toLowerCase().includes(query) ||
      c.ward.toLowerCase().includes(query) ||
      c.address.toLowerCase().includes(query);
    return statusOk && textOk;
  });

  const container = $("#history-table-container");
  container.innerHTML = renderHistoryTableMarkup(items);
  wireHistoryTableActions(container);
}

function renderMapPageList() {
  const list = $("#map-page-list");
  list.innerHTML = "";

  state.complaints.forEach((c) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `picker-item${c.id === state.selectedId ? " active" : ""}`;
    btn.innerHTML = `
      <div class="complaint-top">
        <span class="complaint-id">${escapeHtml(c.id)}</span>
        <span class="badge badge-${c.status}">${statusLabel(c.status)}</span>
      </div>
      <strong>${escapeHtml(c.title)}</strong>
      <span>${escapeHtml(c.ward)} · ${c.lat.toFixed(4)}, ${c.lon.toFixed(4)}</span>
    `;
    btn.addEventListener("click", () => selectComplaint(c.id, false));
    list.appendChild(btn);
  });
}

function renderAll() {
  renderStats();
  renderDashboard();
  renderOngoingPage();
  renderHistoryPage();
  renderMapPageList();

  dashboardMap?.update(state.complaints, state.selectedId);
  fullMap?.update(state.complaints, state.selectedId);

  renderMapDetails($("#dashboard-map-details"));
  renderMapDetails($("#full-map-details"));
}

function setupEvents() {
  // Navigation
  $$(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => navigate(btn.dataset.page));
  });
  $$("[data-jump]").forEach((btn) => {
    btn.addEventListener("click", () => navigate(btn.dataset.jump));
  });

  // Mobile sidebar
  $("#menu-toggle").addEventListener("click", () => {
    $("#sidebar").classList.toggle("open");
    $("#sidebar-backdrop").classList.toggle("open");
  });
  $("#sidebar-backdrop").addEventListener("click", closeMobileNav);

  // Ongoing priority filter
  $$("#ongoing-priority-filters .pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      $$("#ongoing-priority-filters .pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      state.ongoingPriorityFilter = pill.dataset.priority;
      renderOngoingPage();
    });
  });

  // History filters & search
  $$("#history-status-filters .pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      $$("#history-status-filters .pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      state.historyStatusFilter = pill.dataset.status;
      renderHistoryPage();
    });
  });

  $("#history-search").addEventListener("input", (e) => {
    state.historySearch = e.target.value;
    renderHistoryPage();
  });

  // Modals close
  $$("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.closeModal;
      $(`#${id}`).hidden = true;
      if (id === "draft-modal") state.draftTargetId = null;
      if (id === "new-complaint-modal") {
        cleanupNewComplaintSession();
      }
    });
  });

  // Ack submit
  $("#ack-submit-btn").addEventListener("click", submitAck);

  // Complaint draft review
  $("#draft-address").addEventListener("change", syncDraftBodyFromFields);
  $("#draft-ward").addEventListener("change", syncDraftBodyFromFields);
  $("#draft-save-btn").addEventListener("click", () => saveDraft("save"));
  $("#draft-approve-btn").addEventListener("click", () => saveDraft("approve"));
  $("#draft-filed-btn").addEventListener("click", () => saveDraft("filed"));
  $("#draft-copy-btn").addEventListener("click", () => copyDraftText());
  $("#draft-pdf-btn").addEventListener("click", printDraftPdf);
  $("#draft-photo-btn").addEventListener("click", downloadDraftPhoto);

  // New complaint modal (Photo + Note only, with 3-tier location detection)
  $("#open-new-complaint-btn").addEventListener("click", openNewComplaintModal);
  $("#start-camera-btn").addEventListener("click", startLiveCamera);
  $("#stop-camera-btn").addEventListener("click", stopLiveCamera);
  $("#snap-photo-btn").addEventListener("click", captureLivePhoto);
  $("#nc-photo-file").addEventListener("change", handlePhotoUpload);
  $("#clear-photo-btn").addEventListener("click", clearAttachedPhoto);
  $("#toggle-manual-map-btn").addEventListener("click", () => {
    const box = $("#manual-picker-box");
    if (box.hidden) {
      openManualLocationPicker();
    } else {
      box.hidden = true;
    }
  });
  $("#picker-current-loc-btn").addEventListener("click", recenterPickerToCurrentGps);
  $("#picker-search-input").addEventListener("input", handlePickerSearchInput);
  $("#picker-search-input").addEventListener("keydown", (e) => {
    if (e.key === "Escape") hidePickerSuggestions();
    if (e.key === "Enter") {
      e.preventDefault();
      const first = $("#picker-suggestions .picker-suggestion-item");
      if (first) first.click();
    }
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".picker-search-wrap")) {
      hidePickerSuggestions();
    }
  });
  $("#confirm-pin-btn").addEventListener("click", confirmManualPin);
  $("#new-complaint-form").addEventListener("submit", handleNewComplaintSubmit);

  // Reset demo data
  $("#reset-demo-btn").addEventListener("click", () => {
    state.complaints = resetComplaints();
    state.selectedId = state.complaints[0]?.id ?? null;
    renderAll();
    showToast("Demo complaints restored.");
  });
}

/* ---------- New Complaint Flow (Photo + Note + 3-Tier Location Detection) ---------- */

const MAX_PHOTOS = 4;

const draft = {
  photos: [], // [{ dataUrl, origin: "live_camera" | "upload", name, exif }]
  browserValidation: null,
  exifLocation: null,
  manualLocation: null,
  activeLocation: null,
  selectedPlaceLabel: null,
  cameraStream: null,
  watcher: null,
  pickerMap: null,
  searchTimer: null,
  searchAbort: null,
};

function openNewComplaintModal() {
  resetDraftState();
  $("#new-complaint-modal").hidden = false;

  draft.watcher = new BrowserLocationWatcher({
    onUpdate: (validation) => {
      draft.browserValidation = validation;
      recomputeActiveLocation();
    },
    onError: (msg) => {
      draft.browserValidation = { valid: false, reason: msg };
      recomputeActiveLocation();
    },
  });
  draft.watcher.start();
  recomputeActiveLocation();
}

function resetDraftState() {
  stopLiveCamera();
  draft.watcher?.stop();
  draft.watcher = null;
  draft.pickerMap?.destroy();
  draft.pickerMap = null;

  draft.photos = [];
  draft.exifLocation = null;
  draft.browserValidation = null;
  draft.manualLocation = null;
  draft.activeLocation = null;
  draft.selectedPlaceLabel = null;
  clearTimeout(draft.searchTimer);
  draft.searchAbort?.abort();
  draft.searchAbort = null;

  $("#nc-note").value = "";
  $("#nc-photo-file").value = "";
  $("#picker-search-input").value = "";
  hidePickerSuggestions();
  renderPhotoGrid();
  $("#camera-box").hidden = true;
  $("#manual-picker-box").hidden = true;
}

function cleanupNewComplaintSession() {
  stopLiveCamera();
  draft.watcher?.stop();
  draft.watcher = null;
}

async function startLiveCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    showToast("Live camera is not available in this browser. Use Upload Photo instead.");
    return;
  }
  try {
    stopLiveCamera();
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
      audio: false,
    });
    draft.cameraStream = stream;
    const video = $("#camera-video");
    video.srcObject = stream;
    $("#camera-box").hidden = false;
  } catch {
    showToast("Could not access camera. Please allow camera permission or upload a photo.");
  }
}

function stopLiveCamera() {
  if (draft.cameraStream) {
    draft.cameraStream.getTracks().forEach((t) => t.stop());
    draft.cameraStream = null;
  }
  const video = $("#camera-video");
  if (video) video.srcObject = null;
  const box = $("#camera-box");
  if (box) box.hidden = true;
}

function captureLivePhoto() {
  const video = $("#camera-video");
  if (!video.videoWidth || !video.videoHeight) return;

  const canvas = document.createElement("canvas");
  const maxDim = 960;
  const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);

  const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
  if (!appendPhoto({ dataUrl, origin: "live_camera", name: `live_${Date.now()}.jpg` })) return;
  syncExifLocation();

  // Lock latest browser GPS freshness check right at capture time
  if (draft.watcher) {
    draft.browserValidation = draft.watcher.getCurrentValidation();
  }

  stopLiveCamera();
  renderPhotoGrid("Captured from live camera");
  recomputeActiveLocation();

  if (!draft.activeLocation) {
    openManualLocationPicker();
  }
}

function appendPhoto(photo) {
  if (draft.photos.length >= MAX_PHOTOS) {
    showToast(`You can attach up to ${MAX_PHOTOS} photos per complaint.`);
    return false;
  }
  draft.photos.push(photo);
  return true;
}

function syncExifLocation() {
  draft.exifLocation = draft.photos.find((p) => p.exif)?.exif || null;
}

async function handlePhotoUpload(e) {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;

  stopLiveCamera();
  let added = 0;

  for (const file of files) {
    if (draft.photos.length >= MAX_PHOTOS) {
      showToast(`You can attach up to ${MAX_PHOTOS} photos per complaint.`);
      break;
    }
    // Create resized preview so localStorage stays lightweight
    const dataUrl = await createThumbnailDataUrl(file);
    if (!dataUrl) continue;

    // Feature 2: Photo EXIF GPS Extraction (fallback when browser GPS is unavailable)
    const exif = (await extractExifGpsFromFile(file)) || null;
    draft.photos.push({ dataUrl, origin: "upload", name: file.name, exif });
    added++;
  }

  e.target.value = "";
  if (!added) return;

  syncExifLocation();
  renderPhotoGrid(
    draft.photos.length > 1
      ? `${draft.photos.length} photos attached (${draft.photos.length} of ${MAX_PHOTOS})`
      : `Uploaded: ${files[0].name}`
  );
  recomputeActiveLocation();

  if (!draft.activeLocation) {
    openManualLocationPicker();
  }
}

function createThumbnailDataUrl(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const maxDim = 720;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.78));
      };
      img.onerror = () => resolve(null);
      img.src = reader.result;
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

function renderPhotoGrid(metaText) {
  const box = $("#photo-preview-box");
  const grid = $("#photo-grid");

  if (!draft.photos.length) {
    grid.innerHTML = "";
    box.hidden = true;
    return;
  }

  grid.innerHTML = draft.photos
    .map(
      (p, i) => `
      <figure class="photo-grid-item">
        <img src="${p.dataUrl}" alt="Attached garbage photo ${i + 1}" />
        <span class="photo-index-chip">${i + 1}</span>
        <button type="button" class="photo-remove-btn" data-photo-remove="${i}" aria-label="Remove photo ${i + 1}">×</button>
      </figure>`
    )
    .join("");

  grid.querySelectorAll("[data-photo-remove]").forEach((btn) => {
    btn.addEventListener("click", () => removePhoto(Number(btn.dataset.photoRemove)));
  });

  $("#photo-preview-meta").textContent =
    metaText ||
    (draft.photos.length === 1
      ? "1 photo attached"
      : `${draft.photos.length} photos attached (${draft.photos.length} of ${MAX_PHOTOS})`);
  box.hidden = false;
}

function removePhoto(index) {
  if (!Number.isInteger(index) || index < 0 || index >= draft.photos.length) return;
  draft.photos.splice(index, 1);
  syncExifLocation();
  renderPhotoGrid();
  recomputeActiveLocation();
}

function clearAttachedPhoto() {
  draft.photos = [];
  draft.exifLocation = null;
  $("#nc-photo-file").value = "";
  renderPhotoGrid();
  recomputeActiveLocation();
}

function recomputeActiveLocation() {
  // Priority: 1) Confirmed manual pin (if user explicitly set it), 2) Valid Browser GPS, 3) Photo EXIF GPS
  if (draft.manualLocation?.confirmed) {
    draft.activeLocation = draft.manualLocation;
  } else if (draft.browserValidation?.valid && draft.browserValidation.record) {
    draft.activeLocation = draft.browserValidation.record;
  } else if (draft.exifLocation) {
    draft.activeLocation = draft.exifLocation;
  } else {
    draft.activeLocation = null;
  }

  renderLocationStatusUI();
}

function renderLocationStatusUI() {
  const box = $("#location-status-box");
  const title = $("#loc-status-title");
  const detail = $("#loc-status-detail");
  const chips = $("#loc-meta-chips");
  const toggleBtn = $("#toggle-manual-map-btn");

  box.classList.remove("loc-ok", "loc-warn");
  chips.innerHTML = "";

  if (draft.activeLocation) {
    const loc = draft.activeLocation;
    const isConfirmed = loc.confirmed;
    box.classList.add(isConfirmed ? "loc-ok" : "loc-warn");

    if (loc.source === "browser_gps") {
      title.textContent = "Browser GPS location locked";
      detail.textContent = "Automatically captured with validated accuracy and freshness.";
      toggleBtn.textContent = "Adjust on Map";
    } else if (loc.source === "photo_exif") {
      title.textContent = "Location read from Photo EXIF (fallback)";
      detail.textContent = "Browser GPS was unavailable. Confirm or adjust this spot on the map if needed.";
      toggleBtn.textContent = "Confirm on Map";
    } else {
      title.textContent = "Manual map pin confirmed";
      detail.textContent = "Location set by moving the map beneath the centre pin.";
      toggleBtn.textContent = "Change Pin";
    }

    const chipItems = [
      `Source: ${locationSourceLabel(loc.source)}`,
      `${loc.lat.toFixed(5)}, ${loc.lon.toFixed(5)}`,
      loc.accuracy_m != null ? `Accuracy: ±${loc.accuracy_m} m` : "Accuracy: N/A",
      loc.confirmed ? "Status: Confirmed" : "Status: Needs Pin Check",
    ];
    chips.innerHTML = chipItems.map((t) => `<span class="loc-chip">${t}</span>`).join("");
  } else {
    box.classList.add("loc-warn");
    title.textContent = "Location uncertain or unavailable";
    detail.textContent =
      (draft.browserValidation?.reason || "Waiting for browser GPS...") +
      " Use the map picker to drop the pin.";
    toggleBtn.textContent = "Pick on Map";
  }
}

function openManualLocationPicker() {
  const box = $("#manual-picker-box");
  box.hidden = false;

  const startLat =
    draft.activeLocation?.lat ??
    draft.browserValidation?.record?.lat ??
    12.9716;
  const startLon =
    draft.activeLocation?.lon ??
    draft.browserValidation?.record?.lon ??
    77.5946;

  if (!draft.pickerMap) {
    draft.pickerMap = new LocationPickerMap($("#manual-picker-map"), {
      initialCenter: [startLon, startLat],
      initialZoom: 15,
      onMove: ({ lat, lon }) => {
        $("#picker-coords-readout").textContent = `Pin: ${lat.toFixed(6)}, ${lon.toFixed(6)}`;
      },
    });
  } else {
    draft.pickerMap.setCenter(startLat, startLon, 15);
    draft.pickerMap.resize();
  }
}

function recenterPickerToCurrentGps() {
  if (!("geolocation" in navigator)) {
    showToast("Browser geolocation is not supported on this device.");
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const check = validateBrowserFix(pos);
      draft.browserValidation = check;
      const lat = pos.coords.latitude;
      const lon = pos.coords.longitude;
      draft.pickerMap?.setCenter(lat, lon, 16);
      showToast(check.valid ? `Centered on GPS (±${Math.round(pos.coords.accuracy)} m).` : `Centered on approximate GPS (±${Math.round(pos.coords.accuracy)} m).`);
    },
    () => {
      showToast("Could not fetch current location. Drag the map manually to position the pin.");
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
  );
}

function hidePickerSuggestions() {
  const list = $("#picker-suggestions");
  if (list) {
    list.hidden = true;
    list.innerHTML = "";
  }
}

function handlePickerSearchInput(e) {
  const query = e.target.value.trim();
  clearTimeout(draft.searchTimer);
  draft.searchAbort?.abort();

  if (query.length < 2) {
    hidePickerSuggestions();
    return;
  }

  const list = $("#picker-suggestions");
  list.hidden = false;
  list.innerHTML = `<div class="picker-suggestion-status">Searching nearby places...</div>`;

  draft.searchTimer = setTimeout(async () => {
    const controller = new AbortController();
    draft.searchAbort = controller;

    try {
      const bias = draft.pickerMap?.getCenter() || { lat: 12.9716, lon: 77.5946 };
      const results = await searchNearbyLocations(query, bias, controller.signal);

      if (!results.length) {
        list.innerHTML = `<div class="picker-suggestion-status">No matching places found. Try a street or landmark name.</div>`;
        return;
      }

      list.innerHTML = "";
      results.forEach((place) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "picker-suggestion-item";
        btn.setAttribute("role", "option");
        btn.innerHTML = `<strong>${escapeHtml(place.name)}</strong><span>${escapeHtml(place.subtitle)}</span>`;
        btn.addEventListener("click", () => selectSearchedPlace(place));
        list.appendChild(btn);
      });
    } catch (err) {
      if (err?.name !== "AbortError") {
        list.innerHTML = `<div class="picker-suggestion-status">Search unavailable right now. Drag the map to place the pin.</div>`;
      }
    }
  }, 280);
}

function selectSearchedPlace(place) {
  draft.selectedPlaceLabel = `${place.name}${place.subtitle ? `, ${place.subtitle}` : ""}`;
  $("#picker-search-input").value = place.name;
  hidePickerSuggestions();

  draft.pickerMap?.setCenter(place.lat, place.lon, 16);
  showToast(`Moved map to ${place.name}. Zoom/drag to fine-tune, then click Confirm Location.`);
}

function confirmManualPin() {
  if (!draft.pickerMap) return;
  const { lat, lon } = draft.pickerMap.getCenter();
  draft.manualLocation = {
    source: "manual_pin",
    lat,
    lon,
    accuracy_m: null,
    fix_age_s: null,
    captured_at: new Date().toISOString(),
    confirmed: true,
    place_label: draft.selectedPlaceLabel || null,
  };
  $("#manual-picker-box").hidden = true;
  hidePickerSuggestions();
  recomputeActiveLocation();
  showToast(`Location confirmed at ${lat.toFixed(5)}, ${lon.toFixed(5)}.`);
}

async function handleNewComplaintSubmit(e) {
  e.preventDefault();

  if (!draft.photos.length) {
    showToast("Please capture or upload at least one photo of the garbage first.");
    return;
  }

  // Re-validate browser GPS freshness if that's the active source
  if (draft.activeLocation?.source === "browser_gps" && draft.watcher) {
    const fresh = draft.watcher.getCurrentValidation();
    if (!fresh.valid) {
      draft.browserValidation = fresh;
      recomputeActiveLocation();
    }
  }

  if (!draft.activeLocation) {
    openManualLocationPicker();
    showToast("Location unavailable — please position the pin on the map and click Confirm Pin Location.");
    return;
  }

  const loc = draft.activeLocation;
  const note = $("#nc-note").value.trim();

  if (authState.session?.user) {
    setBusy("#submit-complaint-btn", true, "Uploading...", "Submit Complaint");
    try {
      const created = await createRemoteComplaint({
        userId: authState.session.user.id,
        note,
        loc,
        photoDataUrls: draft.photos.map((p) => p.dataUrl),
      });
      state.complaints.unshift(created);
      state.selectedId = created.id;
      showToast(`Complaint ${created.id} uploaded to Supabase (${locationSourceLabel(loc.source)}).`);
    } catch (err) {
      setBusy("#submit-complaint-btn", false, "Uploading...", "Submit Complaint");
      showToast(`Upload failed: ${err.message || err}`);
      return;
    }
    setBusy("#submit-complaint-btn", false, "Uploading...", "Submit Complaint");
  } else {
    const nextNum = 105 + state.complaints.length;
    const now = formatNow();
    const newItem = {
      id: `CMP-2026-${nextNum}`,
      title: note || "Roadside garbage reported via photo",
      ward: "Pending Ward Lookup",
      address: loc.place_label || `GPS ${loc.lat.toFixed(5)}, ${loc.lon.toFixed(5)}`,
      lat: loc.lat,
      lon: loc.lon,
      accuracy_m: loc.accuracy_m,
      location: { ...loc },
      photoDataUrl: draft.photos[0].dataUrl,
      photoDataUrls: draft.photos.map((p) => p.dataUrl),
      priority: "medium",
      volumeBand: "Pending SAM 3 Check",
      status: "ongoing",
      createdAt: now,
      updatedAt: now,
      authorityNote: `Queued for SAM 3 detection. Location via ${locationSourceLabel(loc.source)}.`,
      acknowledgment: null,
    };

    state.complaints.unshift(newItem);
    state.selectedId = newItem.id;
    saveComplaints(state.complaints);
    showToast(`Complaint ${newItem.id} submitted (${locationSourceLabel(loc.source)}).`);
  }

  $("#new-complaint-modal").hidden = true;
  cleanupNewComplaintSession();
  renderAll();
  dashboardMap?.focus(state.selectedId);
  fullMap?.focus(state.selectedId);
}

// Init
function ensureMapsInitialized() {
  if (!dashboardMap) {
    dashboardMap = new ComplaintMapView($("#dashboard-map-container"), (id) => selectComplaint(id, false));
  }
  if (!fullMap) {
    fullMap = new ComplaintMapView($("#full-map-container"), (id) => selectComplaint(id, false));
  }
  dashboardMap.update(state.complaints, state.selectedId);
  fullMap.update(state.complaints, state.selectedId);
  setTimeout(() => {
    dashboardMap?.resize();
    fullMap?.resize();
  }, 60);
}

/* ---------- Supabase Email + Password Auth & Initial OTP Flow ---------- */

const OTP_RESEND_COOLDOWN_SEC = 60;

const authState = {
  view: "login", // "login" | "register" | "otp" | "forgot" | "reset"
  pendingEmail: "",
  previewMode: false,
  session: null,
  otpCooldownLeft: 0,
  otpCooldownTimer: null,
};

function stopOtpCooldown() {
  clearInterval(authState.otpCooldownTimer);
  authState.otpCooldownTimer = null;
  authState.otpCooldownLeft = 0;
  const btn = $("#resend-otp-btn");
  if (btn) {
    btn.disabled = false;
    btn.textContent = "Resend OTP";
  }
}

function startOtpCooldown(seconds = OTP_RESEND_COOLDOWN_SEC) {
  stopOtpCooldown();
  authState.otpCooldownLeft = seconds;
  const btn = $("#resend-otp-btn");
  if (!btn) return;

  const updateLabel = () => {
    if (authState.otpCooldownLeft > 0) {
      btn.disabled = true;
      btn.textContent = `Resend OTP (${authState.otpCooldownLeft}s)`;
    } else {
      stopOtpCooldown();
    }
  };

  updateLabel();
  authState.otpCooldownTimer = setInterval(() => {
    authState.otpCooldownLeft -= 1;
    updateLabel();
  }, 1000);
}

function setAuthAlert(message = "", type = "error") {
  const el = $("#auth-alert");
  if (!message) {
    el.hidden = true;
    el.textContent = "";
    el.className = "auth-alert";
    return;
  }
  el.textContent = message;
  el.className = `auth-alert ${type}`;
  el.hidden = false;
}

function setAuthView(view) {
  authState.view = view;
  setAuthAlert("");
  $("#login-verify-unverified-btn").hidden = true;

  const forms = {
    login: $("#login-form"),
    register: $("#register-form"),
    otp: $("#otp-form"),
    forgot: $("#forgot-form"),
    reset: $("#reset-password-form"),
  };

  Object.entries(forms).forEach(([key, form]) => {
    form.hidden = key !== view;
  });

  const showTabs = view === "login" || view === "register";
  $("#auth-tabs").hidden = !showTabs;
  $$(".auth-tab").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.authView === view);
  });

  if (view === "otp") {
    $("#otp-email-label").textContent = `Enter the 6-digit OTP sent to ${authState.pendingEmail || "your email"}.`;
    $("#otp-code").value = "";
    $("#otp-code").focus();
  } else {
    stopOtpCooldown();
  }
}

function showLandingPage() {
  $("#app-shell").hidden = true;
  $("#auth-screen").hidden = true;
  const landing = $("#landing-page");
  if (landing) landing.hidden = false;
  window.scrollTo({ top: 0, behavior: "instant" });
}

function showAuthScreen(view = "login") {
  const landing = $("#landing-page");
  if (landing) landing.hidden = true;
  $("#app-shell").hidden = true;
  $("#auth-screen").hidden = false;
  $("#auth-setup-banner").hidden = isAuthReady();
  setAuthView(view);
}

async function showAppShell(user = null) {
  const landing = $("#landing-page");
  if (landing) landing.hidden = true;
  $("#auth-screen").hidden = true;
  $("#app-shell").hidden = false;

  if (user?.email) {
    const email = user.email;
    const fullName = user.user_metadata?.full_name?.trim();
    const displayName = fullName || email.split("@")[0];
    const initials = displayName
      .split(/\s+/)
      .map((part) => part[0])
      .join("")
      .slice(0, 2)
      .toUpperCase();
    $("#user-avatar").textContent = initials || "CS";
    $("#user-display-name").textContent = displayName;
    $("#user-display-email").textContent = email;
    $("#signout-btn").textContent = "Sign Out";
    $("#reset-demo-btn").hidden = true;

    try {
      const remote = await fetchUserComplaints(user.id);
      if (Array.isArray(remote)) {
        state.complaints = remote;
        state.selectedId = remote[0]?.id ?? null;
      }
    } catch (err) {
      showToast(`Could not load complaints from Supabase yet (run backend/supabase_schema.sql).`);
    }
  } else {
    $("#user-avatar").textContent = "CG";
    $("#user-display-name").textContent = "Citizen Reporter";
    $("#user-display-email").textContent = "Preview Mode";
    $("#signout-btn").textContent = "Sign In / Switch";
    $("#reset-demo-btn").hidden = false;
    state.complaints = loadComplaints();
    state.selectedId = state.complaints[0]?.id ?? null;
  }

  ensureMapsInitialized();
  const hashPage = window.location.hash.replace(/^#/, "");
  if (PAGE_META[hashPage] && hashPage !== state.activePage) {
    navigate(hashPage);
  }
  renderAll();
  refreshNotifications({ user, showToast });
}

function setBusy(btnSelector, busy, busyLabel, defaultLabel) {
  const btn = $(btnSelector);
  if (!btn) return;
  btn.disabled = busy;
  btn.textContent = busy ? busyLabel : defaultLabel;
}

function setupAuthEvents() {
  $$(".auth-tab").forEach((tab) => {
    tab.addEventListener("click", () => setAuthView(tab.dataset.authView));
  });

  $("#goto-forgot-btn").addEventListener("click", () => {
    $("#forgot-email").value = $("#login-email").value.trim();
    setAuthView("forgot");
  });

  $("#forgot-back-btn").addEventListener("click", () => setAuthView("login"));
  $("#otp-back-btn").addEventListener("click", () => setAuthView("login"));

  $("#continue-preview-btn").addEventListener("click", () => {
    authState.previewMode = true;
    showAppShell(null);
    showToast("Opened in Preview Mode. Add Supabase keys in frontend/config.js to enable live login.");
  });

  // 1. Login (verified users: email + password only, no OTP)
  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    setAuthAlert("");
    $("#login-verify-unverified-btn").hidden = true;

    const email = $("#login-email").value.trim();
    const password = $("#login-password").value;

    setBusy("#login-submit-btn", true, "Signing in...", "Sign In");
    const res = await loginWithPassword(email, password);
    $("#login-password").value = ""; // Never retain password in DOM
    setBusy("#login-submit-btn", false, "Signing in...", "Sign In");

    if (!res.ok) {
      setAuthAlert(res.error.message, "error");
      if (res.error.code === "unverified_email") {
        authState.pendingEmail = email;
        $("#login-verify-unverified-btn").hidden = false;
      }
      return;
    }

    authState.session = res.session;
    authState.previewMode = false;
    showAppShell(res.user);
    showToast("Signed in successfully.");
  });

  // Unverified email shortcut from Login -> resend OTP & open OTP screen
  $("#login-verify-unverified-btn").addEventListener("click", async () => {
    const email = authState.pendingEmail || $("#login-email").value.trim();
    if (!email) return;

    setBusy("#login-verify-unverified-btn", true, "Sending OTP...", "Resend OTP & Verify Email");
    const res = await resendRegistrationOtp(email);
    setBusy("#login-verify-unverified-btn", false, "Sending OTP...", "Resend OTP & Verify Email");

    if (!res.ok) {
      setAuthAlert(res.error.message, "error");
      return;
    }

    authState.pendingEmail = email;
    setAuthView("otp");
    startOtpCooldown();
    setAuthAlert("A fresh 6-digit verification OTP has been sent to your email.", "info");
  });

  // 2. Register (name + email + password -> one-time 6-digit OTP verification)
  $("#register-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    setAuthAlert("");

    const name = $("#reg-name").value.trim();
    const email = $("#reg-email").value.trim();
    const password = $("#reg-password").value;
    const confirm = $("#reg-confirm").value;

    if (!name) {
      setAuthAlert("Please enter your name.", "error");
      return;
    }

    const strengthError = validatePasswordStrength(password);
    if (strengthError) {
      setAuthAlert(strengthError, "error");
      return;
    }
    if (password !== confirm) {
      setAuthAlert("Passwords do not match.", "error");
      return;
    }

    setBusy("#register-submit-btn", true, "Sending OTP...", "Send 6-Digit OTP");
    const res = await registerWithEmail(name, email, password);
    $("#reg-password").value = "";
    $("#reg-confirm").value = "";
    setBusy("#register-submit-btn", false, "Sending OTP...", "Send 6-Digit OTP");

    if (!res.ok) {
      setAuthAlert(res.error.message, "error");
      return;
    }

    if (res.needsOtp) {
      authState.pendingEmail = email;
      setAuthView("otp");
      startOtpCooldown();
      setAuthAlert("6-digit OTP sent! Check your email inbox and enter the code below.", "success");
    } else if (res.session) {
      authState.session = res.session;
      showAppShell(res.user);
      showToast("Account created and signed in.");
    }
  });

  // Keep OTP input strictly numeric (max 6 digits)
  $("#otp-code").addEventListener("input", (e) => {
    e.target.value = e.target.value.replace(/\D/g, "").slice(0, 6);
  });

  // 3. Initial 6-Digit Email OTP Verification (one-time activation)
  $("#otp-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    setAuthAlert("");

    const token = $("#otp-code").value.replace(/\D/g, "").trim();
    if (!/^\d{6}$/.test(token)) {
      setAuthAlert("Please enter the 6-digit numeric OTP sent to your email.", "error");
      return;
    }

    setBusy("#otp-submit-btn", true, "Verifying...", "Verify & Activate Account");
    const res = await verifyRegistrationOtp(authState.pendingEmail, token);
    setBusy("#otp-submit-btn", false, "Verifying...", "Verify & Activate Account");

    if (!res.ok) {
      setAuthAlert(res.error.message, "error");
      return;
    }

    $("#otp-code").value = "";
    stopOtpCooldown();
    authState.session = res.session;
    authState.previewMode = false;
    showAppShell(res.user);
    showToast("Email verified! Welcome to CleanStreet.");
  });

  // Resend OTP (with 60s countdown timer)
  $("#resend-otp-btn").addEventListener("click", async () => {
    if (!authState.pendingEmail || authState.otpCooldownLeft > 0) return;
    setBusy("#resend-otp-btn", true, "Sending...", "Resend OTP");
    const res = await resendRegistrationOtp(authState.pendingEmail);

    if (!res.ok) {
      setBusy("#resend-otp-btn", false, "Sending...", "Resend OTP");
      setAuthAlert(res.error.message, "error");
      return;
    }
    startOtpCooldown();
    setAuthAlert("A new 6-digit OTP has been sent to your email.", "success");
  });

  // 4. Forgot Password (email-based secure reset)
  $("#forgot-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    setAuthAlert("");

    const email = $("#forgot-email").value.trim();
    setBusy("#forgot-submit-btn", true, "Sending email...", "Send Reset Email");
    const res = await sendPasswordReset(email);
    setBusy("#forgot-submit-btn", false, "Sending email...", "Send Reset Email");

    if (!res.ok) {
      setAuthAlert(res.error.message, "error");
      return;
    }

    setAuthAlert("Password reset link sent! Check your email to set a new password.", "success");
  });

  // 5. Complete Password Recovery
  $("#reset-password-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    setAuthAlert("");

    const newPwd = $("#new-password").value;
    const confirmPwd = $("#new-password-confirm").value;

    const strengthError = validatePasswordStrength(newPwd);
    if (strengthError) {
      setAuthAlert(strengthError, "error");
      return;
    }
    if (newPwd !== confirmPwd) {
      setAuthAlert("Passwords do not match.", "error");
      return;
    }

    setBusy("#reset-submit-btn", true, "Updating...", "Update Password");
    const res = await updateUserPassword(newPwd);
    $("#new-password").value = "";
    $("#new-password-confirm").value = "";
    setBusy("#reset-submit-btn", false, "Updating...", "Update Password");

    if (!res.ok) {
      setAuthAlert(res.error.message, "error");
      return;
    }

    showAppShell(res.user);
    showToast("Password updated successfully.");
  });

  // Sign Out -> returns to public landing page
  $("#signout-btn").addEventListener("click", async () => {
    if (isAuthReady() && authState.session) {
      await logoutUser();
      authState.session = null;
      showLandingPage();
      showToast("Signed out.");
    } else {
      authState.previewMode = false;
      showLandingPage();
    }
  });

  $("#auth-back-home-btn")?.addEventListener("click", () => showLandingPage());

  // Optional after-cleanup photos in Verification Modal
  $("#ack-photo-input")?.addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []).slice(0, 3);
    ackPhotoDataUrls = [];
    for (const file of files) {
      const url = await createThumbnailDataUrl(file);
      if (url) ackPhotoDataUrls.push(url);
    }
    const prev = $("#ack-photo-preview");
    if (prev) {
      prev.innerHTML = ackPhotoDataUrls
        .map((u) => `<img src="${escapeHtml(u)}" alt="Verification preview" />`)
        .join("");
    }
  });
}

async function initAuthAndApp() {
  setupEvents();
  setupAuthEvents();
  initLandingPage({ onOpenAuth: (mode) => showAuthScreen(mode) });
  initNearbyFilters();
  initNotificationsUI({
    getUser: () => authState.session?.user || null,
    showToast,
    onOpenTrack: (code) => {
      const comp = state.complaints.find((c) => c.id === code);
      if (comp) openTrackModal({ complaint: comp, user: authState.session?.user || null });
    },
  });
  initTrackingAndFollowupUI({
    getUser: () => authState.session?.user || null,
    showToast,
    onLocalSave: () => saveComplaints(state.complaints),
  });

  if (!isAuthReady()) {
    showLandingPage();
    return;
  }

  subscribeAuthChanges((event, session) => {
    authState.session = session;
    if (event === "PASSWORD_RECOVERY") {
      showAuthScreen("reset");
      setAuthAlert("Recovery link verified. Choose a new password below.", "info");
      return;
    }
    if (session?.user) {
      showAppShell(session.user);
    } else if (!authState.previewMode) {
      showLandingPage();
    }
  });

  const existing = await getActiveSession();
  if (existing?.user) {
    authState.session = existing;
    showAppShell(existing.user);
  } else {
    showLandingPage();
  }
}

initAuthAndApp();
