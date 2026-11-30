import { NextResponse } from "next/server";
import { getEnvReadiness } from "@/server/env";
import { checkDatabaseConnectivity } from "@/server/health/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Sanitized readiness probe for external infrastructure checks (e.g. Vercel,
 * load balancers, deployment health gates).
 *
 * Verifies required server configuration and live PostgreSQL connectivity
 * internally, returning 200 (`ready`) or 503 (`not_ready`) WITHOUT exposing
 * environment variable names, database error strings, latencies, scheduler
 * history, or notification queue counts to unauthenticated callers.
 */
export async function GET() {
  const readiness = getEnvReadiness();
  const database = await checkDatabaseConnectivity();

  const ready =
    readiness.isReadyForDashboard &&
    (!readiness.isProduction || readiness.isReadyForProduction) &&
    database.status === "connected";

  return NextResponse.json(
    {
      service: "pulsewatch",
      ready,
      status: ready ? "ready" : "not_ready",
      timestamp: new Date().toISOString(),
    },
    {
      status: ready ? 200 : 503,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}
