import "server-only";
import { logStructured } from "@/server/security/sanitize";

export type SupabaseServerKeySource =
  | "SUPABASE_SECRET_KEY"
  | "SUPABASE_SERVICE_ROLE_KEY"
  | "none";

export interface EnvReadiness {
  isProduction: boolean;
  schedulingEnabled: boolean;
  supabasePublicConfigured: boolean;
  supabaseServiceConfigured: boolean;
  supabaseKeySource: SupabaseServerKeySource;
  ownerEmailConfigured: boolean;
  cronSecretConfigured: boolean;
  resendConfigured: boolean;
  alertRecipientConfigured: boolean;
  appBaseUrlConfigured: boolean;
  appBaseUrlValidForEnv: boolean;
  missingCoreVars: string[];
  missingProductionVars: string[];
  missingOptionalVars: string[];
  isReadyForDashboard: boolean;
  isReadyForProduction: boolean;
  isReadyForCron: boolean;
  isReadyForEmail: boolean;
  renderApiConfigured: boolean;
}

let legacyKeyWarned = false;

function readEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  if (!value) return undefined;
  if (
    value.startsWith("your-") ||
    value.startsWith("replace-with-") ||
    value.startsWith("re_replace_") ||
    value.startsWith("rnd_replace_") ||
    value === "MY_APP_URL"
  ) {
    return undefined;
  }
  return value;
}

function isValidBaseUrl(rawUrl: string | undefined, isProduction: boolean): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    if (isProduction) {
      const host = parsed.hostname.toLowerCase();
      if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
        return false;
      }
      if (parsed.protocol !== "https:") {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function resolveSupabaseServerKey(): {
  key: string | undefined;
  source: SupabaseServerKeySource;
} {
  const canonical = readEnv("SUPABASE_SECRET_KEY");
  if (canonical) {
    return { key: canonical, source: "SUPABASE_SECRET_KEY" };
  }

  const legacy = readEnv("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) {
    if (!legacyKeyWarned) {
      legacyKeyWarned = true;
      logStructured("warn", "legacy_supabase_key_fallback", {
        message:
          "Using deprecated SUPABASE_SERVICE_ROLE_KEY fallback; migrate to SUPABASE_SECRET_KEY.",
      });
    }
    return { key: legacy, source: "SUPABASE_SERVICE_ROLE_KEY" };
  }

  return { key: undefined, source: "none" };
}

export function isScheduledMonitoringEnabled(): boolean {
  const flag = process.env.ENABLE_SCHEDULED_MONITORING?.trim().toLowerCase();
  return flag !== "false" && flag !== "0";
}

export function getEnvReadiness(): EnvReadiness {
  const isProduction = process.env.NODE_ENV === "production";
  const schedulingEnabled = isScheduledMonitoringEnabled();

  const supabaseUrl = readEnv("NEXT_PUBLIC_SUPABASE_URL");
  const supabasePublishable = readEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  const { key: supabaseServerKey, source: supabaseKeySource } =
    resolveSupabaseServerKey();
  const ownerEmail = readEnv("OWNER_EMAIL");
  const cronSecret = readEnv("MONITOR_CRON_SECRET");
  const resendApiKey = readEnv("RESEND_API_KEY");
  const alertFrom = readEnv("ALERT_FROM_EMAIL");
  const alertRecipient = readEnv("ADMIN_ALERT_EMAIL") ?? ownerEmail;
  const appBaseUrl = readEnv("APP_BASE_URL");

  const appBaseUrlConfigured = Boolean(appBaseUrl);
  const appBaseUrlValidForEnv = isValidBaseUrl(appBaseUrl, isProduction);
  const cronSecretConfigured = Boolean(cronSecret && cronSecret.length >= 16);

  const missingCoreVars: string[] = [];
  if (!supabaseUrl) missingCoreVars.push("NEXT_PUBLIC_SUPABASE_URL");
  if (!supabaseServerKey) missingCoreVars.push("SUPABASE_SECRET_KEY");

  const missingProductionVars: string[] = [];
  if (isProduction) {
    if (!appBaseUrlValidForEnv) missingProductionVars.push("APP_BASE_URL");
    if (schedulingEnabled && !cronSecretConfigured) {
      missingProductionVars.push("MONITOR_CRON_SECRET");
    }
  }

  const missingOptionalVars: string[] = [];
  if (!cronSecretConfigured && !missingProductionVars.includes("MONITOR_CRON_SECRET")) {
    missingOptionalVars.push("MONITOR_CRON_SECRET");
  }
  if (!appBaseUrlConfigured && !missingProductionVars.includes("APP_BASE_URL")) {
    missingOptionalVars.push("APP_BASE_URL");
  }
  if (!resendApiKey) missingOptionalVars.push("RESEND_API_KEY");
  if (!alertFrom) missingOptionalVars.push("ALERT_FROM_EMAIL");
  if (!alertRecipient) missingOptionalVars.push("ADMIN_ALERT_EMAIL");

  const supabasePublicConfigured = Boolean(supabaseUrl && supabasePublishable);
  const supabaseServiceConfigured = Boolean(supabaseUrl && supabaseServerKey);
  const ownerEmailConfigured = Boolean(ownerEmail);
  const resendConfigured = Boolean(resendApiKey && alertFrom);
  const alertRecipientConfigured = Boolean(alertRecipient);

  const isReadyForDashboard = supabaseServiceConfigured;

  const isReadyForProduction =
    isReadyForDashboard && missingProductionVars.length === 0;

  const renderApiKey = readEnv("RENDER_API_KEY");
  const renderApiConfigured = Boolean(renderApiKey);

  return {
    isProduction,
    schedulingEnabled,
    supabasePublicConfigured,
    supabaseServiceConfigured,
    supabaseKeySource,
    ownerEmailConfigured,
    cronSecretConfigured,
    resendConfigured,
    alertRecipientConfigured,
    appBaseUrlConfigured,
    appBaseUrlValidForEnv,
    missingCoreVars,
    missingProductionVars,
    missingOptionalVars,
    isReadyForDashboard,
    isReadyForProduction,
    isReadyForCron: supabaseServiceConfigured && cronSecretConfigured,
    isReadyForEmail: resendConfigured && alertRecipientConfigured,
    renderApiConfigured,
  };
}

export function requirePublicSupabaseEnv(): {
  url: string;
  publishableKey: string;
} {
  const url = readEnv("NEXT_PUBLIC_SUPABASE_URL");
  const publishableKey = readEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  if (!url || !publishableKey) {
    throw new Error(
      "Missing Supabase public configuration (NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)."
    );
  }
  return { url, publishableKey };
}

export function requireServiceSupabaseEnv(): {
  url: string;
  secretKey: string;
  keySource: SupabaseServerKeySource;
} {
  const url = readEnv("NEXT_PUBLIC_SUPABASE_URL");
  const { key, source } = resolveSupabaseServerKey();
  if (!url || !key) {
    throw new Error(
      "Missing Supabase server configuration (NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY)."
    );
  }
  return { url, secretKey: key, keySource: source };
}

export function getOwnerEmail(): string | undefined {
  return readEnv("OWNER_EMAIL")?.toLowerCase();
}

export function getAdminAlertEmail(): string | undefined {
  return readEnv("ADMIN_ALERT_EMAIL") ?? readEnv("OWNER_EMAIL");
}

export function getMonitorCronSecret(): string | undefined {
  return readEnv("MONITOR_CRON_SECRET");
}

export function getResendConfig(): {
  apiKey: string;
  fromEmail: string;
} | null {
  const apiKey = readEnv("RESEND_API_KEY");
  const fromEmail = readEnv("ALERT_FROM_EMAIL");
  if (!apiKey || !fromEmail) return null;
  return { apiKey, fromEmail };
}

export function getRenderApiKey(): string | undefined {
  return readEnv("RENDER_API_KEY");
}

export function getAppBaseUrl(): string {
  const configured = readEnv("APP_BASE_URL");
  if (process.env.NODE_ENV === "production") {
    if (!configured || !isValidBaseUrl(configured, true)) {
      throw new Error(
        "APP_BASE_URL must be configured as a valid public HTTPS URL in production."
      );
    }
    return configured.replace(/\/+$/, "");
  }
  return (configured ?? "http://localhost:3000").replace(/\/+$/, "");
}
