import { NextResponse, type NextRequest } from "next/server";
import { isAuthorizedHealthRequest } from "@/server/auth/owner";
import { getOperationalHealthSummary } from "@/server/health/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Protected operational health diagnostics endpoint.
 *
 * Requires either an authenticated single-owner Supabase Auth session or a valid
 * `Authorization: Bearer <MONITOR_CRON_SECRET>` header. Unauthenticated requests
 * are rejected with 401 so database errors, scheduler history, environment
 * variable names, webhook failures, and notification counts are never leaked.
 */
export async function GET(request: NextRequest) {
  const auth = await isAuthorizedHealthRequest(request);
  if (!auth.authorized) {
    return NextResponse.json(
      {
        error: "Unauthorized",
      },
      {
        status: 401,
        headers: {
          "Cache-Control": "no-store",
          "WWW-Authenticate": 'Bearer realm="pulsewatch-health"',
        },
      }
    );
  }

  const summary = await getOperationalHealthSummary();
  const httpStatus = summary.status === "healthy" ? 200 : 503;

  return NextResponse.json(summary, {
    status: httpStatus,
    headers: {
      "Cache-Control": "no-store",
    },
  });
}
