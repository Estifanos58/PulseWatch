import "server-only";
import { performance } from "perf_hooks";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import { getEnvReadiness, type EnvReadiness } from "@/server/env";
import { isMonitorStale } from "@/server/monitoring/state-machine";
import { sanitizeErrorMessage } from "@/server/security/sanitize";
import type { MonitorRecord, MonitoringRunRecord } from "@/types/database";
import type { OperationalHealthSummary } from "@/types/domain";

const SCHEDULER_STALE_MINUTES = 5;
const STUCK_SENDING_THRESHOLD_MS = 2 * 60 * 1000;

export interface DatabaseConnectivityResult {
  status: "connected" | "error" | "unconfigured";
  latencyMs: number | null;
  error: string | null;
}

/**
 * Pure helper evaluating scheduler runtime health from persisted `monitoring_runs`.
 * Explicitly distinguishes configured credentials from actual executed cron runs —
 * never claims the scheduler is healthy simply because env vars exist.
 */
export function evaluateSchedulerHealth(params: {
  runs: Pick<
    MonitoringRunRecord,
    "trigger_source" | "started_at" | "finished_at" | "status"
  >[];
  readiness: Pick<
    EnvReadiness,
    "schedulingEnabled" | "supabaseServiceConfigured" | "cronSecretConfigured"
  >;
  nowMs?: number;
}): OperationalHealthSummary["scheduler"] {
  const nowMs = params.nowMs ?? Date.now();
  const cronRuns = params.runs
    .filter((r) => r.trigger_source === "cron")
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));

  const lastRun = cronRuns[0] ?? null;
  const lastCompleted = cronRuns.find((r) => r.finished_at !== null) ?? null;
  const lastSuccessful =
    cronRuns.find(
      (r) =>
        (r.status === "completed" || r.status === "partial") &&
        r.finished_at !== null
    ) ?? null;

  const recentErrorCount = cronRuns.filter(
    (r) => r.status === "failed" || r.status === "partial"
  ).length;

  const lastSuccessTs = lastSuccessful?.finished_at
    ? Date.parse(lastSuccessful.finished_at)
    : null;
  const minutesSinceLastSuccess =
    lastSuccessTs !== null && !Number.isNaN(lastSuccessTs)
      ? Math.max(0, Number(((nowMs - lastSuccessTs) / 60_000).toFixed(1)))
      : null;

  const missedIntervalsEstimate =
    minutesSinceLastSuccess !== null && minutesSinceLastSuccess > 1.5
      ? Math.max(0, Math.floor(minutesSinceLastSuccess - 1))
      : 0;

  if (!params.readiness.schedulingEnabled) {
    return {
      status: "disabled",
      lastRunAt: lastRun?.started_at ?? null,
      lastRunStatus: lastRun?.status ?? null,
      lastCompletedRunAt: lastCompleted?.finished_at ?? null,
      lastSuccessfulRunAt: lastSuccessful?.finished_at ?? null,
      minutesSinceLastSuccess,
      missedIntervalsEstimate: 0,
      recentErrorCount,
    };
  }

  if (
    !params.readiness.supabaseServiceConfigured ||
    !params.readiness.cronSecretConfigured
  ) {
    return {
      status: "unconfigured",
      lastRunAt: null,
      lastRunStatus: null,
      lastCompletedRunAt: null,
      lastSuccessfulRunAt: null,
      minutesSinceLastSuccess: null,
      missedIntervalsEstimate: 0,
      recentErrorCount: 0,
    };
  }

  if (!lastRun) {
    return {
      status: "never_run",
      lastRunAt: null,
      lastRunStatus: null,
      lastCompletedRunAt: null,
      lastSuccessfulRunAt: null,
      minutesSinceLastSuccess: null,
      missedIntervalsEstimate: 0,
      recentErrorCount: 0,
    };
  }

  let status: OperationalHealthSummary["scheduler"]["status"] = "healthy";
  if (!lastSuccessful || lastRun.status === "failed") {
    status = "failing";
  } else if (
    minutesSinceLastSuccess !== null &&
    minutesSinceLastSuccess > SCHEDULER_STALE_MINUTES
  ) {
    status = "stale";
  }

  return {
    status,
    lastRunAt: lastRun.started_at,
    lastRunStatus: lastRun.status,
    lastCompletedRunAt: lastCompleted?.finished_at ?? null,
    lastSuccessfulRunAt: lastSuccessful?.finished_at ?? null,
    minutesSinceLastSuccess,
    missedIntervalsEstimate,
    recentErrorCount,
  };
}

/**
 * Performs a real lightweight PostgreSQL query to verify live database
 * connectivity and measure round-trip latency.
 */
export async function checkDatabaseConnectivity(): Promise<DatabaseConnectivityResult> {
  const readiness = getEnvReadiness();
  if (!readiness.supabaseServiceConfigured) {
    return {
      status: "unconfigured",
      latencyMs: null,
      error: "Supabase server credentials are not configured.",
    };
  }

  const startMono = performance.now();
  try {
    const admin = createSupabaseServiceClient();
    const { error } = await admin
      .from("projects")
      .select("id", { head: true, count: "exact" });

    const latencyMs = Math.max(1, Math.round(performance.now() - startMono));
    if (error) {
      return {
        status: "error",
        latencyMs,
        error: sanitizeErrorMessage(error.message),
      };
    }

    return {
      status: "connected",
      latencyMs,
      error: null,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - startMono));
    return {
      status: "error",
      latencyMs,
      error: sanitizeErrorMessage(err),
    };
  }
}

/**
 * Pure aggregator building the `OperationalHealthSummary` from
 * environment readiness + live database, scheduler, monitor freshness,
 * and notification outbox probes.
 */
export function buildOperationalHealthSummary(params: {
  readiness: EnvReadiness;
  database: DatabaseConnectivityResult;
  scheduler: OperationalHealthSummary["scheduler"];
  notifications: OperationalHealthSummary["notifications"];
  staleMonitorCount?: number;
  nowIso?: string;
}): OperationalHealthSummary {
  const { readiness, database, scheduler, notifications } = params;
  const staleMonitorCount = params.staleMonitorCount ?? 0;

  let overallStatus: OperationalHealthSummary["status"] = "healthy";
  if (!readiness.isReadyForDashboard) {
    overallStatus = "unconfigured";
  } else if (
    database.status !== "connected" ||
    (readiness.isProduction && !readiness.isReadyForProduction) ||
    scheduler.status === "failing" ||
    scheduler.status === "stale" ||
    scheduler.status === "never_run" ||
    scheduler.status === "unconfigured" ||
    notifications.failedCount > 0 ||
    notifications.stuckSendingCount > 0
  ) {
    overallStatus = "degraded";
  }

  return {
    service: "pulsewatch",
    status: overallStatus,
    timestamp: params.nowIso ?? new Date().toISOString(),
    configuration: {
      dashboardConfigured: readiness.isReadyForDashboard,
      productionReady: readiness.isReadyForProduction,
      schedulerSecretConfigured: readiness.cronSecretConfigured,
      schedulingEnabled: readiness.schedulingEnabled,
      emailProviderConfigured: readiness.resendConfigured,
      appBaseUrlConfigured: readiness.appBaseUrlValidForEnv,
      supabaseKeySource: readiness.supabaseKeySource,
      missingCoreVars: readiness.missingCoreVars,
      missingProductionVars: readiness.missingProductionVars,
    },
    database,
    scheduler,
    monitors: {
      staleCount: staleMonitorCount,
    },
    notifications,
  };
}

/**
 * Collects live operational health across configuration, PostgreSQL connectivity,
 * scheduled monitoring execution history, stale monitors, and notification delivery
 * pipeline.
 */
export async function getOperationalHealthSummary(): Promise<OperationalHealthSummary> {
  const readiness = getEnvReadiness();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const database = await checkDatabaseConnectivity();

  const defaultNotifications: OperationalHealthSummary["notifications"] = {
    emailProviderConfigured: readiness.resendConfigured,
    pendingCount: 0,
    failedCount: 0,
    stuckSendingCount: 0,
    lastFailedAt: null,
    lastVerifiedTestEmailAt: null,
    lastVerifiedTestEmailStatus: null,
  };

  if (database.status !== "connected") {
    const scheduler = evaluateSchedulerHealth({
      runs: [],
      readiness,
      nowMs,
    });
    return buildOperationalHealthSummary({
      readiness,
      database,
      scheduler,
      notifications: defaultNotifications,
      nowIso,
    });
  }

  try {
    const admin = createSupabaseServiceClient();
    const stuckBeforeIso = new Date(
      nowMs - STUCK_SENDING_THRESHOLD_MS
    ).toISOString();

    const [
      runsRes,
      pendingRes,
      failedRes,
      stuckRes,
      lastFailedRes,
      settingsRes,
      activeMonitorsRes,
      sleepLinksRes,
    ] = await Promise.all([
      admin
        .from("monitoring_runs")
        .select("trigger_source, started_at, finished_at, status")
        .eq("trigger_source", "cron")
        .order("started_at", { ascending: false })
        .limit(20),
      admin
        .from("notification_outbox")
        .select("*", { count: "exact", head: true })
        .eq("delivery_status", "pending"),
      admin
        .from("notification_outbox")
        .select("*", { count: "exact", head: true })
        .eq("delivery_status", "failed"),
      admin
        .from("notification_outbox")
        .select("*", { count: "exact", head: true })
        .eq("delivery_status", "sending")
        .lt("updated_at", stuckBeforeIso),
      admin
        .from("notification_outbox")
        .select("updated_at")
        .eq("delivery_status", "failed")
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      admin
        .from("notification_settings")
        .select("last_test_email_at, last_test_email_status")
        .eq("id", "owner")
        .maybeSingle(),
      admin
        .from("monitors")
        .select("id, last_checked_at, interval_seconds, is_active, projects!inner(archived_at)")
        .eq("is_active", true)
        .is("projects.archived_at", null),
      admin
        .from("service_sleep_schedule_monitors")
        .select("monitor_id, service_sleep_schedules!inner(lifecycle_state)")
        .in("service_sleep_schedules.lifecycle_state", [
          "sleeping",
          "suspending",
          "resuming",
        ]),
    ]);

    const sleepingIds = new Set<string>(
      (!sleepLinksRes.error && Array.isArray(sleepLinksRes.data)
        ? (sleepLinksRes.data as Array<{ monitor_id: string }>).map((r) => r.monitor_id)
        : [])
    );

    const queryError =
      runsRes.error ??
      pendingRes.error ??
      failedRes.error ??
      stuckRes.error ??
      lastFailedRes.error ??
      settingsRes.error ??
      activeMonitorsRes.error;

    if (queryError) {
      return buildOperationalHealthSummary({
        readiness,
        database: {
          status: "error",
          latencyMs: database.latencyMs,
          error: sanitizeErrorMessage(queryError.message),
        },
        scheduler: evaluateSchedulerHealth({ runs: [], readiness, nowMs }),
        notifications: defaultNotifications,
        nowIso,
      });
    }

    const scheduler = evaluateSchedulerHealth({
      runs: (runsRes.data ?? []) as Pick<
        MonitoringRunRecord,
        "trigger_source" | "started_at" | "finished_at" | "status"
      >[],
      readiness,
      nowMs,
    });

    const activeMonitors = (activeMonitorsRes.data ?? []) as Array<
      Pick<MonitorRecord, "id" | "last_checked_at" | "interval_seconds">
    >;
    const staleMonitorCount = activeMonitors.filter(
      (m) =>
        !sleepingIds.has(m.id) &&
        isMonitorStale(m.last_checked_at, m.interval_seconds, nowMs)
    ).length;

    const notifications: OperationalHealthSummary["notifications"] = {
      emailProviderConfigured: readiness.resendConfigured,
      pendingCount: pendingRes.count ?? 0,
      failedCount: failedRes.count ?? 0,
      stuckSendingCount: stuckRes.count ?? 0,
      lastFailedAt:
        (lastFailedRes.data as { updated_at?: string } | null)?.updated_at ??
        null,
      lastVerifiedTestEmailAt:
        (settingsRes.data as { last_test_email_at?: string | null } | null)
          ?.last_test_email_at ?? null,
      lastVerifiedTestEmailStatus:
        (settingsRes.data as { last_test_email_status?: string | null } | null)
          ?.last_test_email_status ?? null,
    };

    return buildOperationalHealthSummary({
      readiness,
      database,
      scheduler,
      notifications,
      staleMonitorCount,
      nowIso,
    });
  } catch (err) {
    return buildOperationalHealthSummary({
      readiness,
      database: {
        status: "error",
        latencyMs: database.latencyMs,
        error: sanitizeErrorMessage(err),
      },
      scheduler: evaluateSchedulerHealth({ runs: [], readiness, nowMs }),
      notifications: defaultNotifications,
      nowIso,
    });
  }
}
