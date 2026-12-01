import { SUPABASE_CONFIG, isSupabaseConfigured } from "./config.js";

/**
 * Supabase Auth wrapper for CleanStreet:
 * - Email + password registration with one-time initial email OTP verification
 * - Email + password login for verified users (no OTP on subsequent logins)
 * - Email-based password reset + recovery password update
 * - Secure session management (never stores plain-text passwords)
 */

let client = null;

export function getSupabaseClient() {
  if (client) return client;
  if (!isSupabaseConfigured()) return null;
  if (!window.supabase?.createClient) return null;

  client = window.supabase.createClient(SUPABASE_CONFIG.url, SUPABASE_CONFIG.anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      flowType: "pkce",
    },
  });
  return client;
}

export function isAuthReady() {
  return Boolean(getSupabaseClient());
}

/**
 * Normalize Supabase Auth errors into clear, actionable codes & user-friendly messages.
 */
export function classifyAuthError(error) {
  const raw = String(error?.message || error || "").trim();
  const lower = raw.toLowerCase();

  if (lower.includes("email not confirmed") || lower.includes("not verified")) {
    return {
      code: "unverified_email",
      message: "Your email is not verified yet. Enter the OTP sent to your email or request a new code.",
    };
  }
  if (lower.includes("invalid login credentials") || lower.includes("invalid_credentials")) {
    return {
      code: "invalid_credentials",
      message: "Incorrect email or password. Please check your details and try again.",
    };
  }
  if (lower.includes("expired") || lower.includes("otp_expired")) {
    return {
      code: "otp_expired",
      message: "That 6-digit OTP has expired. Wait for the timer or click 'Resend OTP' to get a fresh code.",
    };
  }
  if (
    lower.includes("otp") ||
    (lower.includes("token") && (lower.includes("invalid") || lower.includes("not found") || lower.includes("incorrect")))
  ) {
    return {
      code: "otp_invalid",
      message: "Incorrect or invalid 6-digit OTP code. Please check your email and try again.",
    };
  }
  if (lower.includes("already registered") || lower.includes("user already exists")) {
    return {
      code: "already_registered",
      message: "An account with this email already exists. Try signing in instead.",
    };
  }
  if (lower.includes("rate limit") || lower.includes("too many requests") || lower.includes("for security purposes")) {
    return {
      code: "rate_limited",
      message: "Too many attempts. Please wait a minute before trying again.",
    };
  }
  if (lower.includes("password") && lower.includes("weak")) {
    return {
      code: "weak_password",
      message: "Please choose a stronger password (at least 8 characters with letters and numbers).",
    };
  }

  return {
    code: "unknown",
    message: raw || "Authentication failed. Please try again.",
  };
}

export function validatePasswordStrength(password) {
  if (!password || password.length < 8) {
    return "Password must be at least 8 characters long.";
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return "Password must include at least one letter and one number.";
  }
  return null;
}

/**
 * Step 1 of registration: create account with name, email & password and send
 * initial 6-digit verification OTP email via Supabase's configured Resend SMTP.
 * Email verification happens only once during registration.
 */
export async function registerWithEmail(name, email, password) {
  const sb = getSupabaseClient();
  if (!sb) {
    return { ok: false, error: { code: "not_configured", message: "Supabase Auth is not configured in frontend/config.js." } };
  }

  const cleanName = (name || "").trim();
  const { data, error } = await sb.auth.signUp({
    email: email.trim().toLowerCase(),
    password,
    options: {
      data: {
        full_name: cleanName,
      },
    },
  });

  if (error) {
    return { ok: false, error: classifyAuthError(error) };
  }

  // Supabase returns identities: [] if the email is already registered (anti-enumeration behavior)
  if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    return {
      ok: false,
      error: {
        code: "already_registered",
        message: "An account with this email already exists. Please sign in instead.",
      },
    };
  }

  return {
    ok: true,
    needsOtp: !data.session,
    user: data.user,
    session: data.session,
  };
}

/**
 * Step 2 of registration: verify the 6-digit OTP sent to the user's email
 * to activate the account and start an authenticated session.
 */
export async function verifyRegistrationOtp(email, token) {
  const sb = getSupabaseClient();
  if (!sb) {
    return { ok: false, error: { code: "not_configured", message: "Supabase Auth is not configured." } };
  }

  const cleanToken = (token || "").replace(/\D/g, "").trim();
  if (!/^\d{6}$/.test(cleanToken)) {
    return {
      ok: false,
      error: {
        code: "otp_invalid",
        message: "Please enter a valid 6-digit numeric OTP code.",
      },
    };
  }

  const { data, error } = await sb.auth.verifyOtp({
    email: email.trim().toLowerCase(),
    token: cleanToken,
    type: "signup",
  });

  if (error) {
    return { ok: false, error: classifyAuthError(error) };
  }

  return {
    ok: true,
    user: data.user,
    session: data.session,
  };
}

/**
 * Resend the initial signup verification OTP (for expired OTP or unverified email).
 */
export async function resendRegistrationOtp(email) {
  const sb = getSupabaseClient();
  if (!sb) {
    return { ok: false, error: { code: "not_configured", message: "Supabase Auth is not configured." } };
  }

  const { error } = await sb.auth.resend({
    type: "signup",
    email: email.trim().toLowerCase(),
  });

  if (error) {
    return { ok: false, error: classifyAuthError(error) };
  }

  return { ok: true };
}

/**
 * Standard login for verified users using email + password (no OTP required).
 */
export async function loginWithPassword(email, password) {
  const sb = getSupabaseClient();
  if (!sb) {
    return { ok: false, error: { code: "not_configured", message: "Supabase Auth is not configured." } };
  }

  const { data, error } = await sb.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });

  if (error) {
    return { ok: false, error: classifyAuthError(error) };
  }

  return {
    ok: true,
    user: data.user,
    session: data.session,
  };
}

/**
 * Send a secure password reset email via Supabase Auth.
 */
export async function sendPasswordReset(email) {
  const sb = getSupabaseClient();
  if (!sb) {
    return { ok: false, error: { code: "not_configured", message: "Supabase Auth is not configured." } };
  }

  const redirectTo = `${window.location.origin}${window.location.pathname}`;
  const { error } = await sb.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
    redirectTo,
  });

  if (error) {
    return { ok: false, error: classifyAuthError(error) };
  }

  return { ok: true };
}

/**
 * Complete password reset after the user opens the secure recovery link.
 */
export async function updateUserPassword(newPassword) {
  const sb = getSupabaseClient();
  if (!sb) {
    return { ok: false, error: { code: "not_configured", message: "Supabase Auth is not configured." } };
  }

  const { data, error } = await sb.auth.updateUser({ password: newPassword });
  if (error) {
    return { ok: false, error: classifyAuthError(error) };
  }

  return { ok: true, user: data.user };
}

export async function getActiveSession() {
  const sb = getSupabaseClient();
  if (!sb) return null;
  const { data } = await sb.auth.getSession();
  return data?.session || null;
}

export async function logoutUser() {
  const sb = getSupabaseClient();
  if (!sb) return;
  await sb.auth.signOut();
}

export function subscribeAuthChanges(callback) {
  const sb = getSupabaseClient();
  if (!sb) return () => {};
  const { data } = sb.auth.onAuthStateChange((event, session) => {
    callback(event, session);
  });
  return () => data?.subscription?.unsubscribe();
}
