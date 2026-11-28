import "server-only";
import { redirect } from "next/navigation";
import { getEnvReadiness, getOwnerEmail } from "@/server/env";
import {
  createSupabaseServiceClient,
  createSupabaseUserServerClient,
} from "@/server/db/supabase-server";
import { logStructured } from "@/server/security/sanitize";

export interface AuthenticatedOwner {
  userId: string;
  email: string;
}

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

/**
 * Ensures the `owner_access_control` table matches `OWNER_EMAIL` so PostgreSQL
 * RLS policies stay synchronized with the server environment configuration.
 */
async function syncOwnerRlsAnchor(ownerEmail: string): Promise<void> {
  try {
    const admin = createSupabaseServiceClient();
    await admin.from("owner_access_control").upsert(
      {
        id: "owner",
        owner_email: ownerEmail.toLowerCase(),
      },
      { onConflict: "id" }
    );
  } catch (err) {
    logStructured("warn", "owner_rls_sync_failed", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Returns the verified single-owner session or null if unauthenticated or unauthorized.
 */
export async function getOwnerSession(): Promise<AuthenticatedOwner | null> {
  const readiness = getEnvReadiness();
  if (!readiness.isReadyForDashboard) return null;

  const ownerEmail = getOwnerEmail();
  if (!ownerEmail) return null;

  try {
    const supabase = await createSupabaseUserServerClient();
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();

    if (error || !user || !user.email) {
      return null;
    }

    if (!isAuthorizedOwnerEmail(user.email, ownerEmail)) {
      logStructured("warn", "unauthorized_user_blocked", {
        userId: user.id,
      });
      return null;
    }

    await syncOwnerRlsAnchor(ownerEmail);

    return {
      userId: user.id,
      email: user.email,
    };
  } catch (err) {
    logStructured("error", "auth_session_check_failed", {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Page-level server guard: redirects unauthenticated callers to /login
 * (or /setup if core environment variables are missing).
 */
export async function requireOwnerPage(): Promise<AuthenticatedOwner> {
  const readiness = getEnvReadiness();
  if (!readiness.isReadyForDashboard) {
    redirect("/setup");
  }

  const owner = await getOwnerSession();
  if (!owner) {
    redirect("/login");
  }
  return owner;
}

/**
 * Server Action & API Route guard: throws an explicit authorization error
 * instead of redirecting, ensuring mutations can never run unauthorized.
 */
export async function requireOwnerAction(): Promise<AuthenticatedOwner> {
  const readiness = getEnvReadiness();
  if (!readiness.isReadyForDashboard) {
    throw new Error("PulseWatch environment configuration is incomplete.");
  }

  const owner = await getOwnerSession();
  if (!owner) {
    throw new Error("Unauthorized: owner authentication required.");
  }
  return owner;
}
