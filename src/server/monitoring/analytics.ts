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
  planned_sleep_seconds?: number | string | null;
  availability_percent: number | string | null;
  coverage_percent: number | string | null;
  average_response_time_ms: number | null;
  latest_response_time_ms: number | null;
  min_response_time_ms: number | null;
  max_response_time_ms: number | null;
}

export interface PlannedSleepInterval {
  startAt: string | number;
  endAt: string | number;
}

/**
 * Merges overlapping planned-sleep intervals clipped to `[rangeStartMs, rangeEndMs]`
 * and returns total excluded seconds so stacked or repeated records never double-count.
 */
export function sumMergedPlannedSleepSeconds(
  intervals: PlannedSleepInterval[] | undefined,
  rangeStartMs: number,
  rangeEndMs: number
): number {
  if (!intervals || intervals.length === 0 || rangeEndMs <= rangeStartMs) {
    return 0;
  }

  const clipped: Array<[number, number]> = [];
  for (const item of intervals) {
    const rawStart =
      typeof item.startAt === "number" ? item.startAt : Date.parse(item.startAt);
    const rawEnd =
      typeof item.endAt === "number" ? item.endAt : Date.parse(item.endAt);
    if (Number.isNaN(rawStart) || Number.isNaN(rawEnd)) continue;
    const s = Math.max(rangeStartMs, rawStart);
    const e = Math.min(rangeEndMs, rawEnd);
    if (e > s) {
      clipped.push([s, e]);
    }
  }

  if (clipped.length === 0) return 0;
  clipped.sort((a, b) => a[0] - b[0]);

  let totalMs = 0;
  let curStart = clipped[0][0];
  let curEnd = clipped[0][1];

  for (let i = 1; i < clipped.length; i += 1) {
    const [s, e] = clipped[i];
    if (s <= curEnd) {
      curEnd = Math.max(curEnd, e);
    } else {
      totalMs += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  totalMs += curEnd - curStart;

  return Math.max(0, totalMs / 1000);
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
  const plannedSleepSeconds = Math.max(0, Number(row.planned_sleep_seconds ?? 0));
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
    plannedSleepMinutes: Math.round(plannedSleepSeconds / 60),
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
  plannedSleepIntervals?: PlannedSleepInterval[];
  nowMs?: number;
}): WindowMetrics {
  return calculateWindowMetrics({
    window: params.window,
    checks: [],
    intervalSeconds: params.intervalSeconds,
    monitorCreatedAt: params.monitorCreatedAt,
    plannedSleepIntervals: params.plannedSleepIntervals,
    nowMs: params.nowMs,
  });
}

/**
 * Calculates availability %, monitoring coverage %, data completeness, and
 * response-time statistics strictly from persisted monitor_checks records
 * (MASTER_PLAN §10) without any artificial row truncation.
 *
 * Planned scheduled-sleep periods are excluded from `expectedChecks` and
 * `coveragePercent` denominators and reported separately in `plannedSleepMinutes`.
 */
export function calculateWindowMetrics(params: {
  window: AnalyticsWindowKey;
  checks: Pick<
    MonitorCheckRecord,
    "outcome" | "response_time_ms" | "completed_at"
  >[];
  intervalSeconds: number;
  monitorCreatedAt: string;
  plannedSleepIntervals?: PlannedSleepInterval[];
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
  const plannedSleepSeconds = sumMergedPlannedSleepSeconds(
    params.plannedSleepIntervals,
    effectiveStartMs,
    nowMs
  );
  const activeElapsedSeconds = Math.max(
    0,
    effectiveElapsedSeconds - plannedSleepSeconds
  );
  const safeInterval = Math.max(60, params.intervalSeconds);
  const expectedChecks = Math.max(
    1,
    Math.floor(activeElapsedSeconds / safeInterval)
  );

  const coveragePercent =
    activeElapsedSeconds < safeInterval && totalChecks === 0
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
    plannedSleepMinutes: Math.round(plannedSleepSeconds / 60),
    averageResponseTimeMs,
    latestResponseTimeMs,
    minResponseTimeMs,
    maxResponseTimeMs,
  };
}
