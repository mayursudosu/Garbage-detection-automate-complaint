/**
 * Location detection utilities for CleanStreet:
 * 1. Browser GPS Detection (Geolocation API watchPosition + accuracy/freshness validation)
 * 2. Photo EXIF GPS Extraction (client-side JPEG EXIF GPS IFD 0x8825 parser)
 */

export const LOCATION_LIMITS = {
  maxAccuracyMeters: 50,
  maxAgeMs: 10_000,
};

export function isValidCoordinate(lat, lon) {
  if (typeof lat !== "number" || typeof lon !== "number") return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return false;
  if (lat === 0 && lon === 0) return false;
  return true;
}

export function validateBrowserFix(position, limits = LOCATION_LIMITS) {
  if (!position || !position.coords) {
    return { valid: false, reason: "No GPS fix received yet." };
  }

  const { latitude: lat, longitude: lon, accuracy } = position.coords;
  const timestamp = position.timestamp || Date.now();
  const ageMs = Math.max(0, Date.now() - timestamp);

  if (!isValidCoordinate(lat, lon)) {
    return { valid: false, reason: "GPS returned invalid coordinates." };
  }

  const record = {
    source: "browser_gps",
    lat,
    lon,
    accuracy_m: Math.round(accuracy * 10) / 10,
    fix_age_s: Math.round((ageMs / 1000) * 10) / 10,
    captured_at: new Date(timestamp).toISOString(),
    confirmed: false,
  };

  if (accuracy > limits.maxAccuracyMeters) {
    return {
      valid: false,
      reason: `GPS accuracy is ±${Math.round(accuracy)} m (needs ≤ ${limits.maxAccuracyMeters} m).`,
      record,
    };
  }

  if (ageMs > limits.maxAgeMs) {
    return {
      valid: false,
      reason: `GPS fix is ${record.fix_age_s}s old (needs ≤ ${limits.maxAgeMs / 1000}s).`,
      record,
    };
  }

  return {
    valid: true,
    reason: `GPS locked (±${Math.round(accuracy)} m).`,
    record: { ...record, confirmed: true },
  };
}

/**
 * Watches browser GPS via navigator.geolocation.watchPosition.
 */
export class BrowserLocationWatcher {
  constructor({ onUpdate, onError, limits = LOCATION_LIMITS } = {}) {
    this.onUpdate = onUpdate || (() => {});
    this.onError = onError || (() => {});
    this.limits = limits;
    this.watchId = null;
    this.latestPosition = null;
    this.latestValidation = null;
  }

  start() {
    this.stop();

    if (!("geolocation" in navigator)) {
      this.onError("Geolocation is not supported by this browser.");
      return false;
    }

    this.watchId = navigator.geolocation.watchPosition(
      (position) => {
        this.latestPosition = position;
        this.latestValidation = validateBrowserFix(position, this.limits);
        this.onUpdate(this.latestValidation);
      },
      (err) => {
        const messages = {
          1: "Location permission denied.",
          2: "Location unavailable on this device.",
          3: "Location request timed out.",
        };
        this.onError(messages[err.code] || err.message || "Unable to read browser location.");
      },
      {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 15000,
      }
    );

    return true;
  }

  getCurrentValidation() {
    if (!this.latestPosition) {
      return { valid: false, reason: "Waiting for browser GPS..." };
    }
    this.latestValidation = validateBrowserFix(this.latestPosition, this.limits);
    return this.latestValidation;
  }

  stop() {
    if (this.watchId !== null && "geolocation" in navigator) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
  }
}

/**
 * Extracts GPS latitude and longitude from a JPEG File/Blob EXIF GPS IFD (0x8825).
 * Returns null if missing, non-JPEG, or invalid.
 */
export async function extractExifGpsFromFile(file) {
  if (!file) return null;

  try {
    // Only need the header segment for EXIF (first 256 KB is plenty for standard JPEGs)
    const slice = file.slice(0, 262144);
    const buffer = await slice.arrayBuffer();
    const view = new DataView(buffer);

    if (view.byteLength < 12 || view.getUint16(0, false) !== 0xffd8) {
      return null; // Not a JPEG
    }

    let offset = 2;
    while (offset + 4 <= view.byteLength) {
      const marker = view.getUint16(offset, false);
      offset += 2;

      if (marker === 0xffe1) {
        const segmentLength = view.getUint16(offset, false);
        const exifHeaderOffset = offset + 2;
        if (exifHeaderOffset + 6 > view.byteLength) return null;

        // Check "Exif\0\0"
        if (
          view.getUint32(exifHeaderOffset, false) === 0x45786966 &&
          view.getUint16(exifHeaderOffset + 4, false) === 0x0000
        ) {
          const tiffStart = exifHeaderOffset + 6;
          return parseTiffGps(view, tiffStart);
        }
        offset += segmentLength;
      } else if ((marker & 0xff00) !== 0xff00) {
        break;
      } else if (marker === 0xffda || marker === 0xffd9) {
        break; // Start of scan / end of image
      } else {
        const size = view.getUint16(offset, false);
        if (size < 2) break;
        offset += size;
      }
    }
  } catch {
    return null;
  }

  return null;
}

function parseTiffGps(view, tiffStart) {
  if (tiffStart + 8 > view.byteLength) return null;

  const byteOrder = view.getUint16(tiffStart, false);
  const littleEndian = byteOrder === 0x4949;
  if (!littleEndian && byteOrder !== 0x4d4d) return null;

  if (view.getUint16(tiffStart + 2, littleEndian) !== 0x002a) return null;

  const ifd0Offset = view.getUint32(tiffStart + 4, littleEndian);
  const ifd0Start = tiffStart + ifd0Offset;
  if (ifd0Start + 2 > view.byteLength) return null;

  const entries = view.getUint16(ifd0Start, littleEndian);
  let gpsIfdRelOffset = null;

  for (let i = 0; i < entries; i++) {
    const entryOffset = ifd0Start + 2 + i * 12;
    if (entryOffset + 12 > view.byteLength) break;
    const tag = view.getUint16(entryOffset, littleEndian);
    if (tag === 0x8825) {
      gpsIfdRelOffset = view.getUint32(entryOffset + 8, littleEndian);
      break;
    }
  }

  if (gpsIfdRelOffset === null) return null;

  const gpsStart = tiffStart + gpsIfdRelOffset;
  if (gpsStart + 2 > view.byteLength) return null;

  const gpsEntries = view.getUint16(gpsStart, littleEndian);
  let latRef = null;
  let latDms = null;
  let lonRef = null;
  let lonDms = null;

  for (let i = 0; i < gpsEntries; i++) {
    const entryOffset = gpsStart + 2 + i * 12;
    if (entryOffset + 12 > view.byteLength) break;

    const tag = view.getUint16(entryOffset, littleEndian);
    const type = view.getUint16(entryOffset + 2, littleEndian);
    const count = view.getUint32(entryOffset + 4, littleEndian);

    if (tag === 1 && type === 2 && count >= 1) {
      latRef = String.fromCharCode(view.getUint8(entryOffset + 8)).toUpperCase();
    } else if (tag === 3 && type === 2 && count >= 1) {
      lonRef = String.fromCharCode(view.getUint8(entryOffset + 8)).toUpperCase();
    } else if ((tag === 2 || tag === 4) && type === 5 && count === 3) {
      const valueOffset = tiffStart + view.getUint32(entryOffset + 8, littleEndian);
      const dms = readThreeRationals(view, valueOffset, littleEndian);
      if (tag === 2) latDms = dms;
      if (tag === 4) lonDms = dms;
    }
  }

  if (!latRef || !lonRef || !latDms || !lonDms) return null;

  let lat = latDms[0] + latDms[1] / 60 + latDms[2] / 3600;
  let lon = lonDms[0] + lonDms[1] / 60 + lonDms[2] / 3600;
  if (latRef === "S") lat = -lat;
  if (lonRef === "W") lon = -lon;

  if (!isValidCoordinate(lat, lon)) return null;

  return {
    source: "photo_exif",
    lat: Math.round(lat * 1_000_000) / 1_000_000,
    lon: Math.round(lon * 1_000_000) / 1_000_000,
    accuracy_m: null,
    fix_age_s: null,
    captured_at: new Date().toISOString(),
    confirmed: false, // EXIF requires user pin confirmation or review
  };
}

function readThreeRationals(view, offset, littleEndian) {
  if (offset + 24 > view.byteLength) return null;
  const values = [];
  for (let i = 0; i < 3; i++) {
    const num = view.getUint32(offset + i * 8, littleEndian);
    const den = view.getUint32(offset + i * 8 + 4, littleEndian);
    if (den === 0) return null;
    values.push(num / den);
  }
  return values;
}

export function locationSourceLabel(source) {
  switch (source) {
    case "browser_gps":
      return "Browser GPS";
    case "photo_exif":
      return "Photo EXIF GPS";
    case "manual_pin":
      return "Manual Map Pin";
    default:
      return "Unknown";
  }
}

const OFFLINE_PLACES = [
  { name: "Indiranagar 100 Feet Road", subtitle: "Indiranagar, Bengaluru", lat: 12.9784, lon: 77.6408 },
  { name: "ESI Hospital Bus Stop", subtitle: "Indiranagar, Bengaluru", lat: 12.9776, lon: 77.6412 },
  { name: "HAL 2nd Stage, 12th Main", subtitle: "Indiranagar, Bengaluru", lat: 12.9711, lon: 77.6382 },
  { name: "Sony World Signal", subtitle: "Koramangala 80 Feet Road, Bengaluru", lat: 12.9352, lon: 77.6245 },
  { name: "Koramangala 4th Block", subtitle: "7th Cross, Bengaluru", lat: 12.9318, lon: 77.6291 },
  { name: "Shanthinagar Double Road", subtitle: "Near Public Park, Bengaluru", lat: 12.9569, lon: 77.5937 },
  { name: "Subbaiah Circle, Mission Road", subtitle: "Sampangiram Nagar, Bengaluru", lat: 12.9661, lon: 77.5892 },
  { name: "MG Road Metro Station", subtitle: "Mahatma Gandhi Road, Bengaluru", lat: 12.9756, lon: 77.6066 },
  { name: "Cubbon Park Main Gate", subtitle: "Kasturba Road, Bengaluru", lat: 12.9763, lon: 77.5929 },
  { name: "Majestic Bus Stand (Kempegowda)", subtitle: "Gandhi Nagar, Bengaluru", lat: 12.9778, lon: 77.5713 },
  { name: "Jayanagar 4th Block Complex", subtitle: "Jayanagar, Bengaluru", lat: 12.9299, lon: 77.5838 },
  { name: "HSR Layout BDA Complex", subtitle: "HSR Layout Sector 6, Bengaluru", lat: 12.9121, lon: 77.6387 },
];

/**
 * Search for nearby landmarks, streets, buildings, or places using
 * Komoot Photon (free OpenStreetMap-based typeahead geocoder) biased around
 * the current map centre, with an offline fallback list if unreachable.
 */
export async function searchNearbyLocations(query, biasCenter = null, signal = undefined) {
  const q = (query || "").trim();
  if (q.length < 2) return [];

  const params = new URLSearchParams({ q, limit: "6", lang: "en" });
  if (biasCenter && isValidCoordinate(biasCenter.lat, biasCenter.lon)) {
    params.set("lat", String(biasCenter.lat));
    params.set("lon", String(biasCenter.lon));
  }

  try {
    const res = await fetch(`https://photon.komoot.io/api/?${params.toString()}`, {
      signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const features = Array.isArray(data?.features) ? data.features : [];

    const mapped = features
      .map((f) => {
        const [lon, lat] = f.geometry?.coordinates || [];
        if (!isValidCoordinate(lat, lon)) return null;
        const p = f.properties || {};
        const name = p.name || p.street || p.locality || p.city || "Unnamed place";
        const parts = [p.street, p.district || p.suburb || p.locality, p.city, p.state]
          .filter(Boolean)
          .filter((v, idx, arr) => v !== name && arr.indexOf(v) === idx);
        return {
          name,
          subtitle: parts.join(", ") || `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
          lat,
          lon,
          source: "osm_photon",
        };
      })
      .filter(Boolean);

    if (mapped.length) return mapped;
  } catch (err) {
    if (err?.name === "AbortError") throw err;
  }

  // Offline / fallback search over local landmarks
  const needle = q.toLowerCase();
  return OFFLINE_PLACES.filter(
    (p) => p.name.toLowerCase().includes(needle) || p.subtitle.toLowerCase().includes(needle)
  )
    .slice(0, 6)
    .map((p) => ({ ...p, source: "offline_fallback" }));
}
