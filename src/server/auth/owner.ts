import "server-only";
import { redirect } from "next/navigation";
import { createSupabaseUserServerClient } from "@/server/db/supabase-server";
import {
  getAdminAlertEmail,
  getEnvReadiness,
  getMonitorCronSecret,
  getOwnerEmail,
} from "@/server/env";
import { timingSafeCompare } from "@/server/security/sanitize";

export interface WorkspaceOperator {
  userId: string;
  email: string;
}

export type AuthenticatedOwner = WorkspaceOperator;

export function isAuthorizedOwnerEmail(
  candidateEmail: string | null | undefined,
  configuredOwnerEmail: string | undefined = getOwnerEmail()
): boolean {
  if (!candidateEmail || !configuredOwnerEmail) return false;
  return (
    candidateEmail.trim().toLowerCase() ===
    configuredOwnerEmail.trim().toLowerCase()
  );
}

export function isVerifiedOwnerUser(
  user: {
    email?: string | null;
    email_confirmed_at?: string | null;
    confirmed_at?: string | null;
  } | null,
  configuredOwnerEmail: string | undefined = getOwnerEmail()
): boolean {
  if (!user || !user.email) return false;
  const isConfirmed = Boolean(user.email_confirmed_at || user.confirmed_at);
  if (!isConfirmed) return false;
  return isAuthorizedOwnerEmail(user.email, configuredOwnerEmail);
}

/**
 * Verifies a genuine authenticated Supabase Auth session belonging to the
 * configured single owner (`OWNER_EMAIL`) with a confirmed email address.
 * Never returns a default/unauthenticated operator.
 */
export async function getVerifiedOwnerAuthSession(): Promise<AuthenticatedOwner | null> {
  const readiness = getEnvReadiness();
  const configuredOwnerEmail = getOwnerEmail();
  if (!readiness.supabasePublicConfigured || !configuredOwnerEmail) {
    return null;
  }

  try {
    const supabase = await createSupabaseUserServerClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return null;
    if (!isVerifiedOwnerUser(data.user, configuredOwnerEmail)) return null;
    return {
      userId: data.user.id,
      email: data.user.email ?? configuredOwnerEmail,
    };
  } catch {
    return null;
  }
}

/**
 * Authorizes access to detailed operational health diagnostics (`/api/health`).
 * Accepts either:
 *   1. An authenticated single-owner Supabase Auth session, OR
 *   2. A valid server-to-server `Authorization: Bearer <MONITOR_CRON_SECRET>` header
 *      for trusted internal monitoring or deployment verification scripts.
 */
export async function isAuthorizedHealthRequest(
  request?: Request | { headers: { get: (name: string) => string | null } }
): Promise<{ authorized: boolean; authMethod: "owner_session" | "cron_bearer" | "none" }> {
  const configuredSecret = getMonitorCronSecret();
  const authHeader = request?.headers.get("authorization");
  if (authHeader && configuredSecret) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    const provided = match?.[1]?.trim();
    if (provided && timingSafeCompare(configuredSecret, provided)) {
      return { authorized: true, authMethod: "cron_bearer" };
    }
  }

  const ownerSession = await getVerifiedOwnerAuthSession();
  if (ownerSession) {
    return { authorized: true, authMethod: "owner_session" };
  }

  return { authorized: false, authMethod: "none" };
}

function getDefaultWorkspaceOperator(): WorkspaceOperator {
  return {
    userId: "workspace-operator",
    email: getOwnerEmail() ?? getAdminAlertEmail() ?? "Direct Console",
  };
}

/**
 * Returns the active workspace operator context whenever database configuration
 * is present.
 */
export async function getOwnerSession(): Promise<WorkspaceOperator | null> {
  const readiness = getEnvReadiness();
  if (!readiness.isReadyForDashboard) return null;
  const verified = await getVerifiedOwnerAuthSession();
  return verified ?? getDefaultWorkspaceOperator();
}

/**
 * Page-level server guard: redirects to /setup only if required database
 * environment variables are missing.
 */
export async function requireOwnerPage(): Promise<WorkspaceOperator> {
  const readiness = getEnvReadiness();
  if (!readiness.isReadyForDashboard) {
    redirect("/setup");
  }
  const verified = await getVerifiedOwnerAuthSession();
  return verified ?? getDefaultWorkspaceOperator();
}

/**
 * Server Action & API Route guard: ensures required server database
 * configuration is present before running mutations.
 */
export async function requireOwnerAction(): Promise<WorkspaceOperator> {
  const readiness = getEnvReadiness();
  if (!readiness.isReadyForDashboard) {
    throw new Error("PulseWatch database configuration is incomplete.");
  }
  const verified = await getVerifiedOwnerAuthSession();
  return verified ?? getDefaultWorkspaceOperator();
}
