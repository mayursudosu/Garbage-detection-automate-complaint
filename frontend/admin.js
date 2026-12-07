const SUPA_URL = window.__SUPABASE_URL__ || "";
const SUPA_KEY = window.__SUPABASE_ANON_KEY__ || "";
const db = SUPA_URL && SUPA_KEY ? window.supabase.createClient(SUPA_URL, SUPA_KEY) : null;

const SESSION_KEY = "cleanstreet_admin_session";
let session = null;

const STATUS_LABEL = {
  ongoing: "Ongoing",
  awaiting_ack: "Awaiting Ack",
  reopened: "Reopened",
  resolved: "Resolved",
  closed_unverified: "Closed",
};
const PRIORITY_LABEL = {
  high: "High",
  medium: "Medium",
  low: "Low",
  not_rated: "Needs Review",
};
const DRAFT_LABEL = { none: "No draft", draft: "Draft", approved: "Approved", filed: "Filed" };

const $ = (sel) => document.querySelector(sel);

/* ---------------------------------------------------------------- helpers */

function show(el, text, ok = false) {
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("alert-ok", ok);
  el.hidden = false;
}
function hide(el) {
  if (el) el.hidden = true;
}
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._h);
  toast._h = setTimeout(() => (t.hidden = true), 2600);
}
const AMP = "&";
const ESC_CHARS = { 38: AMP + "amp;", 60: AMP + "lt;", 62: AMP + "gt;", 34: AMP + "quot;", 39: AMP + "#39;" };
function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ESC_CHARS[c.charCodeAt(0)]);
}
function fmtDate(v) {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}
function badge(cls, label) {
  return `<span class="badge badge-${esc(cls)}">${esc(label)}</span>`;
}
function rowSpan(cols) {
  return `<tr><td colspan="${cols}" class="muted">No records found.</td></tr>`;
}

async function rpc(name, params) {
  if (!db) throw new Error("Supabase is not configured (check .env / env.js).");
  const { data, error } = await db.rpc(name, { p_token: session?.token, ...params });
  if (error) {
    if (/session expired or invalid/i.test(error.message)) {
      exitApp();
      show($("#login-alert"), "Your session expired. Please sign in again.");
    }
    throw new Error(error.message);
  }
  return data;
}

async function signedUrls(paths) {
  const list = (paths || []).filter(Boolean);
  if (!list.length) return {};
  // Admins have no Supabase auth user, so storage RLS would refuse them.
  // serve_frontend.py verifies the session token and signs with the service key.
  try {
    const resp = await fetch("/admin-api/sign-photos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: session?.token, paths: list }),
    });
    if (!resp.ok) return {};
    return (await resp.json()).urls || {};
  } catch {
    return {};
  }
}

/* ---------------------------------------------------------------- session */

function saveSession(username, token) {
  sessionStorage.setItem(SESSION_KEY, JSON.stringify({ username, token }));
}
function loadSession() {
  try {
    return JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
  } catch {
    return null;
  }
}
function clearSession() {
  sessionStorage.removeItem(SESSION_KEY);
}

function enterApp(name) {
  $("#admin-login").hidden = true;
  $("#admin-app").hidden = false;
  $("#admin-name").textContent = name;
  $("#admin-avatar").textContent = (name || "A").slice(0, 1).toUpperCase();
  showView("overview");
}
function exitApp() {
  if (db && session?.token) db.rpc("admin_logout", { p_token: session.token }).then(() => {}, () => {});
  clearSession();
  session = null;
  $("#admin-app").hidden = true;
  $("#admin-login").hidden = false;
  $("#admin-password").value = "";
}

/* ---------------------------------------------------------------- views */

const VIEWS = {
  overview: { title: "Overview", sub: "City-wide complaint monitoring" },
  complaints: { title: "All Complaints", sub: "Every complaint filed by every citizen" },
  users: { title: "Citizens", sub: "Registered accounts and their complaint activity" },
  admins: { title: "Administrators", sub: "Control Room access accounts" },
};

function showView(name) {
  document.querySelectorAll(".side-link").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
  Object.keys(VIEWS).forEach((v) => {
    const section = $("#view-" + v);
    if (section) section.hidden = v !== name;
  });
  $("#view-title").textContent = VIEWS[name].title;
  $("#view-sub").textContent = VIEWS[name].sub;
  hide($("#app-alert"));

  if (name === "overview") loadOverview();
  if (name === "complaints") loadComplaints();
  if (name === "users") loadUsers();
  if (name === "admins") loadAdmins();
}

/* ---------------------------------------------------------------- overview */

let allComplaints = [];
let userCache = [];

async function loadOverview() {
  try {
    const [complaints, users] = await Promise.all([
      rpc("admin_list_complaints", {}),
      rpc("admin_list_users", {}),
    ]);
    allComplaints = complaints || [];
    userCache = users || [];
    renderStats(allComplaints, userCache);
    renderRecent(allComplaints.slice(0, 8));
  } catch (err) {
    show($("#app-alert"), err.message);
  }
}

function renderStats(complaints, users) {
  const total = complaints.length;
  const open = complaints.filter((c) => ["ongoing", "awaiting_ack", "reopened"].includes(c.status)).length;
  const resolved = complaints.filter((c) => ["resolved", "closed_unverified"].includes(c.status)).length;
  const high = complaints.filter((c) => c.priority === "high").length;
  const stats = [
    { label: "Citizens", value: users.length, note: "registered accounts", accent: true },
    { label: "Complaints", value: total, note: "all time" },
    { label: "Open cases", value: open, note: `${resolved} resolved` },
    { label: "High priority", value: high, note: "flagged by AI" },
  ];
  $("#stat-grid").innerHTML = stats
    .map(
      (s) => `
      <div class="stat-card${s.accent ? " accent" : ""}">
        <div class="stat-label">${esc(s.label)}</div>
        <div class="stat-value">${s.value}</div>
        <div class="stat-note">${esc(s.note)}</div>
      </div>`
    )
    .join("");
}

/* ---------------------------------------------------------------- tables */

function complaintRow(c) {
  return `
    <tr class="clickable" data-code="${esc(c.code)}">
      <td class="code-cell">${esc(c.code)}${c.duplicate_of ? badge("duplicate", `dup of ${c.duplicate_of_code || "?"}`) : ""}</td>
      <td>${badge(c.priority, PRIORITY_LABEL[c.priority] || c.priority)}</td>
      <td>${badge(c.status, STATUS_LABEL[c.status] || c.status)}</td>
      <td>${badge(c.draft_status || "none", DRAFT_LABEL[c.draft_status] || c.draft_status || "none")}</td>
      <td>${esc(c.ward || "—")}</td>
      <td>${esc(c.address || "—")}</td>
      <td>${esc(fmtDate(c.created_at))}</td>
    </tr>`;
}

function renderRecent(list) {
  const table = $("#recent-table");
  if (!list.length) {
    table.innerHTML = `<tbody>${rowSpan(7)}</tbody>`;
    return;
  }
  table.innerHTML = `
    <thead><tr>
      <th>Code</th><th>Priority</th><th>Status</th><th>Draft</th><th>Ward</th><th>Address</th><th>Filed</th>
    </tr></thead>
    <tbody>${list.map(complaintRow).join("")}</tbody>`;
  table.querySelectorAll("tr.clickable").forEach((tr) =>
    tr.addEventListener("click", () => openDetail(tr.dataset.code))
  );
}

let complaintFilters = { search: "", status: "", priority: "", draft: "" };

async function loadComplaints() {
  try {
    if (!allComplaints.length) allComplaints = (await rpc("admin_list_complaints", {})) || [];
    let list = allComplaints;
    const f = complaintFilters;
    if (f.status) list = list.filter((c) => c.status === f.status);
    if (f.priority) list = list.filter((c) => c.priority === f.priority);
    if (f.draft) list = list.filter((c) => (c.draft_status || "none") === f.draft);
    if (f.search) {
      const q = f.search.toLowerCase();
      list = list.filter((c) =>
        [c.code, c.address, c.ward, c.title].filter(Boolean).some((v) => v.toLowerCase().includes(q))
      );
    }
    renderComplaintTable(list);
  } catch (err) {
    show($("#app-alert"), err.message);
  }
}

function renderComplaintTable(list) {
  const table = $("#complaints-table");
  if (!list.length) {
    table.innerHTML = `<tbody>${rowSpan(7)}</tbody>`;
    $("#complaints-count").textContent = "";
    return;
  }
  table.innerHTML = `
    <thead><tr>
      <th>Code</th><th>Priority</th><th>Status</th><th>Draft</th><th>Ward</th><th>Address</th><th>Filed</th>
    </tr></thead>
    <tbody>${list.map(complaintRow).join("")}</tbody>`;
  $("#complaints-count").textContent = `${list.length} complaint${list.length === 1 ? "" : "s"} shown`;
  table.querySelectorAll("tr.clickable").forEach((tr) =>
    tr.addEventListener("click", () => openDetail(tr.dataset.code))
  );
}

async function loadUsers() {
  try {
    const users = (await rpc("admin_list_users", {})) || [];
    const table = $("#users-table");
    $("#users-count").textContent = `${users.length} account${users.length === 1 ? "" : "s"}`;
    if (!users.length) {
      table.innerHTML = `<tbody>${rowSpan(6)}</tbody>`;
      return;
    }
    table.innerHTML = `
      <thead><tr>
        <th>Citizen</th><th>Signed up</th><th>Last sign-in</th><th>Complaints</th><th>Open</th><th>Resolved</th><th></th>
      </tr></thead>
      <tbody>
        ${users
          .map(
            (u) => `
          <tr>
            <td><span class="link-cell">${esc(u.user_email || u.user_id)}</span></td>
            <td>${esc(fmtDate(u.signed_up_at))}</td>
            <td>${esc(fmtDate(u.last_signed_in))}</td>
            <td>${u.complaint_count}</td>
            <td>${u.open_complaints}</td>
            <td>${u.resolved_complaints}</td>
            <td><button class="btn btn-outline btn-sm" data-user="${esc(u.user_id)}" type="button">View complaints</button></td>
          </tr>`
          )
          .join("")}
      </tbody>`;
    table.querySelectorAll("[data-user]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const uid = btn.dataset.user;
        allComplaints = (await rpc("admin_list_complaints", { p_user_id: uid })) || [];
        showView("complaints");
        renderComplaintTable(allComplaints);
        $("#complaints-count").textContent += " · filtered to one citizen";
      })
    );
  } catch (err) {
    show($("#app-alert"), err.message);
  }
}

async function loadAdmins() {
  try {
    const admins = (await rpc("admin_list_admins", {})) || [];
    const table = $("#admins-table");
    table.innerHTML = `
      <thead><tr><th>Username</th><th>Created</th></tr></thead>
      <tbody>
        ${
          admins.length
            ? admins
                .map(
                  (a) => `
          <tr>
            <td class="code-cell">${esc(a.admin_name)}${a.admin_name === session.username ? " · you" : ""}</td>
            <td>${esc(fmtDate(a.admin_created_at))}</td>
          </tr>`
                )
                .join("")
            : rowSpan(2)
        }
      </tbody>`;
  } catch (err) {
    show($("#app-alert"), err.message);
  }
}

/* ---------------------------------------------------------------- detail */

async function openDetail(code) {
  const c = allComplaints.find((x) => x.code === code);
  if (!c) return;
  $("#detail-title").textContent = `${c.code} · ${c.title || "Complaint"}`;
  const body = $("#detail-body");
  const foot = $("#detail-foot");
  body.innerHTML = `<p class="muted">Loading…</p>`;
  foot.innerHTML = "";
  $("#detail-modal").hidden = false;

  try {
    const photos = Array.isArray(c.photo_paths) && c.photo_paths.length ? c.photo_paths : c.photo_path ? [c.photo_path] : [];
    const ai = c.ai_result || {};
    const overlayPath = ai.overlay_remote_path;
    const urls = await signedUrls([...photos, overlayPath].filter(Boolean));
    const loc = c.location || {};

    if (!userCache.length) userCache = (await rpc("admin_list_users", {})) || [];
    const owner = userCache.find((u) => u.user_id === c.user_id);
    const draft = c.complaint_draft || null;
    const fields = draft?.fields || {};

    const items = [
      ["Status", badge(c.status, STATUS_LABEL[c.status] || c.status)],
      ["AI priority", badge(c.priority, PRIORITY_LABEL[c.priority] || c.priority)],
      ["Processing", badge(c.processing_status || "pending", c.processing_status || "pending")],
      ["Piles detected", esc(c.ai_result?.pile_count ?? "—")],
      ["Ward", esc(c.ward || "—")],
      ["Address", esc(c.address || "—")],
      [
        "GPS",
        loc.lat != null
          ? `<a class="link-cell" target="_blank" rel="noopener" href="https://www.google.com/maps?q=${loc.lat},${loc.lon}">${loc.lat}, ${loc.lon}</a> (${loc.source || "unknown"})`
          : "—",
      ],
      ["Filed by", esc(owner?.user_email || c.user_id)],
      ["Photos", `${photos.length || 0} photo${photos.length === 1 ? "" : "s"}`],
      ["Draft", badge(c.draft_status || "none", DRAFT_LABEL[c.draft_status] || "none")],
      ["Needs review", c.needs_review ? "Yes — check manually" : "No"],
      [
        "Auto e-mail",
        (() => {
          const st = c.email_status || "none";
          if (st === "sent")
            return `${badge("resolved", c.email_test_mode ? "Test sent" : "Sent")} to ${esc(c.email_to)}${
              c.email_test_mode ? ` (intended: ${esc(c.email_intended_to || "—")})` : ""
            } · ${esc(fmtDate(c.email_sent_at))}`;
          if (st === "failed" || st === "skipped")
            return `${badge("high", st)} ${esc(c.email_error || "")}`;
          if (st === "queued" || st === "sending")
            return `${badge("ongoing", st)}${c.email_attempts ? ` · attempt ${esc(c.email_attempts)}` : ""}`;
          return "—";
        })(),
      ],
      [
        "Duplicate of",
        c.duplicate_of
          ? `<a href="#" class="link-cell" data-open-code="${esc(c.duplicate_of_code || "")}">${esc(c.duplicate_of_code || c.duplicate_of)}</a>${
              c.duplicate_distance_m != null ? ` (${esc(Math.round(c.duplicate_distance_m))} m away)` : ""
            }`
          : "—",
      ],
      [
        "Linked reports",
        (() => {
          const linked = allComplaints.filter((d) => d.duplicate_of === c.id);
          return linked.length
            ? linked.map((d) => `<a href="#" class="link-cell" data-open-code="${esc(d.code)}">${esc(d.code)}</a>`).join(", ") +
                " · status changes apply to these too"
            : "—";
        })(),
      ],
      ["Submitted", esc(fmtDate(c.created_at))],
      ["Last update", esc(fmtDate(c.updated_at))],
    ];

    const aiSection = ai.photos?.length
      ? `
      <div class="detail-section">
        <h3>AI analysis (per photo)</h3>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Photo</th><th>Piles</th><th>Priority</th><th>Coverage</th></tr></thead>
          <tbody>
            ${ai.photos
              .map(
                (p, i) => `
              <tr>
                <td>${i + 1}</td>
                <td>${p.pile_count ?? "—"}</td>
                <td>${badge(p.priority || "not_rated", PRIORITY_LABEL[p.priority] || p.priority || "—")}</td>
                <td>${p.coverage_percent ?? p.area_ratio ?? "—"}</td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table></div>
      </div>`
      : "";

    const draftSection = draft
      ? `
      <div class="detail-section">
        <h3>Citizen draft${fields.ward_name ? ` · ${esc(fields.ward_number ? fields.ward_number + " - " : "")}${esc(fields.ward_name)}` : ""}</h3>
        <p style="font-weight:700; margin-bottom:6px;">${esc(draft.subject || "")}</p>
        <div class="letter">${esc(draft.body || "")}</div>
        ${
          draft.review_reasons?.length
            ? `<ul class="reason-list" style="margin-top:10px;">${draft.review_reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>`
            : ""
        }
      </div>`
      : "";

    body.innerHTML = `
      <div class="detail-grid">
        ${items.map(([label, value]) => `<div class="detail-item"><div class="detail-label">${esc(label)}</div><div class="detail-value">${value}</div></div>`).join("")}
      </div>
      ${
        photos.length || overlayPath
          ? `<div class="detail-section"><h3>Photos</h3><div class="photo-row">
              ${photos
                .map(
                  (p, i) => `<figure>
                    ${urls[p] ? `<img src="${esc(urls[p])}" alt="Complaint photo ${i + 1}" data-full="${esc(urls[p])}" loading="lazy" />` : ""}
                    <figcaption>Site photo ${i + 1}${photos.length > 1 ? ` of ${photos.length}` : ""}</figcaption>
                  </figure>`
                )
                .join("")}
              ${
                overlayPath && urls[overlayPath]
                  ? `<figure><img src="${esc(urls[overlayPath])}" alt="AI overlay" data-full="${esc(urls[overlayPath])}" loading="lazy" /><figcaption>AI detection overlay</figcaption></figure>`
                  : ""
              }
            </div></div>`
          : ""
      }
      ${aiSection}
      ${draftSection}
      ${
        c.authority_note
          ? `<div class="detail-section"><h3>Authority note</h3><p>${esc(c.authority_note)}</p></div>`
          : ""
      }`;

    body.querySelectorAll("img[data-full]").forEach((img) =>
      img.addEventListener("click", () => window.open(img.dataset.full, "_blank", "noopener"))
    );

    const statuses = [
      ["ongoing", "Revert to Ongoing"],
      ["reopened", "Reopen"],
      ["resolved", "Mark Resolved"],
      ["closed_unverified", "Close"],
    ];
    foot.innerHTML = `
      <div class="status-actions">
        ${statuses
          .filter(([s]) => s !== c.status)
          .map(
            ([s, label]) =>
              `<button class="btn btn-sm ${s === "resolved" ? "btn-primary" : "btn-outline"}" data-status="${s}" type="button">${esc(label)}</button>`
          )
          .join("")}
      </div>`;
    foot.querySelectorAll("[data-status]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await rpc("admin_set_status", { p_code: c.code, p_new_status: btn.dataset.status });
          toast(`${c.code} → ${STATUS_LABEL[btn.dataset.status]}`);
          $("#detail-modal").hidden = true;
          allComplaints = [];
          showView($("#view-complaints").hidden ? "overview" : "complaints");
        } catch (err) {
          show($("#app-alert"), err.message);
          btn.disabled = false;
        }
      })
    );
  } catch (err) {
    body.innerHTML = `<div class="alert">${esc(err.message)}</div>`;
  }
}

/* ---------------------------------------------------------------- events */

$("#admin-login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("#login-submit");
  const username = $("#admin-username").value.trim();
  const password = $("#admin-password").value;
  hide($("#login-alert"));
  if (!db) return show($("#login-alert"), "Supabase is not configured — start the app via serve_frontend.py with a valid .env.");
  btn.disabled = true;
  btn.textContent = "Signing in…";
  try {
    const { data, error } = await db.rpc("admin_authenticate", { p_username: username, p_password: password });
    if (error) throw new Error(error.message);
    const row = data?.[0];
    if (!row || row.error || !row.session_token) throw new Error(row?.error || "Invalid username or password.");
    session = { username: row.admin_name, token: row.session_token };
    saveSession(session.username, session.token);
    $("#admin-password").value = "";
    enterApp(session.username);
  } catch (err) {
    show($("#login-alert"), err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Sign in to Control Room";
  }
});

$("#side-nav").addEventListener("click", (e) => {
  const btn = e.target.closest(".side-link");
  if (btn) showView(btn.dataset.view);
});
document.querySelectorAll("[data-goto]").forEach((b) =>
  b.addEventListener("click", () => showView(b.dataset.goto))
);
$("#admin-signout").addEventListener("click", exitApp);
// Links between a duplicate and its original inside the detail panel
$("#detail-body").addEventListener("click", (e) => {
  const link = e.target.closest("[data-open-code]");
  if (!link) return;
  e.preventDefault();
  if (link.dataset.openCode) openDetail(link.dataset.openCode);
});
$("#detail-close").addEventListener("click", () => ($("#detail-modal").hidden = true));
$("#detail-modal").addEventListener("click", (e) => {
  if (e.target.id === "detail-modal") $("#detail-modal").hidden = true;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") $("#detail-modal").hidden = true;
});

let searchTimer;
$("#complaint-search").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    complaintFilters.search = e.target.value.trim();
    loadComplaints();
  }, 250);
});
$("#filter-status").addEventListener("change", (e) => {
  complaintFilters.status = e.target.value;
  loadComplaints();
});
$("#filter-priority").addEventListener("change", (e) => {
  complaintFilters.priority = e.target.value;
  loadComplaints();
});
$("#filter-draft").addEventListener("change", (e) => {
  complaintFilters.draft = e.target.value;
  loadComplaints();
});

$("#add-admin-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const alertBox = $("#admin-form-alert");
  hide(alertBox);
  const username = $("#new-admin-user").value.trim();
  const password = $("#new-admin-pass").value;
  try {
    const ok = await rpc("admin_create_admin", { p_new_username: username, p_new_password: password });
    if (!ok) throw new Error("That username already exists.");
    show(alertBox, `Administrator "${username}" created.`, true);
    $("#add-admin-form").reset();
    loadAdmins();
  } catch (err) {
    show(alertBox, err.message);
  }
});

/* ---------------------------------------------------------------- boot */

(function boot() {
  const saved = loadSession();
  if (!saved?.token || !db) {
    clearSession();
    return;
  }
  db.rpc("admin_whoami", { p_token: saved.token }).then(({ data, error }) => {
    if (error || !data?.length) {
      clearSession();
      return;
    }
    session = { username: data[0].admin_name, token: saved.token };
    enterApp(session.username);
  });
})();
