import { createClient } from "@supabase/supabase-js";

/**
 * Financial operations use the dedicated Beauty OS database, not the shared
 * booking/authentication Supabase connection. Server-only; fail closed.
 */
const BEAUTY_OS_URL = "https://bfzquejrtgqzzarhkiya.supabase.co";

export function createBeautyOsFinanceClient() {
  if (typeof window !== "undefined") throw new Error("Finance client is server-only");
  const configuredUrl = process.env.BEAUTY_OS_SUPABASE_URL?.trim().replace(/\/$/, "");
  const secret = process.env.BEAUTY_OS_SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (configuredUrl !== BEAUTY_OS_URL || !secret) {
    console.error("[beauty-os-finance] dedicated_database_config_invalid");
    return null;
  }
  return createClient(configuredUrl, secret, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export type BeautyOsFinanceKeyRole =
  | "service_role"
  | "anon"
  | "authenticated"
  | "unknown"
  | "missing";

/**
 * Role of the configured server key, without ever exposing its value:
 * legacy JWT keys carry a `role` claim; new-style sb_secret_ keys are
 * the service role and sb_publishable_ keys are anon-equivalent. A
 * non-service key explains 42501 table/RPC permission errors even when
 * the env var name says SERVICE_ROLE.
 */
export function beautyOsFinanceKeyRole(secret: string | undefined): BeautyOsFinanceKeyRole {
  const key = secret?.trim();
  if (!key) return "missing";
  if (key.startsWith("sb_secret_")) return "service_role";
  if (key.startsWith("sb_publishable_")) return "anon";
  const parts = key.split(".");
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(
        Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"),
      ) as { role?: unknown };
      if (payload.role === "service_role") return "service_role";
      if (payload.role === "anon") return "anon";
      if (payload.role === "authenticated") return "authenticated";
    } catch {
      return "unknown";
    }
  }
  return "unknown";
}

/** Names only, never values: lets screens name the missing setting. */
export function getBeautyOsFinanceConfigStatus(): {
  configured: boolean;
  missing: string[];
  urlMatchesFinance: boolean;
  keyRole: BeautyOsFinanceKeyRole;
} {
  const configuredUrl = process.env.BEAUTY_OS_SUPABASE_URL?.trim().replace(/\/$/, "");
  const secret = process.env.BEAUTY_OS_SUPABASE_SERVICE_ROLE_KEY?.trim();
  const missing: string[] = [];
  if (!configuredUrl) missing.push("BEAUTY_OS_SUPABASE_URL");
  if (!secret) missing.push("BEAUTY_OS_SUPABASE_SERVICE_ROLE_KEY");
  const urlMatchesFinance = configuredUrl === BEAUTY_OS_URL;
  return {
    configured: missing.length === 0 && urlMatchesFinance,
    missing,
    urlMatchesFinance,
    keyRole: beautyOsFinanceKeyRole(secret),
  };
}
