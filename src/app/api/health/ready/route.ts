import { NextResponse } from "next/server";
import { getEnvReadiness } from "@/server/env";
import { checkDatabaseConnectivity } from "@/server/health/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Readiness probe: verifies required environment configuration AND live
 * PostgreSQL connectivity. Returns 200 only when ready to serve requests,
 * and 503 when unconfigured or unable to reach the database.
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
      status: ready ? "ready" : "not_ready",
      timestamp: new Date().toISOString(),
      checks: {
        configuration: {
          ok:
            readiness.isReadyForDashboard &&
            (!readiness.isProduction || readiness.isReadyForProduction),
          missingCoreVars: readiness.missingCoreVars,
          missingProductionVars: readiness.missingProductionVars,
        },
        database,
      },
    },
    {
      status: ready ? 200 : 503,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}
