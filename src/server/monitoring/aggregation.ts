import type { MonitorStatus } from "@/lib/constants/monitoring";
import type { MonitorSleepOverlayState } from "@/types/domain";

/**
 * Conservative project-level status aggregation (MASTER_PLAN §5.4).
 *
 * Rules:
 * - `unknown` when there are no active monitors or no trustworthy results (all unknown).
 * - `down` if any active monitor is `down`.
 * - `degraded` if none is `down` and at least one is `degraded` or `unknown`.
 * - `operational` only when at least one active monitor exists and all are `operational`.
 */
export function aggregateStatuses(activeStatuses: MonitorStatus[]): MonitorStatus {
  if (activeStatuses.length === 0) {
    return "unknown";
  }

  if (activeStatuses.some((s) => s === "down")) {
    return "down";
  }

  if (activeStatuses.every((s) => s === "unknown")) {
    return "unknown";
  }

  if (activeStatuses.some((s) => s === "degraded" || s === "unknown")) {
    return "degraded";
  }

  return "operational";
}

export function aggregateProjectStatus(
  monitors: Array<{
    is_active: boolean;
    effective_status: MonitorStatus;
    sleep_state?: MonitorSleepOverlayState;
  }>
): MonitorStatus {
  const activeMonitors = monitors.filter((m) => m.is_active);
  if (activeMonitors.length === 0) {
    return "unknown";
  }

  const awakeMonitors = activeMonitors.filter(
    (m) =>
      m.sleep_state !== "sleeping" &&
      m.sleep_state !== "suspending" &&
      m.sleep_state !== "resuming"
  );
  if (awakeMonitors.length === 0) {
    // All active monitors are intentionally paused/transitioning for scheduled sleep
    return "unknown";
  }

  return aggregateStatuses(awakeMonitors.map((m) => m.effective_status));
}

export function aggregateOverallStatus(
  projectStatuses: MonitorStatus[]
): MonitorStatus {
  return aggregateStatuses(projectStatuses);
}
