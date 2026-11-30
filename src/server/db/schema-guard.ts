import "server-only";
import { redirect } from "next/navigation";
import { isMissingSchemaError } from "@/server/repositories/pulsewatch-repository";

/**
 * Wraps a dashboard Server Component data loader and redirects cleanly to
 * `/setup?reason=migrations_pending` when the connected Supabase database has
 * not yet had the PulseWatch SQL migrations applied (`PGRST205` / `42P01`).
 *
 * Real database outages, connection timeouts, and unexpected errors are
 * re-thrown so they are never silently masked.
 */
export async function withSchemaSetupRedirect<T>(
  loader: () => Promise<T>
): Promise<T> {
  try {
    return await loader();
  } catch (error) {
    if (isMissingSchemaError(error)) {
      redirect("/setup?reason=migrations_pending");
    }
    throw error;
  }
}
