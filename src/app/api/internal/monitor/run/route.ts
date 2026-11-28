import { NextResponse, type NextRequest } from "next/server";
import { getEnvReadiness, getMonitorCronSecret } from "@/server/env";
import { runScheduledMonitoringCycle } from "@/server/monitoring/runner";
import { logStructured, timingSafeCompare } from "@/server/security/sanitize";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// In-memory rate-limit guard against accidental burst floods (database lease is authoritative)
let lastAcceptedTriggerMs = 0;
const MIN_TRIGGER_GAP_MS = 5_000;

function extractBearerToken(request: NextRequest): string | null {
  const authHeader = request.headers.get("authorization");
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() ?? null;
}

export async function POST(request: NextRequest) {
  const readiness = getEnvReadiness();
  const configuredSecret = getMonitorCronSecret();

  if (!readiness.schedulingEnabled) {
    return NextResponse.json(
      {
        error: "Scheduled monitoring is disabled (ENABLE_SCHEDULED_MONITORING=false).",
      },
      { status: 503 }
    );
  }

  if (!readiness.supabaseServiceConfigured || !configuredSecret) {
    return NextResponse.json(
      {
        error: "Scheduler endpoint is not configured on the server.",
      },
      { status: 503 }
    );
  }

  const providedToken = extractBearerToken(request);
  if (!providedToken || !timingSafeCompare(configuredSecret, providedToken)) {
    logStructured("warn", "scheduler_unauthorized_request", {
      hasAuthHeader: Boolean(request.headers.get("authorization")),
    });
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Reject any attempt to pass custom target URLs or threshold overrides in request body
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (contentLength > 256) {
    return NextResponse.json(
      { error: "Request payload not accepted on scheduler route." },
      { status: 400 }
    );
  }

  const nowMs = Date.now();
  if (nowMs - lastAcceptedTriggerMs < MIN_TRIGGER_GAP_MS) {
    return NextResponse.json(
      {
        status: "skipped",
        skippedReason: "rate_limited",
      },
      { status: 429 }
    );
  }
  lastAcceptedTriggerMs = nowMs;

  const summary = await runScheduledMonitoringCycle();

  const statusCode =
    summary.status === "failed" ? 500 : summary.status === "skipped" ? 202 : 200;

  return NextResponse.json(
    {
      runId: summary.runId,
      status: summary.status,
      skippedReason: summary.skippedReason ?? null,
      monitorsDue: summary.monitorsDue,
      monitorsProcessed: summary.monitorsProcessed,
      monitorsSkippedLease: summary.monitorsSkippedLease,
      checksSucceeded: summary.checksSucceeded,
      checksFailed: summary.checksFailed,
      notificationsSent: summary.notificationsSent,
      durationMs: summary.durationMs,
    },
    {
      status: statusCode,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}
