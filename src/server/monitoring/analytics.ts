import {
  ANALYTICS_WINDOWS,
  type AnalyticsWindowKey,
} from "@/lib/constants/monitoring";
import type { MonitorCheckRecord } from "@/types/database";
import type { DataCompleteness, WindowMetrics } from "@/types/domain";

export const COVERAGE_THRESHOLDS = {
  COMPLETE_MIN_PERCENT: 80,
  PARTIAL_MIN_PERCENT: 25,
} as const;

export interface AnalyticsRpcRow {
  monitor_id: string;
  window_key: AnalyticsWindowKey;
  total_checks: number | string;
  successful_checks: number | string;
  slow_checks: number | string;
  failed_checks: number | string;
  expected_checks: number | string;
  availability_percent: number | string | null;
  coverage_percent: number | string | null;
  average_response_time_ms: number | null;
  latest_response_time_ms: number | null;
  min_response_time_ms: number | null;
  max_response_time_ms: number | null;
}

/**
 * Classifies how trustworthy a reporting window's availability percentage is
 * based on actual check coverage so incomplete data is never presented as
 * trustworthy 100% uptime.
 */
export function classifyDataCompleteness(
  totalChecks: number,
  coveragePercent: number | null
): DataCompleteness {
  if (totalChecks <= 0 || coveragePercent === null) {
    return "insufficient";
  }
  if (coveragePercent >= COVERAGE_THRESHOLDS.COMPLETE_MIN_PERCENT) {
    return "complete";
  }
  if (coveragePercent >= COVERAGE_THRESHOLDS.PARTIAL_MIN_PERCENT) {
    return "partial";
  }
  return "insufficient";
}

/**
 * Combines multiple completeness ratings into the weakest (most conservative)
 * completeness state for a project or multi-window summary.
 */
export function worstDataCompleteness(
  values: DataCompleteness[]
): DataCompleteness {
  if (values.length === 0) return "insufficient";
  if (values.includes("insufficient")) return "insufficient";
  if (values.includes("partial")) return "partial";
  return "complete";
}

function toNumberOrNull(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Maps a PostgreSQL `get_monitor_window_analytics` RPC row into canonical `WindowMetrics`.
 */
export function mapAnalyticsRpcRowToWindowMetrics(
  row: AnalyticsRpcRow
): WindowMetrics {
  const totalChecks = Number(row.total_checks ?? 0);
  const successfulChecks = Number(row.successful_checks ?? 0);
  const slowChecks = Number(row.slow_checks ?? 0);
  const failedChecks = Number(row.failed_checks ?? 0);
  const expectedChecks = Math.max(1, Number(row.expected_checks ?? 1));
  const availabilityPercent = toNumberOrNull(row.availability_percent);
  const coveragePercent = toNumberOrNull(row.coverage_percent);
  const dataCompleteness = classifyDataCompleteness(totalChecks, coveragePercent);

  return {
    window: row.window_key,
    availabilityPercent,
    coveragePercent,
    dataCompleteness,
    isTrustworthy: dataCompleteness !== "insufficient",
    totalChecks,
    successfulChecks,
    slowChecks,
    failedChecks,
    expectedChecks,
    averageResponseTimeMs: toNumberOrNull(row.average_response_time_ms),
    latestResponseTimeMs: toNumberOrNull(row.latest_response_time_ms),
    minResponseTimeMs: toNumberOrNull(row.min_response_time_ms),
    maxResponseTimeMs: toNumberOrNull(row.max_response_time_ms),
  };
}

/**
 * Builds an empty `WindowMetrics` object for a monitor that has zero checks in a window.
 */
export function buildEmptyWindowMetrics(params: {
  window: AnalyticsWindowKey;
  intervalSeconds: number;
  monitorCreatedAt: string;
  nowMs?: number;
}): WindowMetrics {
  return calculateWindowMetrics({
    window: params.window,
    checks: [],
    intervalSeconds: params.intervalSeconds,
    monitorCreatedAt: params.monitorCreatedAt,
    nowMs: params.nowMs,
  });
}

/**
 * Calculates availability %, monitoring coverage %, data completeness, and
 * response-time statistics strictly from persisted monitor_checks records
 * (MASTER_PLAN §10) without any artificial row truncation.
 *
 * Uses linear scans instead of spread arguments (`Math.min(...arr)`) so
 * datasets with 40,000+ records never risk call-stack overflows.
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

  let totalChecks = 0;
  let successfulChecks = 0;
  let slowChecks = 0;
  let failedChecks = 0;

  let latencySum = 0;
  let latencyCount = 0;
  let minResponseTimeMs: number | null = null;
  let maxResponseTimeMs: number | null = null;
  let latestCheckTs = -Infinity;
  let latestResponseTimeMs: number | null = null;

  for (const check of params.checks) {
    const ts = Date.parse(check.completed_at);
    if (Number.isNaN(ts) || ts < windowStartMs || ts > nowMs) {
      continue;
    }

    totalChecks += 1;
    if (check.outcome === "success") {
      successfulChecks += 1;
    } else if (check.outcome === "slow") {
      slowChecks += 1;
    } else {
      failedChecks += 1;
    }

    if (ts >= latestCheckTs) {
      latestCheckTs = ts;
      latestResponseTimeMs =
        check.response_time_ms !== null && check.response_time_ms !== undefined
          ? check.response_time_ms
          : null;
    }

    if (
      check.response_time_ms !== null &&
      check.response_time_ms !== undefined &&
      !Number.isNaN(check.response_time_ms)
    ) {
      const rt = check.response_time_ms;
      latencySum += rt;
      latencyCount += 1;
      if (minResponseTimeMs === null || rt < minResponseTimeMs) {
        minResponseTimeMs = rt;
      }
      if (maxResponseTimeMs === null || rt > maxResponseTimeMs) {
        maxResponseTimeMs = rt;
      }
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

  const dataCompleteness = classifyDataCompleteness(totalChecks, coveragePercent);

  const averageResponseTimeMs =
    latencyCount > 0 ? Math.round(latencySum / latencyCount) : null;

  return {
    window: params.window,
    availabilityPercent,
    coveragePercent,
    dataCompleteness,
    isTrustworthy: dataCompleteness !== "insufficient",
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
