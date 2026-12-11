const SUPA_URL = window.__SUPABASE_URL__ || "";
const SUPA_KEY = window.__SUPABASE_ANON_KEY__ || "";
const db =
  SUPA_URL && SUPA_KEY && window.supabase?.createClient
    ? window.supabase.createClient(SUPA_URL, SUPA_KEY)
    : null;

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
function rowSpan(cols, title = "No records found", sub = "") {
  return `<tr><td colspan="${cols}" class="empty-cell"><div class="empty-box"><strong>${esc(title)}</strong>${sub ? `<span class="small">${esc(sub)}</span>` : ""}</div></td></tr>`;
}
function loadingRow(cols, label = "Loading records…") {
  return `<tbody><tr><td colspan="${cols}" class="empty-cell"><span class="loading-bar"><span class="spinner" aria-hidden="true"></span>${esc(label)}</span></td></tr></tbody>`;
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
  map: { title: "Complaint Map", sub: "Geographic distribution, priority clusters, and ward filtering" },
  users: { title: "Citizens", sub: "Registered accounts and their complaint activity" },
  admins: { title: "Administrators", sub: "Control Room access accounts" },
};

let activeView = "overview";
let activeUserFilter = null;
let userSearchQuery = "";

function closeMobileNav() {
  $("#admin-side")?.classList.remove("open");
  const bd = $("#side-backdrop");
  if (bd) bd.hidden = true;
}

function showView(name) {
  activeView = name;
  closeMobileNav();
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
  if (name === "map") loadMapView();
  if (name === "users") loadUsers();
  if (name === "admins") loadAdmins();
}

/* ---------------------------------------------------------------- overview */

let allComplaints = [];
let userCache = [];

function updateNavOpenBadge(complaints) {
  const badgeEl = $("#nav-open-count");
  if (!badgeEl) return;
  const open = (complaints || []).filter((c) => ["ongoing", "awaiting_ack", "reopened"].includes(c.status)).length;
  badgeEl.textContent = open;
  badgeEl.hidden = open === 0;
}

async function loadOverview() {
  $("#recent-table").innerHTML = loadingRow(8, "Loading latest complaints…");
  try {
    const [complaints, users] = await Promise.all([
      rpc("admin_list_complaints", {}),
      rpc("admin_list_users", {}),
    ]);
    allComplaints = complaints || [];
    userCache = users || [];
    activeUserFilter = null;
    updateNavOpenBadge(allComplaints);
    renderStats(allComplaints, userCache);
    renderRecent(allComplaints.slice(0, 8));
  } catch (err) {
    show($("#app-alert"), err.message);
  }
}

const STAT_ICONS = {
  citizens: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
  complaints: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>`,
  open: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 15"/></svg>`,
  high: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
};

function renderStats(complaints, users) {
  const total = complaints.length;
  const open = complaints.filter((c) => ["ongoing", "awaiting_ack", "reopened"].includes(c.status)).length;
  const resolved = complaints.filter((c) => ["resolved", "closed_unverified"].includes(c.status)).length;
  const high = complaints.filter((c) => c.priority === "high").length;
  const pctResolved = total ? Math.round((resolved / total) * 100) : 0;

  const stats = [
    { label: "Citizens", value: users.length, note: "registered accounts", icon: STAT_ICONS.citizens, cls: "", action: "users" },
    { label: "Complaints", value: total, note: `${pctResolved}% resolved all time`, icon: STAT_ICONS.complaints, cls: "", action: "complaints" },
    { label: "Open cases", value: open, note: `${resolved} closed or resolved`, icon: STAT_ICONS.open, cls: "stat-open", action: "open" },
    { label: "High priority", value: high, note: "flagged by AI detector", icon: STAT_ICONS.high, cls: high > 0 ? "stat-high" : "", action: "high" },
  ];

  const grid = $("#stat-grid");
  grid.innerHTML = stats
    .map(
      (s) => `
      <div class="stat-card stat-clickable ${s.cls}" data-stat-action="${s.action}" tabindex="0" role="button">
        <div class="stat-head">
          <div class="stat-label">${esc(s.label)}</div>
          <div class="stat-icon" aria-hidden="true">${s.icon}</div>
        </div>
        <div class="stat-value">${s.value}</div>
        <div class="stat-note">${esc(s.note)}</div>
      </div>`
    )
    .join("");

  grid.querySelectorAll("[data-stat-action]").forEach((card) => {
    const go = () => {
      const act = card.dataset.statAction;
      if (act === "users") return showView("users");
      resetComplaintFilters();
      if (act === "open") {
        complaintFilters.status = "ongoing";
        $("#filter-status").value = "ongoing";
      } else if (act === "high") {
        complaintFilters.priority = "high";
        $("#filter-priority").value = "high";
      }
      showView("complaints");
    };
    card.addEventListener("click", go);
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        go();
      }
    });
  });
}

/* ---------------------------------------------------------------- tables */

function complaintRow(c) {
  const wardText = c.ward || "—";
  const addrText = c.address || "—";
  return `
    <tr class="clickable" data-code="${esc(c.code)}">
      <td class="code-cell">${esc(c.code)}${c.duplicate_of ? badge("duplicate", `dup of ${c.duplicate_of_code || "?"}`) : ""}</td>
      <td>${badge(c.priority, PRIORITY_LABEL[c.priority] || c.priority)}</td>
      <td>${badge(c.status, STATUS_LABEL[c.status] || c.status)}</td>
      <td>${badge(c.draft_status || "none", DRAFT_LABEL[c.draft_status] || c.draft_status || "none")}</td>
      <td class="ward-cell" title="${esc(wardText)}">${esc(wardText)}</td>
      <td class="addr-cell" title="${esc(addrText)}">${esc(addrText)}</td>
      <td class="date-cell">${esc(fmtDate(c.created_at))}</td>
      <td class="row-action">Inspect →</td>
    </tr>`;
}

function renderRecent(list) {
  const table = $("#recent-table");
  if (!list.length) {
    table.innerHTML = `<tbody>${rowSpan(8, "No complaints yet", "Citizen submissions will appear here once filed.")}</tbody>`;
    return;
  }
  table.innerHTML = `
    <thead><tr>
      <th>Code</th><th>Priority</th><th>Status</th><th>Draft</th><th>Ward</th><th>Address</th><th>Filed</th><th></th>
    </tr></thead>
    <tbody>${list.map(complaintRow).join("")}</tbody>`;
  table.querySelectorAll("tr.clickable").forEach((tr) =>
    tr.addEventListener("click", () => openDetail(tr.dataset.code))
  );
}

let complaintFilters = { search: "", status: "", priority: "", draft: "" };

function hasActiveComplaintFilters() {
  return Boolean(
    activeUserFilter ||
      complaintFilters.search ||
      complaintFilters.status ||
      complaintFilters.priority ||
      complaintFilters.draft
  );
}

function resetComplaintFilters() {
  complaintFilters = { search: "", status: "", priority: "", draft: "" };
  activeUserFilter = null;
  if ($("#complaint-search")) $("#complaint-search").value = "";
  if ($("#filter-status")) $("#filter-status").value = "";
  if ($("#filter-priority")) $("#filter-priority").value = "";
  if ($("#filter-draft")) $("#filter-draft").value = "";
}

async function loadComplaints(forceReload = false) {
  try {
    if (forceReload || !allComplaints.length) {
      $("#complaints-table").innerHTML = loadingRow(8, "Loading complaints…");
      const params = activeUserFilter ? { p_user_id: activeUserFilter } : {};
      allComplaints = (await rpc("admin_list_complaints", params)) || [];
      if (!activeUserFilter) updateNavOpenBadge(allComplaints);
    }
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
    const clearBtn = $("#clear-filters-btn");
    if (clearBtn) clearBtn.hidden = !hasActiveComplaintFilters();
    renderComplaintTable(list);
  } catch (err) {
    show($("#app-alert"), err.message);
  }
}

function renderComplaintTable(list) {
  const table = $("#complaints-table");
  if (!list.length) {
    table.innerHTML = `<tbody>${rowSpan(
      8,
      hasActiveComplaintFilters() ? "No matching complaints" : "No complaints found",
      hasActiveComplaintFilters() ? "Try adjusting or clearing your active filters." : "Citizen complaints will appear here once submitted."
    )}</tbody>`;
    $("#complaints-count").textContent = "0 complaints shown";
    return;
  }
  table.innerHTML = `
    <thead><tr>
      <th>Code</th><th>Priority</th><th>Status</th><th>Draft</th><th>Ward</th><th>Address</th><th>Filed</th><th></th>
    </tr></thead>
    <tbody>${list.map(complaintRow).join("")}</tbody>`;
  $("#complaints-count").textContent = `${list.length} complaint${list.length === 1 ? "" : "s"} shown${activeUserFilter ? " · filtered to one citizen" : ""}`;
  table.querySelectorAll("tr.clickable").forEach((tr) =>
    tr.addEventListener("click", () => openDetail(tr.dataset.code))
  );
}

function renderUsersTable(users) {
  const table = $("#users-table");
  const q = userSearchQuery.trim().toLowerCase();
  const filtered = q
    ? users.filter((u) => (u.user_email || u.user_id || "").toLowerCase().includes(q))
    : users;

  $("#users-count").textContent = `${filtered.length} of ${users.length} account${users.length === 1 ? "" : "s"}`;
  if (!filtered.length) {
    table.innerHTML = `<tbody>${rowSpan(7, q ? "No matching citizens" : "No citizens yet", q ? "Try a different email search." : "")}</tbody>`;
    return;
  }
  table.innerHTML = `
    <thead><tr>
      <th>Citizen</th><th>Signed up</th><th>Last sign-in</th><th>Complaints</th><th>Open</th><th>Resolved</th><th></th>
    </tr></thead>
    <tbody>
      ${filtered
        .map((u) => {
          const email = u.user_email || u.user_id;
          const initial = (email || "C").slice(0, 1).toUpperCase();
          return `
        <tr>
          <td>
            <div class="user-cell">
              <span class="mini-avatar" aria-hidden="true">${esc(initial)}</span>
              <span class="link-cell">${esc(email)}</span>
            </div>
          </td>
          <td class="date-cell">${esc(fmtDate(u.signed_up_at))}</td>
          <td class="date-cell">${esc(fmtDate(u.last_signed_in))}</td>
          <td class="num"><strong>${u.complaint_count}</strong></td>
          <td class="num">${u.open_complaints > 0 ? badge("ongoing", u.open_complaints) : `<span class="muted">0</span>`}</td>
          <td class="num">${u.resolved_complaints > 0 ? badge("resolved", u.resolved_complaints) : `<span class="muted">0</span>`}</td>
          <td><button class="btn btn-outline btn-sm" data-user="${esc(u.user_id)}" type="button">View complaints</button></td>
        </tr>`;
        })
        .join("")}
    </tbody>`;
  table.querySelectorAll("[data-user]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      activeUserFilter = btn.dataset.user;
      allComplaints = (await rpc("admin_list_complaints", { p_user_id: activeUserFilter })) || [];
      showView("complaints");
    })
  );
}

async function loadUsers() {
  $("#users-table").innerHTML = loadingRow(7, "Loading citizens…");
  try {
    userCache = (await rpc("admin_list_users", {})) || [];
    renderUsersTable(userCache);
  } catch (err) {
    show($("#app-alert"), err.message);
  }
}

async function loadAdmins() {
  $("#admins-table").innerHTML = loadingRow(3, "Loading administrators…");
  try {
    const admins = (await rpc("admin_list_admins", {})) || [];
    const countEl = $("#admins-count");
    if (countEl) countEl.textContent = `${admins.length} administrator${admins.length === 1 ? "" : "s"} with Control Room access`;
    const table = $("#admins-table");
    table.innerHTML = `
      <thead><tr><th>Username</th><th>Role</th><th>Created</th></tr></thead>
      <tbody>
        ${
          admins.length
            ? admins
                .map((a) => {
                  const isYou = a.admin_name === session.username;
                  const initial = (a.admin_name || "A").slice(0, 1).toUpperCase();
                  return `
          <tr>
            <td>
              <div class="user-cell">
                <span class="mini-avatar" aria-hidden="true">${esc(initial)}</span>
                <span class="code-cell">${esc(a.admin_name)}</span>
                ${isYou ? `<span class="badge badge-you">You</span>` : ""}
              </div>
            </td>
            <td>${badge("approved", "Administrator")}</td>
            <td class="date-cell">${esc(fmtDate(a.admin_created_at))}</td>
          </tr>`;
                })
                .join("")
            : rowSpan(3, "No administrators found")
        }
      </tbody>`;
  } catch (err) {
    show($("#app-alert"), err.message);
  }
}

/* ---------------------------------------------------------------- admin map */

const MAP_PIN_COLORS = {
  high: "#B83227",
  medium: "#C89B1E",
  low: "#728E6D",
  not_rated: "#8E9790",
};

let adminMap = null;
let mapFilters = { status: "", priority: "", ward: "" };

function validCoords(c) {
  const lat = Number(c.lat ?? c.location?.lat);
  const lon = Number(c.lon ?? c.location?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180 || (lat === 0 && lon === 0)) return null;
  return { lat, lon };
}

function complaintsToGeoJSON(list) {
  const features = [];
  for (const c of list) {
    const pt = validCoords(c);
    if (!pt) continue;
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [pt.lon, pt.lat] },
      properties: {
        code: c.code,
        title: c.title || "Complaint",
        priority: c.priority || "not_rated",
        status: c.status || "ongoing",
        ward: c.ward || "",
        color: MAP_PIN_COLORS[c.priority] || MAP_PIN_COLORS.not_rated,
        radius: c.priority === "high" ? 10 : c.priority === "medium" ? 8.5 : 7.5,
      },
    });
  }
  return { type: "FeatureCollection", features };
}

class AdminComplaintMap {
  constructor(container, onSelectCode) {
    this.container = container;
    this.onSelectCode = onSelectCode;
    this.complaints = [];
    this.map = null;
    this.ready = false;
    this.useFallback = false;
    this.init();
  }

  init() {
    this.container.innerHTML = "";
    if (typeof window.maplibregl === "undefined") {
      this.useFallback = true;
      this.renderFallback();
      return;
    }

    const pill = document.createElement("div");
    pill.className = "map-mode-pill";
    pill.textContent = "Live Map · OpenFreeMap";
    this.container.appendChild(pill);

    const mapDiv = document.createElement("div");
    mapDiv.style.width = "100%";
    mapDiv.style.height = "100%";
    this.container.appendChild(mapDiv);

    try {
      this.map = new window.maplibregl.Map({
        container: mapDiv,
        style: "https://tiles.openfreemap.org/styles/liberty",
        center: [77.5946, 12.9716],
        zoom: 11.5,
      });
      this.map.addControl(new window.maplibregl.NavigationControl(), "top-right");

      this.map.on("load", () => {
        this.ready = true;
        this.map.addSource("admin-complaints", {
          type: "geojson",
          data: complaintsToGeoJSON(this.complaints),
          cluster: true,
          clusterMaxZoom: 14,
          clusterRadius: 48,
        });

        this.map.addLayer({
          id: "clusters",
          type: "circle",
          source: "admin-complaints",
          filter: ["has", "point_count"],
          paint: {
            "circle-color": ["step", ["get", "point_count"], "#728E6D", 5, "#C89B1E", 15, "#15370D"],
            "circle-radius": ["step", ["get", "point_count"], 18, 5, 22, 15, 26],
            "circle-stroke-color": "#FFF2B4",
            "circle-stroke-width": 2.5,
          },
        });

        this.map.addLayer({
          id: "cluster-count",
          type: "symbol",
          source: "admin-complaints",
          filter: ["has", "point_count"],
          layout: {
            "text-field": ["get", "point_count_abbreviated"],
            "text-size": 12,
            "text-font": ["Noto Sans Bold"],
          },
          paint: { "text-color": "#FFFFFF" },
        });

        this.map.addLayer({
          id: "unclustered-point",
          type: "circle",
          source: "admin-complaints",
          filter: ["!", ["has", "point_count"]],
          paint: {
            "circle-color": ["get", "color"],
            "circle-radius": ["get", "radius"],
            "circle-stroke-color": "#FFFFFF",
            "circle-stroke-width": 2.2,
          },
        });

        this.map.on("click", "clusters", (e) => {
          const features = this.map.queryRenderedFeatures(e.point, { layers: ["clusters"] });
          const clusterId = features[0]?.properties?.cluster_id;
          if (clusterId == null) return;
          this.map.getSource("admin-complaints").getClusterExpansionZoom(clusterId, (err, zoom) => {
            if (err) return;
            this.map.easeTo({ center: features[0].geometry.coordinates, zoom: Math.min(zoom + 0.5, 17) });
          });
        });

        this.map.on("click", "unclustered-point", (e) => {
          const code = e.features?.[0]?.properties?.code;
          if (code) this.onSelectCode(code);
        });

        ["clusters", "unclustered-point"].forEach((layer) => {
          this.map.on("mouseenter", layer, () => (this.map.getCanvas().style.cursor = "pointer"));
          this.map.on("mouseleave", layer, () => (this.map.getCanvas().style.cursor = ""));
        });

        this.fitBounds();
      });

      this.map.on("error", () => {
        if (!this.ready && !this.useFallback) this.switchToFallback();
      });
      setTimeout(() => {
        if (!this.ready && !this.useFallback) this.switchToFallback();
      }, 3500);
    } catch {
      this.switchToFallback();
    }
  }

  switchToFallback() {
    this.useFallback = true;
    if (this.map) {
      try { this.map.remove(); } catch {}
      this.map = null;
    }
    this.renderFallback();
  }

  update(complaints) {
    this.complaints = complaints;
    if (this.useFallback) {
      this.renderFallback();
      return;
    }
    if (this.map && this.ready) {
      const src = this.map.getSource("admin-complaints");
      if (src) src.setData(complaintsToGeoJSON(complaints));
    }
  }

  fitBounds() {
    if (this.useFallback || !this.map || !this.ready) return;
    const pts = this.complaints.map(validCoords).filter(Boolean);
    if (!pts.length) return;
    if (pts.length === 1) {
      this.map.flyTo({ center: [pts[0].lon, pts[0].lat], zoom: 14, duration: 500 });
      return;
    }
    const bounds = new window.maplibregl.LngLatBounds();
    pts.forEach((p) => bounds.extend([p.lon, p.lat]));
    this.map.fitBounds(bounds, { padding: 60, maxZoom: 15, duration: 500 });
  }

  resize() {
    if (this.map && !this.useFallback) this.map.resize();
  }

  renderFallback() {
    this.container.innerHTML = "";
    const pill = document.createElement("div");
    pill.className = "map-mode-pill";
    pill.textContent = "Interactive Map Preview (Offline Grid)";
    this.container.appendChild(pill);

    const pts = this.complaints
      .map((c) => ({ c, pt: validCoords(c) }))
      .filter((x) => x.pt);

    const w = 840;
    const h = 480;
    const pad = 64;
    const lats = pts.map((x) => x.pt.lat);
    const lons = pts.map((x) => x.pt.lon);
    const minLat = lats.length ? Math.min(...lats) - 0.008 : 12.92;
    const maxLat = lats.length ? Math.max(...lats) + 0.008 : 12.99;
    const minLon = lons.length ? Math.min(...lons) - 0.01 : 77.57;
    const maxLon = lons.length ? Math.max(...lons) + 0.01 : 77.66;

    const project = (lat, lon) => ({
      x: pad + ((lon - minLon) / (maxLon - minLon || 1)) * (w - pad * 2),
      y: h - pad - ((lat - minLat) / (maxLat - minLat || 1)) * (h - pad * 2),
    });

    const pins = pts
      .map(({ c, pt }) => {
        const { x, y } = project(pt.lat, pt.lon);
        const fill = MAP_PIN_COLORS[c.priority] || MAP_PIN_COLORS.not_rated;
        const r = c.priority === "high" ? 10 : c.priority === "medium" ? 8.5 : 7.5;
        return `
          <g class="fallback-pin" data-code="${esc(c.code)}" transform="translate(${x.toFixed(1)}, ${y.toFixed(1)})">
            <circle r="${r}" fill="${fill}" stroke="#FFFFFF" stroke-width="2.2" />
            <text y="-13" text-anchor="middle" font-size="10.5" font-weight="700" fill="#15370D">${esc(c.code)}</text>
          </g>`;
      })
      .join("");

    const wrap = document.createElement("div");
    wrap.style.width = "100%";
    wrap.style.height = "100%";
    wrap.innerHTML = `
      <svg class="fallback-map-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice">
        <rect width="${w}" height="${h}" fill="#E6EDE1" />
        <g stroke="#D3DEC9" stroke-width="1">
          <line x1="0" y1="96" x2="${w}" y2="96" /><line x1="0" y1="192" x2="${w}" y2="192" />
          <line x1="0" y1="288" x2="${w}" y2="288" /><line x1="0" y1="384" x2="${w}" y2="384" />
          <line x1="168" y1="0" x2="168" y2="${h}" /><line x1="336" y1="0" x2="336" y2="${h}" />
          <line x1="504" y1="0" x2="504" y2="${h}" /><line x1="672" y1="0" x2="672" y2="${h}" />
        </g>
        ${pins}
      </svg>`;
    wrap.querySelectorAll(".fallback-pin").forEach((el) => {
      el.addEventListener("click", () => this.onSelectCode(el.dataset.code));
    });
    this.container.appendChild(wrap);
  }
}

function populateMapWardFilter(complaints) {
  const sel = $("#map-filter-ward");
  if (!sel) return;
  const current = mapFilters.ward;
  const wards = Array.from(new Set(complaints.map((c) => (c.ward || "").trim()).filter(Boolean))).sort();
  sel.innerHTML = `<option value="">All wards</option>` + wards.map((w) => `<option value="${esc(w)}">${esc(w)}</option>`).join("");
  sel.value = wards.includes(current) ? current : "";
}

function applyMapFilters() {
  let list = allComplaints;
  if (mapFilters.status) list = list.filter((c) => c.status === mapFilters.status);
  if (mapFilters.priority) list = list.filter((c) => c.priority === mapFilters.priority);
  if (mapFilters.ward) list = list.filter((c) => (c.ward || "").trim() === mapFilters.ward);

  const mapped = list.filter((c) => validCoords(c));
  const summary = $("#map-summary");
  if (summary) {
    summary.textContent = `Showing ${mapped.length} mapped complaint${mapped.length === 1 ? "" : "s"} (out of ${allComplaints.length} total). Click any marker to open details.`;
  }
  const clearBtn = $("#map-clear-filters-btn");
  if (clearBtn) clearBtn.hidden = !(mapFilters.status || mapFilters.priority || mapFilters.ward);

  adminMap?.update(mapped);
}

async function loadMapView(forceReload = false) {
  try {
    if (forceReload || !allComplaints.length || activeUserFilter) {
      activeUserFilter = null;
      allComplaints = (await rpc("admin_list_complaints", {})) || [];
      updateNavOpenBadge(allComplaints);
    }
    populateMapWardFilter(allComplaints);
    if (!adminMap) {
      adminMap = new AdminComplaintMap($("#admin-map-container"), (code) => openDetail(code));
    }
    applyMapFilters();
    setTimeout(() => {
      adminMap?.resize();
      adminMap?.fitBounds();
    }, 80);
  } catch (err) {
    show($("#app-alert"), err.message);
  }
}

/* ---------------------------------------------------------------- timeline */

const STANDARD_PROGRESS_STAGES = [
  ["submitted", "Submitted"],
  ["under_review", "Under Review"],
  ["acknowledged", "Acknowledged"],
  ["forwarded_to_department", "Forwarded to Department"],
  ["action_initiated", "Action Initiated"],
  ["cleanup_in_progress", "Cleanup in Progress"],
  ["resolved", "Resolved"],
  ["reopened", "Reopened"],
];
const PROGRESS_STAGE_LABEL = Object.fromEntries(STANDARD_PROGRESS_STAGES);

const EVENT_META = {
  complaint_submitted: { label: "Complaint submitted", tone: "" },
  ai_processing_started: { label: "AI processing started", tone: "" },
  ai_processing_completed: { label: "AI detection completed", tone: "event-ok" },
  ai_processing_failed: { label: "AI processing failed", tone: "event-error" },
  ai_processing_requeued: { label: "AI job re-queued", tone: "" },
  duplicate_linked: { label: "Linked as duplicate", tone: "" },
  draft_generated: { label: "Complaint draft generated", tone: "" },
  draft_approved: { label: "Draft approved by citizen", tone: "event-ok" },
  draft_edited: { label: "Draft edited after approval", tone: "" },
  complaint_filed: { label: "Complaint filed", tone: "event-ok" },
  admin_progress_update: { label: "Progress update published", tone: "event-ok" },
  email_queued: { label: "Authority e-mail queued", tone: "" },
  email_sent: { label: "Authority e-mail sent", tone: "event-ok" },
  email_failed: { label: "Authority e-mail failed", tone: "event-error" },
  email_skipped: { label: "Authority e-mail skipped", tone: "" },
  citizen_acknowledged: { label: "Citizen cleanup check", tone: "" },
  admin_acknowledged: { label: "Admin acknowledged", tone: "event-ok" },
  admin_status_changed: { label: "Admin updated status", tone: "" },
  status_changed: { label: "Status changed", tone: "" },
};

function formatEventDetails(ev) {
  const d = ev.details || {};
  const chips = [];
  if (d.from_status && d.to_status) chips.push(`${STATUS_LABEL[d.from_status] || d.from_status} → ${STATUS_LABEL[d.to_status] || d.to_status}`);
  if (d.priority) chips.push(`Priority: ${PRIORITY_LABEL[d.priority] || d.priority}`);
  if (d.pile_count != null) chips.push(`${d.pile_count} pile${d.pile_count === 1 ? "" : "s"}`);
  if (d.photo_count) chips.push(`${d.photo_count} photo${d.photo_count === 1 ? "" : "s"}`);
  if (d.location_source) chips.push(`Location: ${d.location_source}`);
  if (d.duplicate_of_code) chips.push(`Original: ${d.duplicate_of_code}${d.distance_m != null ? ` (${Math.round(d.distance_m)} m)` : ""}`);
  if (d.channel) chips.push(`Channel: ${d.channel}`);
  if (d.reference) chips.push(`Ref: ${d.reference}`);
  if (d.to) chips.push(`To: ${d.to}${d.test_mode ? " (TEST)" : ""}`);
  if (typeof d.cleaned === "boolean") chips.push(d.cleaned ? "Confirmed cleaned" : "Still present");
  if (d.note) chips.push(d.note);
  if (d.authority_note) chips.push(d.authority_note);
  if (d.error) chips.push(`Error: ${d.error}`);
  if (d.reason) chips.push(d.reason);
  return chips;
}

function renderTimelineHtml(events) {
  if (!events || !events.length) {
    return `<p class="muted small">No activity events recorded yet. Re-run <code>backend/supabase_schema.sql</code> to enable automatic audit logging.</p>`;
  }
  return `
    <ol class="timeline">
      ${events
        .map((ev) => {
          const meta = EVENT_META[ev.event_type] || { label: ev.event_type, tone: "" };
          const actorCls = `actor-${ev.actor_type || "system"}`;
          const actorPrefix = ev.actor_type === "admin" ? `Admin: ${ev.actor_label}` : ev.actor_label || ev.actor_type;
          const chips = formatEventDetails(ev);
          return `
            <li class="timeline-item">
              <span class="timeline-dot ${actorCls} ${meta.tone}" aria-hidden="true"></span>
              <div class="timeline-head">
                <span class="timeline-title">${esc(meta.label)}</span>
                <span class="timeline-actor ${actorCls}">${esc(actorPrefix)}</span>
                <span class="timeline-time">${esc(fmtDate(ev.created_at))}</span>
              </div>
              ${
                chips.length
                  ? `<div class="timeline-details">${chips.map((t) => `<span class="timeline-chip">${esc(t)}</span>`).join("")}</div>`
                  : ""
              }
            </li>`;
        })
        .join("")}
    </ol>`;
}

async function uploadProgressPhoto(complaintId, file) {
  const allowed = ["image/jpeg", "image/png", "image/webp"];
  if (!allowed.includes(file.type)) {
    throw new Error(`Unsupported file "${file.name}". Please upload JPEG, PNG, or WebP images.`);
  }
  if (file.size > 8 * 1024 * 1024) {
    throw new Error(`"${file.name}" exceeds the 8 MB size limit.`);
  }
  const dataUrl = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error(`Could not read "${file.name}".`));
    r.readAsDataURL(file);
  });
  const resp = await fetch("/admin-api/upload-progress-photo", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token: session?.token || "",
      complaint_id: complaintId,
      filename: file.name,
      content_type: file.type,
      data_base64: dataUrl,
    }),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok || !json.path) {
    throw new Error(json.error || "Failed to upload progress photo.");
  }
  return json;
}

function renderAdminProgressHistory(updates, urls) {
  if (!Array.isArray(updates) || !updates.length) {
    return `<p class="muted small">No progress updates published yet. Use the form above to share status or custom updates with the citizen.</p>`;
  }
  return `
    <ol class="progress-history-list">
      ${updates
        .slice()
        .reverse()
        .map((u, idx) => {
          const isCustom = u.update_type === "custom";
          const stageLabel = u.standard_status ? PROGRESS_STAGE_LABEL[u.standard_status] || u.standard_status : "";
          const heading = isCustom ? u.custom_title || "Custom Update" : stageLabel || "Status Update";
          const photos = Array.isArray(u.photo_paths) ? u.photo_paths : [];
          return `
            <li class="progress-history-item${idx === 0 ? " is-latest" : ""}">
              <div class="progress-history-head">
                <span class="progress-type-pill ${isCustom ? "pill-custom" : "pill-standard"}">${isCustom ? "Custom Update" : "Standard Status"}</span>
                ${isCustom && stageLabel ? `<span class="progress-stage-chip">${esc(stageLabel)}</span>` : ""}
                ${idx === 0 ? `<span class="progress-latest-chip">Latest</span>` : ""}
                <span class="muted small" style="margin-left:auto;">${esc(fmtDate(u.created_at))}</span>
              </div>
              <div class="progress-history-title">${esc(heading)}</div>
              <p class="progress-history-desc">${esc(u.description || "")}</p>
              <div class="muted small">Published by <strong>${esc(u.admin_username || "Admin")}</strong></div>
              ${
                photos.length
                  ? `<div class="progress-photo-grid">
                      ${photos
                        .map((p, i) =>
                          urls[p]
                            ? `<img src="${esc(urls[p])}" alt="Progress evidence ${i + 1}" data-full="${esc(urls[p])}" loading="lazy" />`
                            : ""
                        )
                        .join("")}
                    </div>`
                  : ""
              }
            </li>`;
        })
        .join("")}
    </ol>`;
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
    const overlayPaths = Array.from(
      new Set([
        ...(ai.photos || []).map((p) => p.overlay_remote_path).filter(Boolean),
        ...(ai.overlay_remote_path ? [ai.overlay_remote_path] : []),
      ])
    );

    const [events, progressUpdates] = await Promise.all([
      rpc("admin_list_complaint_events", { p_complaint_id: c.id }).catch(() => null),
      rpc("admin_list_progress_updates", { p_complaint_id: c.id }).catch(() => []),
    ]);
    const progressPhotoPaths = Array.isArray(progressUpdates)
      ? progressUpdates.flatMap((u) => (Array.isArray(u.photo_paths) ? u.photo_paths : []))
      : [];
    const urls = await signedUrls([...photos, ...overlayPaths, ...progressPhotoPaths]);
    const loc = c.location || {};

    if (!userCache.length) userCache = (await rpc("admin_list_users", {})) || [];
    const owner = userCache.find((u) => u.user_id === c.user_id);
    const draft = c.complaint_draft || null;
    const fields = draft?.fields || {};
    const filing = draft?.filing || null;
    const ack = c.acknowledgment || null;

    const latVal = loc.lat ?? c.lat;
    const lonVal = loc.lon ?? c.lon;
    const accVal = loc.accuracy_m ?? c.accuracy_m;

    const items = [
      ["Status", badge(c.status, STATUS_LABEL[c.status] || c.status)],
      ["AI priority", badge(c.priority, PRIORITY_LABEL[c.priority] || c.priority)],
      ["Processing", badge(c.processing_status || "pending", c.processing_status || "pending")],
      ["Piles detected", esc(c.ai_result?.pile_count ?? "—")],
      ["Ward", esc(c.ward || "—")],
      ["Address", esc(c.address || "—")],
      [
        "GPS",
        latVal != null
          ? `<a class="link-cell" target="_blank" rel="noopener" href="https://www.google.com/maps?q=${latVal},${lonVal}">${Number(latVal).toFixed(5)}, ${Number(lonVal).toFixed(5)}</a> (${esc(loc.source || "unknown")}${accVal != null ? `, ±${Math.round(accVal)} m` : ""})`
          : "—",
      ],
      ["Filed by", `${esc(owner?.user_email || c.user_id)}${owner?.signed_up_at ? ` · joined ${esc(fmtDate(owner.signed_up_at))}` : ""}`],
      ["Photos", `${photos.length || 0} photo${photos.length === 1 ? "" : "s"}`],
      ["Draft", badge(c.draft_status || "none", DRAFT_LABEL[c.draft_status] || "none")],
      ["Needs review", c.needs_review ? "Yes — check manually" : "No"],
      [
        "Filing info",
        filing
          ? `${esc(filing.channel || "filed")}${filing.reference ? ` · Ref: ${esc(filing.reference)}` : ""}${filing.at ? ` · ${esc(fmtDate(filing.at))}` : ""}`
          : "Not filed yet",
      ],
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

    const ackSection = `
      <div class="detail-section">
        <h3>Citizen cleanup acknowledgement</h3>
        ${
          ack
            ? `<div class="ack-card">
                <div class="ack-card-head">
                  ${badge(ack.cleaned ? "resolved" : "reopened", ack.cleaned ? "Confirmed Cleaned" : "Reported Still Present")}
                  <span class="muted small">${esc(fmtDate(ack.at))}</span>
                </div>
                <p>${esc(ack.note || "No additional note provided.")}</p>
              </div>`
            : `<p class="muted small">No citizen cleanup confirmation submitted yet.</p>`
        }
      </div>`;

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

    const progressSection = `
      <div class="detail-section progress-section">
        <h3>Update complaint progress</h3>
        <form id="admin-progress-form" class="progress-form">
          <div class="progress-mode-tabs" role="tablist" aria-label="Progress update type">
            <button type="button" class="progress-mode-btn active" data-progress-mode="standard" role="tab" aria-selected="true">Standard Status Update</button>
            <button type="button" class="progress-mode-btn" data-progress-mode="custom" role="tab" aria-selected="false">Custom Progress Update</button>
          </div>

          <div id="progress-standard-fields">
            <label class="field-label" for="progress-standard-status">Standard Status <span class="req">*</span></label>
            <select id="progress-standard-status">
              ${STANDARD_PROGRESS_STAGES.map(
                ([val, lbl]) => `<option value="${val}"${(c.progress_stage || "submitted") === val ? " selected" : ""}>${esc(lbl)}</option>`
              ).join("")}
            </select>
            <p class="muted small" id="progress-resolved-hint" hidden>
              Tip: Attach before/after or completion photo evidence before marking a complaint as Resolved.
            </p>
          </div>

          <div id="progress-custom-fields" hidden>
            <label class="field-label" for="progress-custom-title">Update Title <span class="req">*</span></label>
            <input id="progress-custom-title" type="text" maxlength="140" placeholder="e.g., Sanitation team visited the reported location" />
            <label class="field-label" for="progress-custom-stage" style="margin-top:8px;">Optional stage tag <span class="muted">(does not change main complaint status)</span></label>
            <select id="progress-custom-stage">
              <option value="">None (general progress update)</option>
              ${STANDARD_PROGRESS_STAGES.map(([val, lbl]) => `<option value="${val}">${esc(lbl)}</option>`).join("")}
            </select>
          </div>

          <div>
            <label class="field-label" for="progress-description">Description / Message to Citizen <span class="req" id="progress-desc-req">*</span></label>
            <textarea id="progress-description" rows="3" maxlength="1000" placeholder="Share what action has been taken or what happens next…"></textarea>
          </div>

          <div>
            <label class="field-label" for="progress-photo-input">Photo Evidence <span class="muted">(optional · JPEG, PNG, WebP · max 8 MB each, up to 4)</span></label>
            <input id="progress-photo-input" type="file" accept="image/jpeg,image/png,image/webp" multiple />
            <div id="progress-photo-previews" class="progress-photo-previews"></div>
          </div>

          <div id="progress-form-error" class="alert" hidden></div>

          <div class="progress-form-actions">
            <span class="muted small" id="progress-mode-note">Updates main complaint status and notifies the citizen.</span>
            <button type="submit" class="btn btn-primary btn-sm" id="progress-publish-btn">Publish Update</button>
          </div>
        </form>

        <h4 class="progress-subhead">Published progress history</h4>
        ${renderAdminProgressHistory(progressUpdates, urls)}
      </div>`;

    const timelineSection = `
      <div class="detail-section">
        <h3>Activity timeline &amp; audit log</h3>
        ${renderTimelineHtml(events)}
      </div>`;

    body.innerHTML = `
      <div class="detail-grid">
        ${items.map(([label, value]) => `<div class="detail-item"><div class="detail-label">${esc(label)}</div><div class="detail-value">${value}</div></div>`).join("")}
      </div>
      ${
        photos.length || overlayPaths.length
          ? `<div class="detail-section"><h3>Photos &amp; AI overlays</h3><div class="photo-row">
              ${photos
                .map(
                  (p, i) => `<figure>
                    ${urls[p] ? `<img src="${esc(urls[p])}" alt="Complaint photo ${i + 1}" data-full="${esc(urls[p])}" loading="lazy" />` : ""}
                    <figcaption>Site photo ${i + 1}${photos.length > 1 ? ` of ${photos.length}` : ""}</figcaption>
                  </figure>`
                )
                .join("")}
              ${overlayPaths
                .map(
                  (op, i) =>
                    urls[op]
                      ? `<figure><img src="${esc(urls[op])}" alt="AI overlay ${i + 1}" data-full="${esc(urls[op])}" loading="lazy" /><figcaption>AI detection overlay${overlayPaths.length > 1 ? ` ${i + 1}` : ""}</figcaption></figure>`
                      : ""
                )
                .join("")}
            </div></div>`
          : ""
      }
      ${aiSection}
      ${ackSection}
      ${draftSection}
      ${
        c.authority_note
          ? `<div class="detail-section"><h3>Authority note</h3><p>${esc(c.authority_note)}</p></div>`
          : ""
      }
      ${progressSection}
      ${timelineSection}`;

    body.querySelectorAll("img[data-full]").forEach((img) =>
      img.addEventListener("click", () => window.open(img.dataset.full, "_blank", "noopener"))
    );

    // Wire Admin Progress Update composer
    (() => {
      let mode = "standard";
      let selectedFiles = [];
      let inFlight = false;
      let pendingIdemKey = "";

      const modeBtns = body.querySelectorAll("[data-progress-mode]");
      const stdFields = body.querySelector("#progress-standard-fields");
      const custFields = body.querySelector("#progress-custom-fields");
      const stdSelect = body.querySelector("#progress-standard-status");
      const resolvedHint = body.querySelector("#progress-resolved-hint");
      const modeNote = body.querySelector("#progress-mode-note");
      const photoInput = body.querySelector("#progress-photo-input");
      const previewBox = body.querySelector("#progress-photo-previews");
      const errBox = body.querySelector("#progress-form-error");
      const publishBtn = body.querySelector("#progress-publish-btn");

      function updateResolvedHint() {
        if (resolvedHint) resolvedHint.hidden = !(mode === "standard" && stdSelect?.value === "resolved");
      }

      function renderPreviews() {
        if (!previewBox) return;
        previewBox.innerHTML = selectedFiles
          .map(
            (item, idx) => `
            <div class="progress-preview-chip">
              <img src="${esc(item.previewUrl)}" alt="${esc(item.file.name)}" />
              <button type="button" class="progress-preview-rm" data-rm-photo="${idx}" aria-label="Remove photo">&times;</button>
            </div>`
          )
          .join("");
        previewBox.querySelectorAll("[data-rm-photo]").forEach((btn) =>
          btn.addEventListener("click", () => {
            const idx = Number(btn.dataset.rmPhoto);
            const removed = selectedFiles.splice(idx, 1)[0];
            if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
            renderPreviews();
          })
        );
      }

      modeBtns.forEach((btn) =>
        btn.addEventListener("click", () => {
          mode = btn.dataset.progressMode === "custom" ? "custom" : "standard";
          pendingIdemKey = "";
          modeBtns.forEach((b) => {
            const active = b === btn;
            b.classList.toggle("active", active);
            b.setAttribute("aria-selected", String(active));
          });
          if (stdFields) stdFields.hidden = mode !== "standard";
          if (custFields) custFields.hidden = mode !== "custom";
          if (modeNote) {
            modeNote.textContent =
              mode === "custom"
                ? "Appears in the citizen timeline and sends a notification without changing main complaint status."
                : "Updates main complaint status and notifies the citizen.";
          }
          updateResolvedHint();
        })
      );

      stdSelect?.addEventListener("change", () => {
        pendingIdemKey = "";
        updateResolvedHint();
      });
      updateResolvedHint();

      photoInput?.addEventListener("change", () => {
        hide(errBox);
        const files = Array.from(photoInput.files || []);
        for (const f of files) {
          if (selectedFiles.length >= 4) {
            show(errBox, "Maximum 4 photos per progress update.");
            break;
          }
          if (!["image/jpeg", "image/png", "image/webp"].includes(f.type)) {
            show(errBox, `Unsupported file "${f.name}". Use JPEG, PNG, or WebP.`);
            continue;
          }
          if (f.size > 8 * 1024 * 1024) {
            show(errBox, `"${f.name}" is larger than 8 MB.`);
            continue;
          }
          selectedFiles.push({ file: f, previewUrl: URL.createObjectURL(f) });
        }
        photoInput.value = "";
        renderPreviews();
      });

      body.querySelector("#admin-progress-form")?.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        if (inFlight) return;
        hide(errBox);

        const customTitle = body.querySelector("#progress-custom-title")?.value.trim() || "";
        const customStage = body.querySelector("#progress-custom-stage")?.value || null;
        const stdStatus = stdSelect?.value || null;
        const desc = body.querySelector("#progress-description")?.value.trim() || "";

        if (mode === "custom") {
          if (!customTitle) return show(errBox, "Please enter a custom update title.");
          if (!desc) return show(errBox, "Please enter a description for the citizen.");
        } else {
          if (!stdStatus) return show(errBox, "Please choose a standard status.");
          if (stdStatus === "resolved" && selectedFiles.length === 0) {
            const proceed = window.confirm(
              "No completion photo is attached. Are you sure you want to mark this complaint as Resolved without photo evidence?"
            );
            if (!proceed) return;
          }
        }

        inFlight = true;
        publishBtn.disabled = true;
        publishBtn.textContent = selectedFiles.length ? "Uploading photos…" : "Publishing…";
        if (!pendingIdemKey) {
          pendingIdemKey = `${c.id}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        }

        try {
          const uploadedPaths = [];
          for (const item of selectedFiles) {
            const res = await uploadProgressPhoto(c.id, item.file);
            uploadedPaths.push(res.path);
          }

          publishBtn.textContent = "Publishing…";
          await rpc("admin_publish_progress_update", {
            p_complaint_id: c.id,
            p_update_type: mode,
            p_standard_status: mode === "standard" ? stdStatus : customStage || null,
            p_custom_title: mode === "custom" ? customTitle : null,
            p_description: desc,
            p_photo_paths: uploadedPaths,
            p_idempotency_key: pendingIdemKey,
          });

          selectedFiles.forEach((item) => item.previewUrl && URL.revokeObjectURL(item.previewUrl));
          selectedFiles = [];
          pendingIdemKey = "";

          toast(
            mode === "custom"
              ? `Custom progress update published for ${c.code}`
              : `${c.code} status updated to ${PROGRESS_STAGE_LABEL[stdStatus] || stdStatus}`
          );

          // Refresh list so status & stage stay in sync across views
          allComplaints = (await rpc("admin_list_complaints", {})) || allComplaints;
          updateNavOpenBadge(allComplaints);
          if (activeView === "map") applyMapFilters();
          else if (activeView === "complaints") renderComplaints();
          openDetail(c.code);
        } catch (err) {
          show(errBox, err.message || "Could not publish progress update.");
          inFlight = false;
          publishBtn.disabled = false;
          publishBtn.textContent = "Publish Update";
        }
      });
    })();

    const statuses = [
      ["ongoing", "Revert to Ongoing"],
      ["reopened", "Reopen"],
      ["resolved", "Mark Resolved"],
      ["closed_unverified", "Close"],
    ];
    foot.innerHTML = `
      <div class="ack-input-row">
        <input id="admin-ack-note" type="text" placeholder="Add admin acknowledgement note (optional)…" aria-label="Admin acknowledgement note" />
        <button class="btn btn-outline btn-sm" id="admin-ack-btn" type="button">Acknowledge</button>
      </div>
      <div class="status-actions">
        ${statuses
          .filter(([s]) => s !== c.status)
          .map(
            ([s, label]) =>
              `<button class="btn btn-sm ${s === "resolved" ? "btn-primary" : "btn-outline"}" data-status="${s}" type="button">${esc(label)}</button>`
          )
          .join("")}
        <button class="btn btn-danger btn-sm" id="admin-delete-btn" type="button" title="Permanently delete spam or invalid complaint">Delete</button>
      </div>`;

    $("#admin-delete-btn")?.addEventListener("click", async () => {
      const delBtn = $("#admin-delete-btn");
      const ok = window.confirm(
        `Permanently delete complaint ${c.code}?\n\nThis removes the complaint, its audit timeline, and its stored photos. This cannot be undone.`
      );
      if (!ok) return;
      delBtn.disabled = true;
      delBtn.textContent = "Deleting…";
      try {
        const res = await rpc("admin_delete_complaint", { p_code: c.code });
        if (!res?.deleted) throw new Error("Complaint could not be deleted or was already removed.");
        if (Array.isArray(res.storage_paths) && res.storage_paths.length) {
          fetch("/admin-api/delete-photos", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token: session?.token, paths: res.storage_paths }),
          }).catch(() => {});
        }
        toast(`${c.code} permanently deleted`);
        $("#detail-modal").hidden = true;
        allComplaints = allComplaints.filter((item) => item.code !== c.code);
        updateNavOpenBadge(allComplaints);
        if (activeView === "map") loadMapView(true);
        else if (activeView === "complaints") loadComplaints(true);
        else showView("overview");
      } catch (err) {
        show($("#app-alert"), err.message);
        delBtn.disabled = false;
        delBtn.textContent = "Delete";
      }
    });

    $("#admin-ack-btn")?.addEventListener("click", async () => {
      const ackBtn = $("#admin-ack-btn");
      const note = $("#admin-ack-note")?.value.trim() || "";
      ackBtn.disabled = true;
      try {
        await rpc("admin_acknowledge_complaint", { p_code: c.code, p_note: note || null });
        if (note) c.authority_note = note;
        toast(`${c.code} acknowledged and logged`);
        openDetail(c.code);
      } catch (err) {
        show($("#app-alert"), err.message);
        ackBtn.disabled = false;
      }
    });

    foot.querySelectorAll("[data-status]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await rpc("admin_set_status", { p_code: c.code, p_new_status: btn.dataset.status });
          toast(`${c.code} → ${STATUS_LABEL[btn.dataset.status]}`);
          $("#detail-modal").hidden = true;
          allComplaints = [];
          if (activeView === "map") loadMapView(true);
          else showView($("#view-complaints").hidden ? "overview" : "complaints");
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
$("#side-toggle")?.addEventListener("click", () => {
  $("#admin-side")?.classList.add("open");
  const bd = $("#side-backdrop");
  if (bd) bd.hidden = false;
});
$("#side-close")?.addEventListener("click", closeMobileNav);
$("#side-backdrop")?.addEventListener("click", closeMobileNav);

$("#refresh-view-btn")?.addEventListener("click", async () => {
  allComplaints = [];
  if (activeView === "complaints") await loadComplaints(true);
  else if (activeView === "map") await loadMapView(true);
  else showView(activeView);
  toast("Dashboard refreshed");
});

$("#map-filter-status")?.addEventListener("change", (e) => {
  mapFilters.status = e.target.value;
  applyMapFilters();
});
$("#map-filter-priority")?.addEventListener("change", (e) => {
  mapFilters.priority = e.target.value;
  applyMapFilters();
});
$("#map-filter-ward")?.addEventListener("change", (e) => {
  mapFilters.ward = e.target.value;
  applyMapFilters();
});
$("#map-clear-filters-btn")?.addEventListener("click", () => {
  mapFilters = { status: "", priority: "", ward: "" };
  if ($("#map-filter-status")) $("#map-filter-status").value = "";
  if ($("#map-filter-priority")) $("#map-filter-priority").value = "";
  if ($("#map-filter-ward")) $("#map-filter-ward").value = "";
  applyMapFilters();
});
$("#map-fit-btn")?.addEventListener("click", () => adminMap?.fitBounds());

$("#clear-filters-btn")?.addEventListener("click", () => {
  const wasUserFiltered = Boolean(activeUserFilter);
  resetComplaintFilters();
  loadComplaints(wasUserFiltered);
});

$("#user-search")?.addEventListener("input", (e) => {
  userSearchQuery = e.target.value;
  renderUsersTable(userCache);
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
