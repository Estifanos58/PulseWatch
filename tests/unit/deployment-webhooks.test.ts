import { describe, expect, it } from "vitest";
import {
  correlateDeploymentsWithIncident,
  shouldApplyDeploymentTransition,
} from "@/server/deployments/normalize";
import { renderDeploymentNotificationEmail } from "@/server/notifications/outbox";
import {
  computeMaintenanceWindowState,
  isMonitorCoveredByMaintenance,
} from "@/server/repositories/pulsewatch-repository";
import type { MaintenanceWindowRecord } from "@/types/database";
import type { DeploymentWithContext } from "@/types/domain";

describe("Deployment Monotonicity, Incident Correlation & Maintenance Windows", () => {
  it("prevents out-of-order deployment transitions from regressing terminal states", () => {
    // Terminal ready -> delayed building event must NOT overwrite
    expect(
      shouldApplyDeploymentTransition({
        existingStatus: "ready",
        existingLastEventAt: "2026-11-29T12:05:00.000Z",
        incomingStatus: "building",
        incomingEventTimestamp: "2026-11-29T12:06:00.000Z",
      })
    ).toBe(false);

    // Building -> ready forward progression is allowed
    expect(
      shouldApplyDeploymentTransition({
        existingStatus: "building",
        existingLastEventAt: "2026-11-29T12:01:00.000Z",
        incomingStatus: "ready",
        incomingEventTimestamp: "2026-11-29T12:03:00.000Z",
      })
    ).toBe(true);

    // Older timestamp with same rank must NOT overwrite newer event
    expect(
      shouldApplyDeploymentTransition({
        existingStatus: "building",
        existingLastEventAt: "2026-11-29T12:04:00.000Z",
        incomingStatus: "building",
        incomingEventTimestamp: "2026-11-29T12:02:00.000Z",
      })
    ).toBe(false);
  });

  it("correlates deployments within 60 minutes prior to incident onset without claiming root cause", () => {
    const baseDeploy: DeploymentWithContext = {
      id: "dep-1",
      project_id: "proj-1",
      integration_id: "int-1",
      provider: "render",
      external_deployment_id: "dep-ext-1",
      provider_project_id: "srv-1",
      environment: "production",
      status: "ready",
      provider_status: "live",
      branch: "main",
      commit_sha: "abc12345",
      commit_message: "Refactor auth middleware",
      deployment_url: "https://api.example.com",
      inspector_url: null,
      started_at: "2026-11-29T11:50:00.000Z",
      completed_at: "2026-11-29T11:52:00.000Z",
      last_event_at: "2026-11-29T11:52:00.000Z",
      metadata: {},
      created_at: "2026-11-29T11:50:00.000Z",
      updated_at: "2026-11-29T11:52:00.000Z",
      project_name: "ForgeLAB",
      project_slug: "forgelab",
      integration_label: "Core API",
    };

    const oldDeploy: DeploymentWithContext = {
      ...baseDeploy,
      id: "dep-old",
      completed_at: "2026-11-29T09:00:00.000Z",
      started_at: "2026-11-29T08:58:00.000Z",
    };

    const matches = correlateDeploymentsWithIncident({
      incidentStartedAt: "2026-11-29T12:00:00.000Z",
      projectDeployments: [baseDeploy, oldDeploy],
    });

    expect(matches).toHaveLength(1);
    expect(matches[0].deployment.id).toBe("dep-1");
    expect(matches[0].minutesBeforeIncident).toBe(8);
    expect(matches[0].proximity).toBe("high_proximity");
    expect(matches[0].note).toContain("Verify logs to confirm correlation");
  });

  it("renders escaped deployment notification emails and evaluates maintenance windows accurately", () => {
    const email = renderDeploymentNotificationEmail("deployment_failed", {
      deploymentId: "dep-uuid-1",
      projectId: "proj-uuid-1",
      projectName: "Forge<LAB>",
      integrationLabel: "Core API",
      provider: "render",
      environment: "production",
      status: "error",
      externalDeploymentId: "dep-99",
      branch: "main",
      commitSha: "abcdef123456",
      commitMessage: "Fix <script>alert(1)</script>",
      deploymentUrl: "https://api.example.com",
      inspectorUrl: "https://dashboard.render.com/web/srv-1/deploys/dep-99",
      eventTimestamp: "2026-11-29T12:00:00.000Z",
      appBaseUrl: "https://pulsewatch.example.com",
    });

    expect(email.subject).toContain("[PulseWatch DEPLOY FAILED]");
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("&lt;script&gt;");
    expect(email.text).toContain("abcdef12");

    const nowMs = Date.parse("2026-11-29T12:30:00.000Z");
    const activeWindow: MaintenanceWindowRecord = {
      id: "mw-1",
      project_id: "proj-1",
      title: "DB Upgrade",
      notes: null,
      scope: "monitors",
      monitor_ids: ["mon-1"],
      starts_at: "2026-11-29T12:00:00.000Z",
      ends_at: "2026-11-29T13:00:00.000Z",
      timezone: "UTC",
      suppress_notifications: true,
      canceled_at: null,
      created_at: "2026-11-29T11:00:00.000Z",
      updated_at: "2026-11-29T11:00:00.000Z",
    };

    expect(computeMaintenanceWindowState(activeWindow, nowMs)).toBe("active");
    expect(
      isMonitorCoveredByMaintenance(
        { id: "mon-1", project_id: "proj-1" },
        [activeWindow],
        nowMs
      )
    ).toBe(true);
    expect(
      isMonitorCoveredByMaintenance(
        { id: "mon-2", project_id: "proj-1" },
        [activeWindow],
        nowMs
      )
    ).toBe(false);
  });
});
