import {
  ANALYTICS_WINDOWS,
  type AnalyticsWindowKey,
} from "@/lib/constants/monitoring";
import type { MonitorCheckRecord } from "@/types/database";
import type { WindowMetrics } from "@/types/domain";

/**
 * Calculates availability %, monitoring coverage %, and response-time statistics
 * strictly from persisted monitor_checks records (MASTER_PLAN §10).
 *
 * - Availability = (success + slow) / completedChecks * 100
 * - Coverage = min(100, completedChecks / expectedChecks * 100)
 *   where expectedChecks considers the monitor's creation time so brand-new monitors
 *   are not unfairly penalized for time before they existed.
 */
export function calculateWindowMetrics(params: {
  window: AnalyticsWindowKey;
  checks: Pick<
    MonitorCheckRecord,
    "outcome" | "response_time_ms" | "completed_at"
  >[];
  intervalSeconds: number;
  monitorCreatedAt: string;
  nowMs?: number;
}): WindowMetrics {
  const nowMs = params.nowMs ?? Date.now();
  const windowHours = ANALYTICS_WINDOWS[params.window].hours;
  const windowDurationMs = windowHours * 60 * 60 * 1000;
  const windowStartMs = nowMs - windowDurationMs;

  const filtered = params.checks
    .filter((c) => {
      const ts = Date.parse(c.completed_at);
      return !Number.isNaN(ts) && ts >= windowStartMs && ts <= nowMs;
    })
    .sort((a, b) => Date.parse(b.completed_at) - Date.parse(a.completed_at));

  const totalChecks = filtered.length;
  let successfulChecks = 0;
  let slowChecks = 0;
  let failedChecks = 0;

  const latencies: number[] = [];

  for (const check of filtered) {
    if (check.outcome === "success") {
      successfulChecks += 1;
    } else if (check.outcome === "slow") {
      slowChecks += 1;
    } else {
      failedChecks += 1;
    }

    if (
      check.response_time_ms !== null &&
      check.response_time_ms !== undefined &&
      !Number.isNaN(check.response_time_ms)
    ) {
      latencies.push(check.response_time_ms);
    }
  }

  const availableChecks = successfulChecks + slowChecks;
  const availabilityPercent =
    totalChecks > 0
      ? Number(((availableChecks / totalChecks) * 100).toFixed(2))
      : null;

  const createdMs = Date.parse(params.monitorCreatedAt);
  const effectiveStartMs = Number.isNaN(createdMs)
    ? windowStartMs
    : Math.max(windowStartMs, createdMs);
  const effectiveElapsedSeconds = Math.max(0, (nowMs - effectiveStartMs) / 1000);
  const safeInterval = Math.max(60, params.intervalSeconds);
  const expectedChecks = Math.max(
    1,
    Math.floor(effectiveElapsedSeconds / safeInterval)
  );

  const coveragePercent =
    effectiveElapsedSeconds < safeInterval && totalChecks === 0
      ? null
      : Number(
          Math.min(100, (totalChecks / expectedChecks) * 100).toFixed(2)
        );

  const averageResponseTimeMs =
    latencies.length > 0
      ? Math.round(latencies.reduce((sum, v) => sum + v, 0) / latencies.length)
      : null;

  const latestResponseTimeMs =
    filtered.length > 0 && filtered[0].response_time_ms !== null
      ? filtered[0].response_time_ms
      : null;

  const minResponseTimeMs =
    latencies.length > 0 ? Math.min(...latencies) : null;
  const maxResponseTimeMs =
    latencies.length > 0 ? Math.max(...latencies) : null;

  return {
    window: params.window,
    availabilityPercent,
    coveragePercent,
    totalChecks,
    successfulChecks,
    slowChecks,
    failedChecks,
    expectedChecks,
    averageResponseTimeMs,
    latestResponseTimeMs,
    minResponseTimeMs,
    maxResponseTimeMs,
  };
}
