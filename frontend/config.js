/**
 * Public Supabase configuration for the browser frontend.
 *
 * SECURITY NOTE:
 * - Only put the public `SUPABASE_URL` and `SUPABASE_ANON_KEY` here.
 * - NEVER place your `service_role` key in frontend code.
 * - In Supabase Dashboard -> Authentication -> Email Templates -> "Confirm signup",
 *   include `{{ .Token }}` so users receive a 6-digit OTP code on registration.
 */
export const SUPABASE_CONFIG = {
  url: window.__SUPABASE_URL__ || "",
  anonKey: window.__SUPABASE_ANON_KEY__ || "",
};

export function isSupabaseConfigured() {
  return Boolean(
    SUPABASE_CONFIG.url &&
    SUPABASE_CONFIG.anonKey &&
    SUPABASE_CONFIG.url.startsWith("https://") &&
    !SUPABASE_CONFIG.url.includes("YOUR_PROJECT") &&
    !SUPABASE_CONFIG.anonKey.includes("YOUR_ANON_KEY")
  );
}

/**
 * Where an approved complaint can be filed (assisted filing: the citizen submits
 * it themselves). Portal URLs change often, so check each one before a demo.
 *   kind "portal": copies the complaint text, then opens the URL in a new tab.
 *   kind "email":  opens the mail app with subject/body filled; set `to`.
 *   kind "phone":  opens the dialler (on phones).
 */
export const FILING_CHANNELS = [
  {
    id: "cpgrams",
    label: "CPGRAMS (Central grievance portal)",
    kind: "portal",
    url: "https://pgportal.gov.in/",
  },
  {
    id: "gba",
    label: "GBA / BBMP Bengaluru website",
    kind: "portal",
    url: "https://site.bbmp.gov.in/",
  },
  {
    id: "ward-email",
    label: "Email the ward office",
    kind: "email",
    to: "", // e.g. the ward health officer's address; leave empty to type it in the mail app
  },
  {
    id: "helpline",
    label: "Call the BBMP helpline (1533)",
    kind: "phone",
    phone: "1533",
  },
];
