import {
  MONITORING_DEFAULTS,
  type CheckOutcome,
  type MonitorStatus,
} from "@/lib/constants/monitoring";
import type { MonitorSleepOverlayState } from "@/types/domain";

export interface MonitorStateSnapshot {
  currentStatus: MonitorStatus;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  firstFailureAt: string | null;
  failureThreshold: number;
  recoveryThreshold: number;
  hasOpenIncident: boolean;
}

export interface TransitionResult {
  nextStatus: MonitorStatus;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  firstFailureAt: string | null;
  incidentAction: "none" | "open" | "resolve";
  incidentStartedAt: string | null;
}

/**
 * A check result older than `3 × interval_seconds` (or missing) is stale and
 * must never be presented as operational (MASTER_PLAN §5.5).
 */
export function isMonitorStale(
  lastCheckedAt: string | null | undefined,
  intervalSeconds: number,
  nowMs: number = Date.now()
): boolean {
  if (!lastCheckedAt) return true;
  const checkedMs = Date.parse(lastCheckedAt);
  if (Number.isNaN(checkedMs)) return true;
  const staleAfterMs =
    Math.max(intervalSeconds, MONITORING_DEFAULTS.MIN_INTERVAL_SECONDS) *
    MONITORING_DEFAULTS.STALE_MULTIPLIER *
    1000;
  return nowMs - checkedMs > staleAfterMs;
}

/**
 * Computes the effective status of a monitor accounting for active state and freshness.
 * Paused or stale monitors return `unknown` so stale data is never shown as healthy.
 */
export function getEffectiveMonitorStatus(
  monitor: {
    current_status: MonitorStatus;
    is_active: boolean;
    last_checked_at: string | null;
    interval_seconds: number;
  },
  nowMs: number = Date.now(),
  sleepState?: MonitorSleepOverlayState
): { effectiveStatus: MonitorStatus; isStale: boolean; staleAfterSeconds: number } {
  const staleAfterSeconds =
    Math.max(monitor.interval_seconds, MONITORING_DEFAULTS.MIN_INTERVAL_SECONDS) *
    MONITORING_DEFAULTS.STALE_MULTIPLIER;

  if (!monitor.is_active) {
    return {
      effectiveStatus: "unknown",
      isStale: false,
      staleAfterSeconds,
    };
  }

  if (
    sleepState === "sleeping" ||
    sleepState === "suspending" ||
    sleepState === "resuming"
  ) {
    return {
      effectiveStatus: "unknown",
      isStale: false,
      staleAfterSeconds,
    };
  }

  const stale = isMonitorStale(
    monitor.last_checked_at,
    monitor.interval_seconds,
    nowMs
  );

  if (stale) {
    return {
      effectiveStatus: "unknown",
      isStale: true,
      staleAfterSeconds,
    };
  }

  return {
    effectiveStatus: monitor.current_status,
    isStale: false,
    staleAfterSeconds,
  };
}

/**
 * Classifies a completed check attempt into the canonical outcome.
 */
export function classifyCheckOutcome(params: {
  ok: boolean;
  timedOut: boolean;
  responseTimeMs: number | null;
  slowThresholdMs: number;
}): CheckOutcome {
  if (params.timedOut) return "timeout";
  if (!params.ok) return "failure";
  if (
    params.responseTimeMs !== null &&
    params.responseTimeMs > params.slowThresholdMs
  ) {
    return "slow";
  }
  return "success";
}

/**
 * Pure, centralized monitoring state machine (MASTER_PLAN §5.3).
 *
 * Guarantees:
 * 1. New monitors start as `unknown`.
 * 2. Slow valid responses count as available (resetting failures) with `degraded` status.
 * 3. Failures below `failureThreshold` transition to `degraded`, not `down`.
 * 4. Reaching `failureThreshold` transitions to `down` and opens one incident whose
 *    `startedAt` equals the first failure in the confirmed streak.
 * 5. Repeated failures while already `down` do NOT open duplicate incidents.
 * 6. Recovery from `down` requires `recoveryThreshold` consecutive successes before
 *    closing the incident and transitioning to `operational` or `degraded`.
 */
export function evaluateMonitorTransition(
  snapshot: MonitorStateSnapshot,
  outcome: CheckOutcome,
  completedAtIso: string
): TransitionResult {
  const failureThreshold = Math.max(1, snapshot.failureThreshold);
  const recoveryThreshold = Math.max(1, snapshot.recoveryThreshold);
  const isSuccess = outcome === "success" || outcome === "slow";
  const healthyTargetStatus: MonitorStatus =
    outcome === "slow" ? "degraded" : "operational";

  if (!isSuccess) {
    const nextFailures = snapshot.consecutiveFailures + 1;
    const firstFailureAt =
      snapshot.consecutiveFailures === 0 || !snapshot.firstFailureAt
        ? completedAtIso
        : snapshot.firstFailureAt;

    // Already confirmed down or open incident -> stay down without creating a duplicate incident
    if (snapshot.currentStatus === "down" || snapshot.hasOpenIncident) {
      return {
        nextStatus: "down",
        consecutiveFailures: nextFailures,
        consecutiveSuccesses: 0,
        firstFailureAt,
        incidentAction: "none",
        incidentStartedAt: null,
      };
    }

    if (nextFailures >= failureThreshold) {
      return {
        nextStatus: "down",
        consecutiveFailures: nextFailures,
        consecutiveSuccesses: 0,
        firstFailureAt,
        incidentAction: "open",
        incidentStartedAt: firstFailureAt,
      };
    }

    return {
      nextStatus: "degraded",
      consecutiveFailures: nextFailures,
      consecutiveSuccesses: 0,
      firstFailureAt,
      incidentAction: "none",
      incidentStartedAt: null,
    };
  }

  // Successful check (`success` or `slow`)
  const nextSuccesses = snapshot.consecutiveSuccesses + 1;

  if (snapshot.currentStatus === "down" || snapshot.hasOpenIncident) {
    if (nextSuccesses >= recoveryThreshold) {
      return {
        nextStatus: healthyTargetStatus,
        consecutiveFailures: 0,
        consecutiveSuccesses: nextSuccesses,
        firstFailureAt: null,
        incidentAction: snapshot.hasOpenIncident ? "resolve" : "none",
        incidentStartedAt: null,
      };
    }

    // Still waiting for recovery streak confirmation
    return {
      nextStatus: "down",
      consecutiveFailures: 0,
      consecutiveSuccesses: nextSuccesses,
      firstFailureAt: null,
      incidentAction: "none",
      incidentStartedAt: null,
    };
  }

  return {
    nextStatus: healthyTargetStatus,
    consecutiveFailures: 0,
    consecutiveSuccesses: nextSuccesses,
    firstFailureAt: null,
    incidentAction: "none",
    incidentStartedAt: null,
  };
}

/**
 * Returns true if an incoming check completed strictly earlier than the
 * monitor's latest persisted `last_checked_at` timestamp. Such out-of-order
 * completions may be recorded for historical completeness, but must NEVER
 * overwrite current operational status or incident counters.
 */
export function isOutOfOrderCheck(
  lastCheckedAt: string | null | undefined,
  completedAt: string
): boolean {
  if (!lastCheckedAt) return false;
  const lastMs = Date.parse(lastCheckedAt);
  const completedMs = Date.parse(completedAt);
  if (Number.isNaN(lastMs) || Number.isNaN(completedMs)) return false;
  return completedMs < lastMs;
}

export interface MonitorTargetConfigSnapshot {
  target_url: string;
  http_method: string;
  expected_status_codes: number[] | null;
  expected_body_text: string | null;
}

function normalizeExpectedCodes(codes: number[] | null | undefined): string {
  if (!codes || codes.length === 0) return "";
  return Array.from(new Set(codes))
    .sort((a, b) => a - b)
    .join(",");
}

/**
 * Determines whether a monitor edit changed its target endpoint or check
 * assertion contract (`target_url`, `http_method`, `expected_status_codes`,
 * `expected_body_text`). When true, operational state and streak counters
 * must reset cleanly so the new endpoint never inherits stale failure state.
 */
export function hasMonitorTargetConfigChanged(
  previous: MonitorTargetConfigSnapshot,
  next: MonitorTargetConfigSnapshot
): boolean {
  if (previous.target_url.trim() !== next.target_url.trim()) return true;
  if (previous.http_method !== next.http_method) return true;
  if (
    normalizeExpectedCodes(previous.expected_status_codes) !==
    normalizeExpectedCodes(next.expected_status_codes)
  ) {
    return true;
  }
  const prevBody = previous.expected_body_text?.trim() ?? "";
  const nextBody = next.expected_body_text?.trim() ?? "";
  if (prevBody !== nextBody) return true;
  return false;
}
