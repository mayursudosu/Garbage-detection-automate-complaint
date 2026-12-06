const PIN_COLORS = {
  high: "#B83227",
  medium: "#C89B1E",
  low: "#728E6D",
  resolved: "#1E6B34",
  closed_unverified: "#7D8A7A",
  // Doubtful AI result: plain neutral marker, no priority styling (matches backend overlay rule)
  not_rated: "#9AA39B",
};

function pinColor(complaint) {
  if (complaint.status === "resolved") return PIN_COLORS.resolved;
  if (complaint.status === "closed_unverified") return PIN_COLORS.closed_unverified;
  if (complaint.priority === "not_rated") return PIN_COLORS.not_rated;
  return PIN_COLORS[complaint.priority] || PIN_COLORS.not_rated;
}

function pinRadius(complaint) {
  if (complaint.priority === "high") return 11;
  if (complaint.priority === "medium") return 9;
  if (complaint.priority === "low") return 7;
  return 7; // not_rated: uniform small dot, no intensity
}

function toGeoJSON(complaints) {
  return {
    type: "FeatureCollection",
    features: complaints.map((c) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [c.lon, c.lat] },
      properties: {
        id: c.id,
        title: c.title,
        priority: c.priority,
        status: c.status,
        color: pinColor(c),
        radius: pinRadius(c),
      },
    })),
  };
}

/**
 * Renders either a live MapLibre OpenFreeMap view (when online & library loaded)
 * or an interactive built-in SVG map fallback so the map space always works.
 */
export class ComplaintMapView {
  constructor(container, onSelect) {
    this.container = container;
    this.onSelect = onSelect;
    this.complaints = [];
    this.selectedId = null;
    this.map = null;
    this.mapReady = false;
    this.useFallback = false;

    this.init();
  }

  init() {
    this.container.innerHTML = "";
    const hasMapLibre = typeof window.maplibregl !== "undefined";

    if (!hasMapLibre) {
      this.useFallback = true;
      this.renderFallback();
      return;
    }

    const badge = document.createElement("div");
    badge.className = "map-mode-pill";
    badge.textContent = "Live Map · OpenFreeMap";
    this.container.appendChild(badge);
    this.badge = badge;

    const mapDiv = document.createElement("div");
    mapDiv.style.width = "100%";
    mapDiv.style.height = "100%";
    this.container.appendChild(mapDiv);

    try {
      this.map = new window.maplibregl.Map({
        container: mapDiv,
        style: "https://tiles.openfreemap.org/styles/liberty",
        center: [77.615, 12.958],
        zoom: 12,
      });

      this.map.addControl(new window.maplibregl.NavigationControl(), "top-right");

      this.map.on("load", () => {
        this.mapReady = true;
        this.map.addSource("complaints", {
          type: "geojson",
          data: toGeoJSON(this.complaints),
        });

        this.map.addLayer({
          id: "complaint-dots",
          type: "circle",
          source: "complaints",
          paint: {
            "circle-color": ["get", "color"],
            "circle-radius": ["get", "radius"],
            "circle-stroke-color": "#FFF2B4",
            "circle-stroke-width": 2.5,
          },
        });

        this.map.on("click", "complaint-dots", (e) => {
          const feature = e.features?.[0];
          if (feature?.properties?.id) {
            this.onSelect(feature.properties.id);
          }
        });

        this.map.on("mouseenter", "complaint-dots", () => {
          this.map.getCanvas().style.cursor = "pointer";
        });
        this.map.on("mouseleave", "complaint-dots", () => {
          this.map.getCanvas().style.cursor = "";
        });

        if (this.selectedId) {
          this.focus(this.selectedId);
        }
      });

      // Fallback gracefully if tiles cannot be reached (e.g., offline)
      this.map.on("error", () => {
        if (!this.mapReady && !this.useFallback) {
          this.switchToFallback();
        }
      });

      setTimeout(() => {
        if (!this.mapReady && !this.useFallback) {
          this.switchToFallback();
        }
      }, 3500);
    } catch {
      this.switchToFallback();
    }
  }

  switchToFallback() {
    this.useFallback = true;
    if (this.map) {
      try {
        this.map.remove();
      } catch {
        // ignore cleanup error
      }
      this.map = null;
    }
    this.renderFallback();
  }

  update(complaints, selectedId) {
    this.complaints = complaints;
    this.selectedId = selectedId;

    if (this.useFallback) {
      this.renderFallback();
      return;
    }

    if (this.map && this.mapReady) {
      const src = this.map.getSource("complaints");
      if (src) src.setData(toGeoJSON(complaints));
    }
  }

  focus(id) {
    this.selectedId = id;
    const item = this.complaints.find((c) => c.id === id);
    if (!item) return;

    if (this.useFallback) {
      this.renderFallback();
      return;
    }

    if (this.map && this.mapReady) {
      this.map.flyTo({ center: [item.lon, item.lat], zoom: 14.5, duration: 700 });
    }
  }

  resize() {
    if (this.map && !this.useFallback) {
      this.map.resize();
    }
  }

  renderFallback() {
    this.container.innerHTML = "";

    const badge = document.createElement("div");
    badge.className = "map-mode-pill";
    badge.textContent = "Interactive Map Preview (Offline Grid)";
    this.container.appendChild(badge);

    const w = 640;
    const h = 360;
    const pad = 54;

    const lats = this.complaints.map((c) => c.lat);
    const lons = this.complaints.map((c) => c.lon);
    const minLat = lats.length ? Math.min(...lats) - 0.01 : 12.92;
    const maxLat = lats.length ? Math.max(...lats) + 0.01 : 12.99;
    const minLon = lons.length ? Math.min(...lons) - 0.012 : 77.57;
    const maxLon = lons.length ? Math.max(...lons) + 0.012 : 77.66;

    const project = (lat, lon) => {
      const x = pad + ((lon - minLon) / (maxLon - minLon || 1)) * (w - pad * 2);
      const y = h - pad - ((lat - minLat) / (maxLat - minLat || 1)) * (h - pad * 2);
      return { x, y };
    };

    const pinsMarkup = this.complaints
      .map((c) => {
        const { x, y } = project(c.lat, c.lon);
        const isSelected = c.id === this.selectedId;
        const r = pinRadius(c);
        const fill = pinColor(c);
        return `
          <g class="fallback-pin" data-id="${c.id}" transform="translate(${x.toFixed(1)}, ${y.toFixed(1)})">
            ${isSelected ? `<circle r="24" fill="rgba(229,205,130,0.35)" stroke="#15370D" stroke-width="1.5" stroke-dasharray="4 3" />` : ""}
            <circle r="${isSelected ? r + 3 : r}" fill="${fill}" stroke="#FFF2B4" stroke-width="2.5" />
            <text y="${isSelected ? -16 : -13}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#15370D">${c.id.replace("CMP-2026-", "#")}</text>
          </g>
        `;
      })
      .join("");

    const svgNS = "http://www.w3.org/2000/svg";
    const wrapper = document.createElement("div");
    wrapper.style.width = "100%";
    wrapper.style.height = "100%";
    wrapper.innerHTML = `
      <svg class="fallback-map-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" xmlns="${svgNS}">
        <rect width="${w}" height="${h}" fill="#E6EDE1" />
        <g stroke="#D3DEC9" stroke-width="1">
          <line x1="0" y1="72" x2="${w}" y2="72" />
          <line x1="0" y1="144" x2="${w}" y2="144" />
          <line x1="0" y1="216" x2="${w}" y2="216" />
          <line x1="0" y1="288" x2="${w}" y2="288" />
          <line x1="128" y1="0" x2="128" y2="${h}" />
          <line x1="256" y1="0" x2="256" y2="${h}" />
          <line x1="384" y1="0" x2="384" y2="${h}" />
          <line x1="512" y1="0" x2="512" y2="${h}" />
        </g>
        <!-- Stylized road corridors -->
        <g fill="none" stroke="#FFFFFF" stroke-linecap="round" opacity="0.85">
          <path d="M 30 310 Q 180 220 340 190 T 620 90" stroke-width="7" />
          <path d="M 90 25 Q 230 150 320 230 T 560 340" stroke-width="5.5" />
          <path d="M 20 130 L 620 165" stroke-width="3.5" />
        </g>
        <!-- Park blocks -->
        <rect x="65" y="195" width="76" height="44" rx="10" fill="#CFE0C8" />
        <rect x="445" y="55" width="90" height="52" rx="12" fill="#CFE0C8" />
        ${pinsMarkup}
      </svg>
    `;

    wrapper.querySelectorAll(".fallback-pin").forEach((pinEl) => {
      pinEl.addEventListener("click", () => {
        this.onSelect(pinEl.dataset.id);
      });
    });

    this.container.appendChild(wrapper);
  }
}

/**
 * Interactive manual location picker with a fixed centre pin.
 * Uses MapLibre GL + OpenFreeMap when available, with a draggable/zoomable
 * offline canvas fallback so the pin picker always works.
 */
export class LocationPickerMap {
  constructor(container, { initialCenter = [77.5946, 12.9716], initialZoom = 14, onMove } = {}) {
    this.container = container;
    this.center = { lon: initialCenter[0], lat: initialCenter[1] };
    this.zoom = initialZoom;
    this.onMove = onMove || (() => {});
    this.map = null;
    this.mapReady = false;
    this.useFallback = false;

    this.init();
  }

  init() {
    this.container.innerHTML = "";
    this.container.classList.add("picker-map-host");

    const mapLayer = document.createElement("div");
    mapLayer.className = "picker-map-canvas";
    this.container.appendChild(mapLayer);
    this.mapLayer = mapLayer;

    // Fixed centre pin overlay
    const pinOverlay = document.createElement("div");
    pinOverlay.className = "fixed-center-pin";
    pinOverlay.setAttribute("aria-hidden", "true");
    pinOverlay.innerHTML = `
      <svg viewBox="0 0 36 44" width="36" height="44" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M18 2C9.7 2 3 8.7 3 17c0 10.7 13.5 23.4 14.1 24a1.3 1.3 0 0 0 1.8 0C19.5 40.4 33 27.7 33 17 33 8.7 26.3 2 18 2z" fill="#15370D" stroke="#FFF2B4" stroke-width="2.5"/>
        <circle cx="18" cy="16.5" r="5.5" fill="#E5CD82"/>
      </svg>
      <span class="pin-shadow"></span>
    `;
    this.container.appendChild(pinOverlay);

    const hasMapLibre = typeof window.maplibregl !== "undefined";
    if (!hasMapLibre) {
      this.useFallback = true;
      this.initFallback();
      return;
    }

    try {
      this.map = new window.maplibregl.Map({
        container: mapLayer,
        style: "https://tiles.openfreemap.org/styles/liberty",
        center: [this.center.lon, this.center.lat],
        zoom: this.zoom,
      });

      this.map.addControl(new window.maplibregl.NavigationControl(), "top-right");

      this.map.on("load", () => {
        this.mapReady = true;
        this.emitCenter();
      });

      this.map.on("move", () => {
        const c = this.map.getCenter();
        this.center = { lat: c.lat, lon: c.lng };
        this.zoom = this.map.getZoom();
        this.emitCenter();
      });

      this.map.on("error", () => {
        if (!this.mapReady && !this.useFallback) {
          this.switchToFallback();
        }
      });

      setTimeout(() => {
        if (!this.mapReady && !this.useFallback) {
          this.switchToFallback();
        }
      }, 3500);
    } catch {
      this.switchToFallback();
    }
  }

  switchToFallback() {
    this.useFallback = true;
    if (this.map) {
      try {
        this.map.remove();
      } catch {
        // ignore cleanup error
      }
      this.map = null;
    }
    this.initFallback();
  }

  initFallback() {
    this.mapLayer.innerHTML = "";

    const badge = document.createElement("div");
    badge.className = "map-mode-pill";
    badge.textContent = "Drag map to position pin (Offline Preview)";
    this.mapLayer.appendChild(badge);

    const controls = document.createElement("div");
    controls.className = "fallback-zoom-controls";
    controls.innerHTML = `
      <button type="button" data-zoom="in" aria-label="Zoom in">+</button>
      <button type="button" data-zoom="out" aria-label="Zoom out">−</button>
    `;
    this.mapLayer.appendChild(controls);

    const grid = document.createElement("div");
    grid.className = "fallback-pan-surface";
    this.mapLayer.appendChild(grid);
    this.fallbackGrid = grid;

    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    const onDown = (e) => {
      dragging = true;
      const pt = e.touches ? e.touches[0] : e;
      lastX = pt.clientX;
      lastY = pt.clientY;
      grid.style.cursor = "grabbing";
    };

    const onMove = (e) => {
      if (!dragging) return;
      const pt = e.touches ? e.touches[0] : e;
      const dx = pt.clientX - lastX;
      const dy = pt.clientY - lastY;
      lastX = pt.clientX;
      lastY = pt.clientY;

      // Convert pixel drag to approximate lat/lon delta based on zoom
      const scale = 0.00004 * Math.pow(2, 14 - this.zoom);
      this.center.lon -= dx * scale;
      this.center.lat += dy * scale;
      this.updateFallbackGrid();
      this.emitCenter();
    };

    const onUp = () => {
      dragging = false;
      grid.style.cursor = "grab";
    };

    grid.addEventListener("mousedown", onDown);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    grid.addEventListener("touchstart", onDown, { passive: true });
    grid.addEventListener("touchmove", onMove, { passive: true });
    grid.addEventListener("touchend", onUp);

    controls.querySelector('[data-zoom="in"]').addEventListener("click", () => {
      this.zoom = Math.min(18, this.zoom + 1);
      this.updateFallbackGrid();
    });
    controls.querySelector('[data-zoom="out"]').addEventListener("click", () => {
      this.zoom = Math.max(10, this.zoom - 1);
      this.updateFallbackGrid();
    });

    this.updateFallbackGrid();
    this.emitCenter();
  }

  updateFallbackGrid() {
    if (!this.fallbackGrid) return;
    const tileSize = Math.max(24, Math.min(72, 36 + (this.zoom - 14) * 6));
    const ox = -((this.center.lon * 25000) % tileSize);
    const oy = (this.center.lat * 25000) % tileSize;
    this.fallbackGrid.style.backgroundSize = `${tileSize}px ${tileSize}px`;
    this.fallbackGrid.style.backgroundPosition = `${ox.toFixed(1)}px ${oy.toFixed(1)}px`;
  }

  setCenter(lat, lon, zoom = 15) {
    this.center = { lat, lon };
    this.zoom = zoom;

    if (this.map && this.mapReady) {
      this.map.flyTo({ center: [lon, lat], zoom, duration: 500 });
    } else if (this.useFallback) {
      this.updateFallbackGrid();
    }
    this.emitCenter();
  }

  getCenter() {
    if (this.map && this.mapReady) {
      const c = this.map.getCenter();
      return {
        lat: Math.round(c.lat * 1_000_000) / 1_000_000,
        lon: Math.round(c.lng * 1_000_000) / 1_000_000,
      };
    }
    return {
      lat: Math.round(this.center.lat * 1_000_000) / 1_000_000,
      lon: Math.round(this.center.lon * 1_000_000) / 1_000_000,
    };
  }

  emitCenter() {
    this.onMove(this.getCenter());
  }

  resize() {
    if (this.map && !this.useFallback) {
      this.map.resize();
    }
  }

  destroy() {
    if (this.map) {
      try {
        this.map.remove();
      } catch {
        // ignore cleanup error
      }
      this.map = null;
    }
    this.container.innerHTML = "";
  }
}
