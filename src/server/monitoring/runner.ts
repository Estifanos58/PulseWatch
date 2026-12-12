import "server-only";
import crypto from "crypto";
import { performance } from "perf_hooks";
import { MONITORING_DEFAULTS, type MonitorStatus } from "@/lib/constants/monitoring";
import { formatSafeDisplayTarget } from "@/lib/formatting";
import { getAdminAlertEmail } from "@/server/env";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import {
  executeMonitorCheck,
  type CheckExecutionConfig,
  type CheckExecutionResult,
} from "@/server/monitoring/check-executor";
import { dispatchDueNotifications } from "@/server/notifications/dispatcher";
import { processServiceSleepLifecycle } from "@/server/scheduling/lifecycle";
import { logStructured, sanitizeErrorMessage } from "@/server/security/sanitize";
import type { MonitorRecord } from "@/types/database";

export interface ScheduledRunSummary {
  runId: string;
  status: "completed" | "partial" | "failed" | "skipped";
  skippedReason?: string;
  monitorsDue: number;
  monitorsProcessed: number;
  monitorsSkippedLease: number;
  checksSucceeded: number;
  checksFailed: number;
  notificationsSent: number;
  durationMs: number;
}

export interface AtomicCheckRpcResponse {
  applied: boolean;
  reason?: string | null;
  duplicate: boolean;
  stale_out_of_order: boolean;
  config_changed: boolean;
  check_id?: string | null;
  next_status?: MonitorStatus;
  consecutive_failures?: number;
  consecutive_successes?: number;
  incident_action?: "none" | "open" | "resolve";
  incident_id?: string | null;
  outbox_id?: string | null;
}

export interface DueMonitorWithProject extends MonitorRecord {
  projects: { name: string; slug: string; archived_at: string | null } | null;
}

export interface SingleMonitorProcessResult {
  check: CheckExecutionResult | null;
  skippedDueToLease: boolean;
  applied: boolean;
  duplicate: boolean;
  staleOutOfOrder: boolean;
  configChanged: boolean;
  incidentAction: "none" | "open" | "resolve";
  nextStatus: MonitorStatus | null;
}

export interface MonitorExecutionPorts {
  acquireMonitorLease: (
    monitorId: string,
    ownerRunId: string,
    ttlSeconds: number
  ) => Promise<boolean>;
  releaseMonitorLease: (monitorId: string, ownerRunId: string) => Promise<void>;
  executeCheck: (config: CheckExecutionConfig) => Promise<CheckExecutionResult>;
  applyCheckAtomic: (params: {
    monitorId: string;
    runId: string;
    scheduledFor: string;
    check: CheckExecutionResult;
    expectedConfigVersion: number;
    fallbackAlertEmail: string | null;
    outboxPayload: Record<string, unknown>;
  }) => Promise<AtomicCheckRpcResponse>;
}

/**
 * Normalizes a scheduled timestamp to the nearest second boundary so duplicate
 * retries targeting the same check slot collide cleanly on `(monitor_id, scheduled_for)`.
 */
export function normalizeScheduledSlot(isoString: string): string {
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
  if (items.length === 0) return;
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

function createSupabaseMonitorPorts(): MonitorExecutionPorts {
  const admin = createSupabaseServiceClient();

  return {
    async acquireMonitorLease(monitorId, ownerRunId, ttlSeconds) {
      const { data, error } = await admin.rpc("acquire_monitor_check_lease", {
        p_monitor_id: monitorId,
        p_owner_run_id: ownerRunId,
        p_ttl_seconds: ttlSeconds,
      });
      if (error) {
        throw new Error(`Per-monitor lease acquisition failed: ${error.message}`);
      }
      return Boolean(data);
    },

    async releaseMonitorLease(monitorId, ownerRunId) {
      const { error } = await admin.rpc("release_monitor_check_lease", {
        p_monitor_id: monitorId,
        p_owner_run_id: ownerRunId,
      });
      if (error) {
        logStructured("warn", "monitor_lease_release_failed", {
          monitorId,
          ownerRunId,
          error: error.message,
        });
      }
    },

    executeCheck: executeMonitorCheck,

    async applyCheckAtomic(params) {
      const { data, error } = await admin.rpc("apply_monitor_check_atomic", {
        p_monitor_id: params.monitorId,
        p_run_id: params.runId,
        p_scheduled_for: params.scheduledFor,
        p_started_at: params.check.startedAt,
        p_completed_at: params.check.completedAt,
        p_outcome: params.check.outcome,
        p_http_status: params.check.httpStatus,
        p_response_time_ms: params.check.responseTimeMs,
        p_error_code: params.check.errorCode,
        p_error_summary: params.check.errorSummary,
        p_expected_config_version: params.expectedConfigVersion,
        p_fallback_alert_email: params.fallbackAlertEmail ?? "",
        p_outbox_payload: params.outboxPayload,
      });
      if (error) {
        throw new Error(`Atomic transition RPC failed: ${error.message}`);
      }
      return (data ?? {
        applied: false,
        duplicate: false,
        stale_out_of_order: false,
        config_changed: false,
      }) as AtomicCheckRpcResponse;
    },
  };
}

/**
 * Executes a single monitor check under a per-monitor database lease and
 * persists the check + row-locked state transition + incident + transactional
 * outbox atomically via `apply_monitor_check_atomic`.
 *
 * Exported with injectable ports so concurrency tests can exercise overlapping
 * manual and scheduled checks, out-of-order completions, and config-version races.
 */
export async function executeAndPersistMonitorCheck(params: {
  monitor: DueMonitorWithProject;
  runId: string;
  scheduledFor: string;
  fallbackAlertEmail: string | null;
  ports?: MonitorExecutionPorts;
}): Promise<SingleMonitorProcessResult> {
  const ports = params.ports ?? createSupabaseMonitorPorts();
  const { monitor } = params;

  const leaseTtlSeconds = Math.max(
    15,
    Math.ceil(monitor.timeout_ms / 1000) + 15
  );

  const leaseAcquired = await ports.acquireMonitorLease(
    monitor.id,
    params.runId,
    leaseTtlSeconds
  );

  if (!leaseAcquired) {
    return {
      check: null,
      skippedDueToLease: true,
      applied: false,
      duplicate: false,
      staleOutOfOrder: false,
      configChanged: false,
      incidentAction: "none",
      nextStatus: null,
    };
  }

  try {
    const check = await ports.executeCheck({
      targetUrl: monitor.target_url,
      httpMethod: monitor.http_method,
      expectedStatusCodes: monitor.expected_status_codes,
      expectedBodyText: monitor.expected_body_text,
      timeoutMs: monitor.timeout_ms,
      slowThresholdMs: monitor.slow_threshold_ms,
    });

    const projectName = monitor.projects?.name ?? "Project";
    const safeTargetLabel = formatSafeDisplayTarget(monitor.target_url);

    const rpcResult = await ports.applyCheckAtomic({
      monitorId: monitor.id,
      runId: params.runId,
      scheduledFor: params.scheduledFor,
      check,
      expectedConfigVersion: monitor.config_version ?? 1,
      fallbackAlertEmail: params.fallbackAlertEmail,
      outboxPayload: {
        project_name: projectName,
        monitor_name: monitor.name,
        monitor_type: monitor.type,
        safe_target_label: safeTargetLabel,
        reason_code: check.errorCode ?? "http_error",
        summary:
          check.errorSummary ?? "Monitor failed consecutive availability checks",
        latest_response_time_ms: check.responseTimeMs,
      },
    });

    return {
      check,
      skippedDueToLease: false,
      applied: Boolean(rpcResult.applied),
      duplicate: Boolean(rpcResult.duplicate),
      staleOutOfOrder: Boolean(rpcResult.stale_out_of_order),
      configChanged: Boolean(rpcResult.config_changed),
      incidentAction: rpcResult.incident_action ?? "none",
      nextStatus: rpcResult.next_status ?? null,
    };
  } finally {
    await ports.releaseMonitorLease(monitor.id, params.runId);
  }
}

/**
 * Scheduled one-minute monitoring runner invoked by `POST /api/internal/monitor/run`.
 */
export async function runScheduledMonitoringCycle(): Promise<ScheduledRunSummary> {
  const admin = createSupabaseServiceClient();
  const ports = createSupabaseMonitorPorts();
  const runId = crypto.randomUUID();
  const startMono = performance.now();
  const startedAtIso = new Date().toISOString();
  const fallbackAlertEmail = getAdminAlertEmail() ?? null;

  // 1. Acquire global scheduler execution lease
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
      monitorsSkippedLease: 0,
      checksSucceeded: 0,
      checksFailed: 0,
      notificationsSent: 0,
      durationMs,
    };
  }

  if (!leaseAcquired) {
    const durationMs = Math.round(performance.now() - startMono);
    const { error: skipInsertError } = await admin
      .from("monitoring_runs")
      .insert({
        id: runId,
        trigger_source: "cron",
        started_at: startedAtIso,
        finished_at: new Date().toISOString(),
        status: "skipped",
        error_summary: "Active monitoring lease held by another run",
      });

    if (skipInsertError) {
      logStructured("warn", "monitoring_run_skip_record_failed", {
        runId,
        error: skipInsertError.message,
      });
    }

    return {
      runId,
      status: "skipped",
      skippedReason: "lease_held",
      monitorsDue: 0,
      monitorsProcessed: 0,
      monitorsSkippedLease: 0,
      checksSucceeded: 0,
      checksFailed: 0,
      notificationsSent: 0,
      durationMs,
    };
  }

  let monitorsDue = 0;
  let monitorsProcessed = 0;
  let monitorsSkippedLease = 0;
  let checksSucceeded = 0;
  let checksFailed = 0;
  let notificationsSent = 0;
  let engineErrors = 0;
  let lastEngineError: string | null = null;
  let budgetExceeded = false;

  try {
    // 2. Insert monitoring_runs record
    const { error: runInsertError } = await admin.from("monitoring_runs").insert({
      id: runId,
      trigger_source: "cron",
      started_at: startedAtIso,
      status: "running",
    });

    if (runInsertError) {
      throw new Error(`Failed to record monitoring run start: ${runInsertError.message}`);
    }

    // 2.5 Reconcile scheduled service sleep windows & Render suspend/resume queue
    //     (enter sleep/suspend, advance sleeping monitors' next_check_at so batches
    //     aren't starved, process provider confirmations, wake due services into warmup)
    const sleepResult = await processServiceSleepLifecycle({
      admin,
      runId,
      nowMs: Date.now(),
      budgetDeadlineMs: Date.now() + Math.floor(MONITORING_DEFAULTS.RUN_BUDGET_MS * 0.4),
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

    const dueMonitors = (
      (rawMonitors ?? []) as unknown as DueMonitorWithProject[]
    ).filter((m) => !sleepResult.pausedCheckMonitorIds.has(m.id));
    monitorsDue = dueMonitors.length;

    // 4. Process due monitors with controlled concurrency, per-monitor leases,
    //    and explicit execution budget
    await runWithConcurrency(
      dueMonitors,
      MONITORING_DEFAULTS.CONCURRENCY_LIMIT,
      async (monitor) => {
        if (performance.now() - startMono >= MONITORING_DEFAULTS.RUN_BUDGET_MS) {
          budgetExceeded = true;
          return;
        }

        try {
          const result = await executeAndPersistMonitorCheck({
            monitor,
            runId,
            scheduledFor: normalizeScheduledSlot(monitor.next_check_at),
            fallbackAlertEmail,
            ports,
          });

          if (result.skippedDueToLease) {
            monitorsSkippedLease += 1;
            logStructured("info", "monitor_skipped_active_lease", {
              runId,
              monitorId: monitor.id,
            });
            return;
          }

          monitorsProcessed += 1;
          if (
            result.check &&
            (result.check.outcome === "success" ||
              result.check.outcome === "slow")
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

    // 5. Dispatch pending/retryable email notifications (never fails the monitoring run)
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

    const { error: runUpdateError } = await admin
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

    if (runUpdateError) {
      logStructured("error", "monitoring_run_finish_update_failed", {
        runId,
        error: runUpdateError.message,
      });
    }

    const durationMs = Math.round(performance.now() - startMono);
    logStructured("info", "monitor_run_finished", {
      runId,
      status: finalStatus,
      monitorsDue,
      monitorsProcessed,
      monitorsSkippedLease,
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
      monitorsSkippedLease,
      checksSucceeded,
      checksFailed,
      notificationsSent,
      durationMs,
    };
  } catch (err) {
    const safeErr = sanitizeErrorMessage(err);
    const { error: failUpdateError } = await admin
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

    if (failUpdateError) {
      logStructured("error", "monitoring_run_fail_update_failed", {
        runId,
        error: failUpdateError.message,
      });
    }

    logStructured("error", "monitor_run_failed", { runId, error: safeErr });

    return {
      runId,
      status: "failed",
      monitorsDue,
      monitorsProcessed,
      monitorsSkippedLease,
      checksSucceeded,
      checksFailed,
      notificationsSent,
      durationMs: Math.round(performance.now() - startMono),
    };
  } finally {
    // 6. Always release the global scheduler lease
    const { error: releaseError } = await admin.rpc("release_monitoring_lease", {
      p_lock_key: MONITORING_DEFAULTS.LEASE_LOCK_KEY,
      p_owner_run_id: runId,
    });
    if (releaseError) {
      logStructured("warn", "global_lease_release_failed", {
        runId,
        error: releaseError.message,
      });
    }
  }
}

/**
 * Executes a single authenticated manual check using the exact same validation,
 * SSRF-safe executor, per-monitor lease protection, and row-locked atomic
 * persistence pipeline as scheduled checks.
 */
export async function runManualMonitorCheck(monitorId: string): Promise<{
  check: CheckExecutionResult;
  incidentAction: "none" | "open" | "resolve";
}> {
  const admin = createSupabaseServiceClient();
  const ports = createSupabaseMonitorPorts();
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

  const { error: insertRunError } = await admin.from("monitoring_runs").insert({
    id: runId,
    trigger_source: "manual",
    started_at: nowIso,
    status: "running",
    monitors_due: 1,
  });

  if (insertRunError) {
    throw new Error(`Failed to record manual run: ${insertRunError.message}`);
  }

  let skippedDueToActiveLease = false;

  try {
    const result = await executeAndPersistMonitorCheck({
      monitor,
      runId,
      scheduledFor: nowIso,
      fallbackAlertEmail,
      ports,
    });

    if (result.skippedDueToLease || !result.check) {
      skippedDueToActiveLease = true;
      await admin
        .from("monitoring_runs")
        .update({
          finished_at: new Date().toISOString(),
          status: "skipped",
          monitors_processed: 0,
          error_summary: "A check is already in progress for this monitor",
        })
        .eq("id", runId);

      throw new Error(
        "A check is already in progress for this monitor. Please wait a few seconds and try again."
      );
    }

    const isSuccess =
      result.check.outcome === "success" || result.check.outcome === "slow";

    const { error: finishError } = await admin
      .from("monitoring_runs")
      .update({
        finished_at: new Date().toISOString(),
        status: "completed",
        monitors_processed: 1,
        checks_succeeded: isSuccess ? 1 : 0,
        checks_failed: isSuccess ? 0 : 1,
      })
      .eq("id", runId);

    if (finishError) {
      logStructured("warn", "manual_run_finish_update_failed", {
        runId,
        error: finishError.message,
      });
    }

    if (result.incidentAction !== "none") {
      try {
        await dispatchDueNotifications({ runId });
      } catch (dispatchErr) {
        logStructured("error", "manual_outbox_dispatch_error", {
          runId,
          error: sanitizeErrorMessage(dispatchErr),
        });
      }
    }

    return {
      check: result.check,
      incidentAction: result.incidentAction,
    };
  } catch (err) {
    if (!skippedDueToActiveLease) {
      const { error: failError } = await admin
        .from("monitoring_runs")
        .update({
          finished_at: new Date().toISOString(),
          status: "failed",
          error_summary: sanitizeErrorMessage(err),
        })
        .eq("id", runId);

      if (failError) {
        logStructured("warn", "manual_run_fail_update_failed", {
          runId,
          error: failError.message,
        });
      }
    }
    throw err;
  }
}
