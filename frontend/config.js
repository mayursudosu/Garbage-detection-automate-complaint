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
