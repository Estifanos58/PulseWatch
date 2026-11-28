import "server-only";

export interface EnvReadiness {
  supabasePublicConfigured: boolean;
  supabaseServiceConfigured: boolean;
  ownerEmailConfigured: boolean;
  cronSecretConfigured: boolean;
  resendConfigured: boolean;
  appBaseUrlConfigured: boolean;
  missingCoreVars: string[];
  missingOptionalVars: string[];
  isReadyForDashboard: boolean;
  isReadyForCron: boolean;
  isReadyForEmail: boolean;
}

function readEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  if (!value) return undefined;
  if (
    value.startsWith("your-") ||
    value.startsWith("replace-with-") ||
    value.startsWith("re_replace_") ||
    value === "MY_APP_URL"
  ) {
    return undefined;
  }
  return value;
}

export function getEnvReadiness(): EnvReadiness {
  const supabaseUrl = readEnv("NEXT_PUBLIC_SUPABASE_URL");
  const supabasePublishable = readEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  const supabaseService = readEnv("SUPABASE_SERVICE_ROLE_KEY");
  const ownerEmail = readEnv("OWNER_EMAIL");
  const cronSecret = readEnv("MONITOR_CRON_SECRET");
  const resendApiKey = readEnv("RESEND_API_KEY");
  const alertFrom = readEnv("ALERT_FROM_EMAIL");
  const appBaseUrl = readEnv("APP_BASE_URL");

  const missingCoreVars: string[] = [];
  if (!supabaseUrl) missingCoreVars.push("NEXT_PUBLIC_SUPABASE_URL");
  if (!supabasePublishable)
    missingCoreVars.push("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  if (!supabaseService) missingCoreVars.push("SUPABASE_SERVICE_ROLE_KEY");
  if (!ownerEmail) missingCoreVars.push("OWNER_EMAIL");

  const missingOptionalVars: string[] = [];
  if (!cronSecret) missingOptionalVars.push("MONITOR_CRON_SECRET");
  if (!resendApiKey) missingOptionalVars.push("RESEND_API_KEY");
  if (!alertFrom) missingOptionalVars.push("ALERT_FROM_EMAIL");
  if (!appBaseUrl) missingOptionalVars.push("APP_BASE_URL");

  const supabasePublicConfigured = Boolean(supabaseUrl && supabasePublishable);
  const supabaseServiceConfigured = Boolean(supabaseUrl && supabaseService);
  const ownerEmailConfigured = Boolean(ownerEmail);
  const cronSecretConfigured = Boolean(cronSecret && cronSecret.length >= 16);
  const resendConfigured = Boolean(resendApiKey && alertFrom);
  const appBaseUrlConfigured = Boolean(appBaseUrl);

  return {
    supabasePublicConfigured,
    supabaseServiceConfigured,
    ownerEmailConfigured,
    cronSecretConfigured,
    resendConfigured,
    appBaseUrlConfigured,
    missingCoreVars,
    missingOptionalVars,
    isReadyForDashboard:
      supabasePublicConfigured &&
      supabaseServiceConfigured &&
      ownerEmailConfigured,
    isReadyForCron: supabaseServiceConfigured && cronSecretConfigured,
    isReadyForEmail: resendConfigured,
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
  serviceRoleKey: string;
} {
  const url = readEnv("NEXT_PUBLIC_SUPABASE_URL");
  const serviceRoleKey = readEnv("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceRoleKey) {
    throw new Error(
      "Missing Supabase server configuration (NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY)."
    );
  }
  return { url, serviceRoleKey };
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

export function getAppBaseUrl(): string {
  return (readEnv("APP_BASE_URL") ?? "http://localhost:3000").replace(
    /\/+$/,
    ""
  );
}
