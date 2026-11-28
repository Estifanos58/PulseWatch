import "server-only";
import crypto from "crypto";
import { performance } from "perf_hooks";
import { MONITORING_DEFAULTS } from "@/lib/constants/monitoring";
import { formatSafeDisplayTarget } from "@/lib/formatting";
import { getAdminAlertEmail } from "@/server/env";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import {
  executeMonitorCheck,
  type CheckExecutionResult,
} from "@/server/monitoring/check-executor";
import { evaluateMonitorTransition } from "@/server/monitoring/state-machine";
import { dispatchDueNotifications } from "@/server/notifications/dispatcher";
import { logStructured, sanitizeErrorMessage } from "@/server/security/sanitize";
import type { MonitorRecord } from "@/types/database";

export interface ScheduledRunSummary {
  runId: string;
  status: "completed" | "partial" | "failed" | "skipped";
  skippedReason?: string;
  monitorsDue: number;
  monitorsProcessed: number;
  checksSucceeded: number;
  checksFailed: number;
  notificationsSent: number;
  durationMs: number;
}

interface DueMonitorWithProject extends MonitorRecord {
  projects: { name: string; slug: string; archived_at: string | null } | null;
}

/**
 * Normalizes a scheduled timestamp to the nearest second boundary so duplicate
 * retries targeting the same check slot collide cleanly on `(monitor_id, scheduled_for)`.
 */
function normalizeScheduledSlot(isoString: string): string {
  const ms = Date.parse(isoString);
  if (Number.isNaN(ms)) return new Date().toISOString();
  return new Date(Math.floor(ms / 1000) * 1000).toISOString();
}

/**
 * Bounded concurrency helper so outbound checks never exceed CONCURRENCY_LIMIT.
 */
async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let index = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);

  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const currentIndex = index;
      index += 1;
      if (currentIndex >= items.length) return;
      await worker(items[currentIndex]);
    }
  });

  await Promise.all(workers);
}

/**
 * Executes a single monitor check and persists the check + state transition +
 * incident + transactional notification outbox atomically via SQL RPC.
 */
async function processSingleMonitor(params: {
  monitor: DueMonitorWithProject;
  runId: string;
  scheduledFor: string;
  hasOpenIncident: boolean;
  fallbackAlertEmail: string | null;
}): Promise<{
  check: CheckExecutionResult;
  duplicate: boolean;
  incidentAction: "none" | "open" | "resolve";
}> {
  const admin = createSupabaseServiceClient();
  const { monitor } = params;

  const check = await executeMonitorCheck({
    targetUrl: monitor.target_url,
    httpMethod: monitor.http_method,
    expectedStatusCodes: monitor.expected_status_codes,
    expectedBodyText: monitor.expected_body_text,
    timeoutMs: monitor.timeout_ms,
    slowThresholdMs: monitor.slow_threshold_ms,
  });

  const transition = evaluateMonitorTransition(
    {
      currentStatus: monitor.current_status,
      consecutiveFailures: monitor.consecutive_failures,
      consecutiveSuccesses: monitor.consecutive_successes,
      firstFailureAt: monitor.first_failure_at,
      failureThreshold: monitor.failure_threshold,
      recoveryThreshold: monitor.recovery_threshold,
      hasOpenIncident: params.hasOpenIncident,
    },
    check.outcome,
    check.completedAt
  );

  const nextCheckAt = new Date(
    Date.parse(check.completedAt) + monitor.interval_seconds * 1000
  ).toISOString();

  const projectName = monitor.projects?.name ?? "Project";
  const safeTargetLabel = formatSafeDisplayTarget(monitor.target_url);

  const { data: rpcResult, error: rpcError } = await admin.rpc(
    "record_monitor_check_and_transition",
    {
      p_monitor_id: monitor.id,
      p_run_id: params.runId,
      p_scheduled_for: params.scheduledFor,
      p_started_at: check.startedAt,
      p_completed_at: check.completedAt,
      p_outcome: check.outcome,
      p_http_status: check.httpStatus,
      p_response_time_ms: check.responseTimeMs,
      p_error_code: check.errorCode,
      p_error_summary: check.errorSummary,
      p_next_status: transition.nextStatus,
      p_consecutive_failures: transition.consecutiveFailures,
      p_consecutive_successes: transition.consecutiveSuccesses,
      p_first_failure_at: transition.firstFailureAt,
      p_next_check_at: nextCheckAt,
      p_incident_action: transition.incidentAction,
      p_incident_started_at: transition.incidentStartedAt,
      p_incident_reason_code: check.errorCode ?? "http_error",
      p_incident_summary:
        check.errorSummary ?? "Monitor failed consecutive availability checks",
      p_fallback_alert_email: params.fallbackAlertEmail ?? "",
      p_outbox_payload: {
        project_name: projectName,
        monitor_name: monitor.name,
        monitor_type: monitor.type,
        safe_target_label: safeTargetLabel,
        reason_code: check.errorCode ?? "http_error",
        summary:
          check.errorSummary ?? "Monitor failed consecutive availability checks",
        consecutive_failures: transition.consecutiveFailures,
        latest_response_time_ms: check.responseTimeMs,
        current_status: transition.nextStatus,
      },
    }
  );

  if (rpcError) {
    throw new Error(`Persistence RPC failed: ${rpcError.message}`);
  }

  const parsed = (rpcResult ?? {}) as { duplicate?: boolean };
  return {
    check,
    duplicate: Boolean(parsed.duplicate),
    incidentAction: transition.incidentAction,
  };
}

/**
 * Scheduled one-minute monitoring runner invoked by `POST /api/internal/monitor/run`.
 */
export async function runScheduledMonitoringCycle(): Promise<ScheduledRunSummary> {
  const admin = createSupabaseServiceClient();
  const runId = crypto.randomUUID();
  const startMono = performance.now();
  const startedAtIso = new Date().toISOString();
  const fallbackAlertEmail = getAdminAlertEmail() ?? null;

  // 1. Acquire database-backed execution lease
  const { data: leaseAcquired, error: leaseError } = await admin.rpc(
    "acquire_monitoring_lease",
    {
      p_lock_key: MONITORING_DEFAULTS.LEASE_LOCK_KEY,
      p_owner_run_id: runId,
      p_ttl_seconds: MONITORING_DEFAULTS.LEASE_TTL_SECONDS,
    }
  );

  if (leaseError) {
    const durationMs = Math.round(performance.now() - startMono);
    logStructured("error", "monitor_lease_error", {
      runId,
      error: leaseError.message,
    });
    return {
      runId,
      status: "failed",
      skippedReason: "lease_acquisition_error",
      monitorsDue: 0,
      monitorsProcessed: 0,
      checksSucceeded: 0,
      checksFailed: 0,
      notificationsSent: 0,
      durationMs,
    };
  }

  if (!leaseAcquired) {
    const durationMs = Math.round(performance.now() - startMono);
    // Record skipped run for operational visibility
    await admin.from("monitoring_runs").insert({
      id: runId,
      trigger_source: "cron",
      started_at: startedAtIso,
      finished_at: new Date().toISOString(),
      status: "skipped",
      error_summary: "Active monitoring lease held by another run",
    });

    return {
      runId,
      status: "skipped",
      skippedReason: "lease_held",
      monitorsDue: 0,
      monitorsProcessed: 0,
      checksSucceeded: 0,
      checksFailed: 0,
      notificationsSent: 0,
      durationMs,
    };
  }

  let monitorsDue = 0;
  let monitorsProcessed = 0;
  let checksSucceeded = 0;
  let checksFailed = 0;
  let notificationsSent = 0;
  let engineErrors = 0;
  let lastEngineError: string | null = null;
  let budgetExceeded = false;

  try {
    // 2. Insert monitoring_runs record
    await admin.from("monitoring_runs").insert({
      id: runId,
      trigger_source: "cron",
      started_at: startedAtIso,
      status: "running",
    });

    // 3. Select due active monitors belonging to non-archived projects
    const nowIso = new Date().toISOString();
    const { data: rawMonitors, error: queryError } = await admin
      .from("monitors")
      .select("*, projects!inner(name, slug, archived_at)")
      .eq("is_active", true)
      .is("projects.archived_at", null)
      .lte("next_check_at", nowIso)
      .order("next_check_at", { ascending: true })
      .limit(MONITORING_DEFAULTS.BATCH_LIMIT);

    if (queryError) {
      throw new Error(`Failed to fetch due monitors: ${queryError.message}`);
    }

    const dueMonitors = (rawMonitors ?? []) as unknown as DueMonitorWithProject[];
    monitorsDue = dueMonitors.length;

    // 4. Preload open incidents for the batch
    const monitorIds = dueMonitors.map((m) => m.id);
    const openIncidentMonitorIds = new Set<string>();

    if (monitorIds.length > 0) {
      const { data: openIncidents } = await admin
        .from("incidents")
        .select("monitor_id")
        .eq("state", "open")
        .in("monitor_id", monitorIds);

      for (const row of openIncidents ?? []) {
        openIncidentMonitorIds.add(row.monitor_id);
      }
    }

    // 5. Process due monitors with controlled concurrency and explicit execution budget
    await runWithConcurrency(
      dueMonitors,
      MONITORING_DEFAULTS.CONCURRENCY_LIMIT,
      async (monitor) => {
        if (performance.now() - startMono >= MONITORING_DEFAULTS.RUN_BUDGET_MS) {
          budgetExceeded = true;
          return;
        }

        try {
          const result = await processSingleMonitor({
            monitor,
            runId,
            scheduledFor: normalizeScheduledSlot(monitor.next_check_at),
            hasOpenIncident: openIncidentMonitorIds.has(monitor.id),
            fallbackAlertEmail,
          });

          monitorsProcessed += 1;
          if (
            result.check.outcome === "success" ||
            result.check.outcome === "slow"
          ) {
            checksSucceeded += 1;
          } else {
            checksFailed += 1;
          }
        } catch (err) {
          engineErrors += 1;
          lastEngineError = sanitizeErrorMessage(err);
          logStructured("error", "monitor_check_engine_error", {
            runId,
            monitorId: monitor.id,
            error: lastEngineError,
          });
        }
      }
    );

    // 6. Dispatch pending/retryable email notifications (never fails the monitoring run)
    try {
      const dispatchResult = await dispatchDueNotifications({ runId });
      notificationsSent = dispatchResult.sent;
    } catch (err) {
      logStructured("error", "outbox_dispatch_error", {
        runId,
        error: sanitizeErrorMessage(err),
      });
    }

    const finalStatus: "completed" | "partial" | "failed" =
      engineErrors > 0 && monitorsProcessed === 0
        ? "failed"
        : engineErrors > 0 || budgetExceeded
          ? "partial"
          : "completed";

    const errorSummary =
      lastEngineError ??
      (budgetExceeded
        ? "Execution budget reached; remaining monitors will run on next cycle"
        : null);

    await admin
      .from("monitoring_runs")
      .update({
        finished_at: new Date().toISOString(),
        status: finalStatus,
        monitors_due: monitorsDue,
        monitors_processed: monitorsProcessed,
        checks_succeeded: checksSucceeded,
        checks_failed: checksFailed,
        error_summary: errorSummary,
      })
      .eq("id", runId);

    const durationMs = Math.round(performance.now() - startMono);
    logStructured("info", "monitor_run_finished", {
      runId,
      status: finalStatus,
      monitorsDue,
      monitorsProcessed,
      checksSucceeded,
      checksFailed,
      notificationsSent,
      durationMs,
    });

    return {
      runId,
      status: finalStatus,
      monitorsDue,
      monitorsProcessed,
      checksSucceeded,
      checksFailed,
      notificationsSent,
      durationMs,
    };
  } catch (err) {
    const safeErr = sanitizeErrorMessage(err);
    await admin
      .from("monitoring_runs")
      .update({
        finished_at: new Date().toISOString(),
        status: "failed",
        monitors_due: monitorsDue,
        monitors_processed: monitorsProcessed,
        checks_succeeded: checksSucceeded,
        checks_failed: checksFailed,
        error_summary: safeErr,
      })
      .eq("id", runId);

    logStructured("error", "monitor_run_failed", { runId, error: safeErr });

    return {
      runId,
      status: "failed",
      monitorsDue,
      monitorsProcessed,
      checksSucceeded,
      checksFailed,
      notificationsSent,
      durationMs: Math.round(performance.now() - startMono),
    };
  } finally {
    // 7. Always release the database lease
    await admin.rpc("release_monitoring_lease", {
      p_lock_key: MONITORING_DEFAULTS.LEASE_LOCK_KEY,
      p_owner_run_id: runId,
    });
  }
}

/**
 * Executes a single authenticated manual check using the exact same validation,
 * SSRF-safe executor, state machine, and atomic persistence pipeline.
 */
export async function runManualMonitorCheck(monitorId: string): Promise<{
  check: CheckExecutionResult;
  incidentAction: "none" | "open" | "resolve";
}> {
  const admin = createSupabaseServiceClient();
  const fallbackAlertEmail = getAdminAlertEmail() ?? null;

  const { data: rawMonitor, error } = await admin
    .from("monitors")
    .select("*, projects!inner(name, slug, archived_at)")
    .eq("id", monitorId)
    .single();

  if (error || !rawMonitor) {
    throw new Error("Monitor not found.");
  }

  const monitor = rawMonitor as unknown as DueMonitorWithProject;

  // Rate limit manual checks per monitor to prevent abuse
  if (monitor.last_checked_at) {
    const elapsedMs = Date.now() - Date.parse(monitor.last_checked_at);
    if (elapsedMs < MONITORING_DEFAULTS.MANUAL_CHECK_COOLDOWN_MS) {
      const waitSec = Math.ceil(
        (MONITORING_DEFAULTS.MANUAL_CHECK_COOLDOWN_MS - elapsedMs) / 1000
      );
      throw new Error(
        `Please wait ${waitSec}s before triggering another manual check on this monitor.`
      );
    }
  }

  const runId = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  await admin.from("monitoring_runs").insert({
    id: runId,
    trigger_source: "manual",
    started_at: nowIso,
    status: "running",
    monitors_due: 1,
  });

  const { data: openIncidents } = await admin
    .from("incidents")
    .select("id")
    .eq("monitor_id", monitor.id)
    .eq("state", "open")
    .limit(1);

  const hasOpenIncident = (openIncidents?.length ?? 0) > 0;

  try {
    const result = await processSingleMonitor({
      monitor,
      runId,
      scheduledFor: nowIso,
      hasOpenIncident,
      fallbackAlertEmail,
    });

    const isSuccess =
      result.check.outcome === "success" || result.check.outcome === "slow";

    await admin
      .from("monitoring_runs")
      .update({
        finished_at: new Date().toISOString(),
        status: "completed",
        monitors_processed: 1,
        checks_succeeded: isSuccess ? 1 : 0,
        checks_failed: isSuccess ? 0 : 1,
      })
      .eq("id", runId);

    if (result.incidentAction !== "none") {
      await dispatchDueNotifications({ runId });
    }

    return {
      check: result.check,
      incidentAction: result.incidentAction,
    };
  } catch (err) {
    await admin
      .from("monitoring_runs")
      .update({
        finished_at: new Date().toISOString(),
        status: "failed",
        error_summary: sanitizeErrorMessage(err),
      })
      .eq("id", runId);
    throw err;
  }
}
