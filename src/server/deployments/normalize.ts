import {
  MONITORING_DEFAULTS,
  type DeploymentEnvironment,
  type DeploymentStatus,
} from "@/lib/constants/monitoring";
import type {
  DeploymentCorrelation,
  DeploymentWithContext,
} from "@/types/domain";

export function normalizeEnvironmentLabel(
  raw: string | null | undefined
): DeploymentEnvironment | null {
  if (!raw) return null;
  const lower = raw.trim().toLowerCase();
  if (lower === "production" || lower === "prod") return "production";
  if (lower === "staging" || lower === "stage") return "staging";
  if (lower === "preview" || lower === "development" || lower === "dev") {
    return "preview";
  }
  return null;
}

export function getDeploymentStatusRank(status: DeploymentStatus): number {
  switch (status) {
    case "queued":
      return 1;
    case "building":
      return 2;
    case "ready":
    case "error":
    case "canceled":
      return 3;
  }
}

/**
 * Pure monotonicity check preventing delayed or out-of-order deployment updates
 * from regressing terminal or newer states.
 */
export function shouldApplyDeploymentTransition(params: {
  existingStatus: DeploymentStatus;
  existingLastEventAt: string;
  incomingStatus: DeploymentStatus;
  incomingEventTimestamp: string;
}): boolean {
  const existingRank = getDeploymentStatusRank(params.existingStatus);
  const incomingRank = getDeploymentStatusRank(params.incomingStatus);

  if (existingRank === 3 && incomingRank < 3) {
    return false;
  }

  const existingTs = Date.parse(params.existingLastEventAt);
  const incomingTs = Date.parse(params.incomingEventTimestamp);
  if (
    !Number.isNaN(existingTs) &&
    !Number.isNaN(incomingTs) &&
    incomingTs < existingTs &&
    incomingRank <= existingRank
  ) {
    return false;
  }

  return true;
}

/**
 * Pure incident-to-deployment correlation engine.
 * Surfaces deployments for the same project that occurred within a configurable
 * window (default 60 minutes) before an incident started, clearly labeling
 * timing proximity without falsely asserting proven root cause.
 */
export function correlateDeploymentsWithIncident(params: {
  incidentStartedAt: string;
  projectDeployments: DeploymentWithContext[];
  windowMinutes?: number;
}): DeploymentCorrelation[] {
  const windowMinutes =
    params.windowMinutes ??
    MONITORING_DEFAULTS.DEPLOYMENT_CORRELATION_WINDOW_MINUTES;
  const incidentStartMs = Date.parse(params.incidentStartedAt);
  if (Number.isNaN(incidentStartMs)) return [];

  const matches: DeploymentCorrelation[] = [];

  for (const deployment of params.projectDeployments) {
    const referenceIso =
      deployment.completed_at ??
      deployment.started_at ??
      deployment.last_event_at ??
      deployment.created_at;
    const deployMs = Date.parse(referenceIso);
    if (Number.isNaN(deployMs)) continue;

    // Allow up to 2 minutes clock skew after incident start for simultaneous deploy/outage
    const deltaMs = incidentStartMs - deployMs;
    if (deltaMs < -2 * 60_000) continue;

    const minutesBefore = Math.max(0, Math.round(deltaMs / 60_000));
    if (minutesBefore > windowMinutes) continue;

    const proximity =
      minutesBefore <= 15 ? "high_proximity" : "moderate_proximity";

    const verb =
      deployment.status === "error"
        ? "failed"
        : deployment.status === "canceled"
          ? "was canceled"
          : deployment.status === "ready"
            ? "completed"
            : "was in progress";

    const timingText =
      minutesBefore === 0
        ? "within 1 minute of outage onset"
        : `${minutesBefore}m before outage started`;

    matches.push({
      deployment,
      minutesBeforeIncident: minutesBefore,
      proximity,
      note: `${deployment.provider === "vercel" ? "Vercel" : "Render"} ${deployment.environment} deployment ${verb} ${timingText}. Verify logs to confirm correlation.`,
    });
  }

  return matches.sort(
    (a, b) => a.minutesBeforeIncident - b.minutesBeforeIncident
  );
}
