import { NextResponse } from "next/server";
import { getOperationalHealthSummary } from "@/server/health/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Operational health summary endpoint distinguishing environment configuration
 * from live database connectivity, actual scheduler run history, and
 * notification outbox delivery failures.
 */
export async function GET() {
  const summary = await getOperationalHealthSummary();
  const httpStatus = summary.status === "healthy" ? 200 : 503;

  return NextResponse.json(summary, {
    status: httpStatus,
    headers: {
      "Cache-Control": "no-store",
    },
  });
}
