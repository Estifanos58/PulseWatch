import "server-only";
import { redirect } from "next/navigation";
import { getAdminAlertEmail, getEnvReadiness, getOwnerEmail } from "@/server/env";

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

function getDefaultWorkspaceOperator(): WorkspaceOperator {
  return {
    userId: "workspace-operator",
    email: getOwnerEmail() ?? getAdminAlertEmail() ?? "Direct Console",
  };
}

/**
 * Returns the active workspace operator context whenever database configuration
 * is present. Sign-in is not required.
 */
export async function getOwnerSession(): Promise<WorkspaceOperator | null> {
  const readiness = getEnvReadiness();
  if (!readiness.isReadyForDashboard) return null;
  return getDefaultWorkspaceOperator();
}

/**
 * Page-level server guard: redirects to /setup only if required database
 * environment variables are missing. No sign-in required.
 */
export async function requireOwnerPage(): Promise<WorkspaceOperator> {
  const readiness = getEnvReadiness();
  if (!readiness.isReadyForDashboard) {
    redirect("/setup");
  }
  return getDefaultWorkspaceOperator();
}

/**
 * Server Action & API Route guard: ensures required server database
 * configuration is present before running mutations. No sign-in required.
 */
export async function requireOwnerAction(): Promise<WorkspaceOperator> {
  const readiness = getEnvReadiness();
  if (!readiness.isReadyForDashboard) {
    throw new Error("PulseWatch database configuration is incomplete.");
  }
  return getDefaultWorkspaceOperator();
}
