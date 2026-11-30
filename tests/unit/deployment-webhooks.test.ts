import { createHmac } from "crypto";
import { describe, expect, it } from "vitest";
import {
  correlateDeploymentsWithIncident,
  normalizeRenderWebhookPayload,
  normalizeVercelWebhookPayload,
  shouldApplyDeploymentTransition,
} from "@/server/deployments/normalize";
import {
  verifyRenderWebhookSignature,
  verifyVercelWebhookSignature,
} from "@/server/deployments/signature";
import { renderDeploymentNotificationEmail } from "@/server/notifications/outbox";
import {
  computeMaintenanceWindowState,
  isMonitorCoveredByMaintenance,
} from "@/server/repositories/pulsewatch-repository";
import type { MaintenanceWindowRecord } from "@/types/database";
import type { DeploymentWithContext } from "@/types/domain";

describe("Deployment Webhook Signatures (Vercel & Render)", () => {
  it("verifies Vercel x-vercel-signature HMAC-SHA1 and rejects unsigned or tampered payloads", () => {
    const secret = "vercel_wh_secret_test_12345";
    const body = JSON.stringify({ id: "uev_1", type: "deployment.succeeded" });
    const validSig = createHmac("sha1", secret).update(body, "utf8").digest("hex");

    expect(
      verifyVercelWebhookSignature({
        rawBody: body,
        signatureHeader: validSig,
        secret,
      })
    ).toEqual({ valid: true });

    expect(
      verifyVercelWebhookSignature({
        rawBody: body,
        signatureHeader: null,
        secret,
      }).valid
    ).toBe(false);

    expect(
      verifyVercelWebhookSignature({
        rawBody: body + " ",
        signatureHeader: validSig,
        secret,
      }).valid
    ).toBe(false);

    expect(
      verifyVercelWebhookSignature({
        rawBody: body,
        signatureHeader: "not-a-hex-sha1",
        secret,
      }).valid
    ).toBe(false);
  });

  it("verifies Render Standard Webhooks (whsec_ base64 HMAC-SHA256) and enforces replay window", () => {
    const rawKey = Buffer.from("render-signing-key-32-bytes-long!", "utf8");
    const secret = `whsec_${rawKey.toString("base64")}`;
    const nowMs = Date.parse("2026-11-29T12:00:00.000Z");
    const ts = String(Math.floor(nowMs / 1000) - 30);
    const webhookId = "msg_render_001";
    const body = JSON.stringify({ id: "evt-1", type: "deploy_ended" });

    const sig = createHmac("sha256", rawKey)
      .update(`${webhookId}.${ts}.${body}`, "utf8")
      .digest("base64");

    // Valid signature (even when rotated alongside an older v1 signature)
    expect(
      verifyRenderWebhookSignature({
        rawBody: body,
        webhookId,
        webhookTimestamp: ts,
        signatureHeader: `v1,invalidoldsig== v1,${sig}`,
        secret,
        nowMs,
      })
    ).toMatchObject({ valid: true, webhookId });

    // Expired timestamp outside 5-minute replay tolerance -> rejected
    const staleTs = String(Math.floor(nowMs / 1000) - 600);
    const staleSig = createHmac("sha256", rawKey)
      .update(`${webhookId}.${staleTs}.${body}`, "utf8")
      .digest("base64");
    const replayCheck = verifyRenderWebhookSignature({
      rawBody: body,
      webhookId,
      webhookTimestamp: staleTs,
      signatureHeader: `v1,${staleSig}`,
      secret,
      nowMs,
    });
    expect(replayCheck.valid).toBe(false);
    expect(replayCheck.reason).toBe("timestamp_outside_replay_window");

    // Missing headers -> rejected
    expect(
      verifyRenderWebhookSignature({
        rawBody: body,
        webhookId: null,
        webhookTimestamp: ts,
        signatureHeader: `v1,${sig}`,
        secret,
        nowMs,
      }).valid
    ).toBe(false);
  });
});

describe("Deployment Normalization, Monotonicity & Incident Correlation", () => {
  it("normalizes Vercel deployment events without leaking raw payloads or unsafe URLs", () => {
    const normalized = normalizeVercelWebhookPayload({
      id: "uev_12345",
      type: "deployment.succeeded",
      createdAt: 1764417600000,
      region: "iad1",
      payload: {
        project: { id: "prj_web_01" },
        target: "production",
        deployment: {
          id: "dpl_abc987",
          name: "forgelab-web",
          url: "forgelab.vercel.app?token=secret",
          meta: {
            githubCommitRef: "main",
            githubCommitSha: "a1b2c3d4e5f67890",
            githubCommitMessage: "Ship deployment intelligence",
            githubCommitAuthorLogin: "estifanos",
          },
        },
        links: {
          deployment: "https://vercel.com/team/forgelab/dpl_abc987",
        },
      },
    });

    expect(normalized.kind).toBe("deployment");
    if (normalized.kind !== "deployment") return;

    expect(normalized.event.provider).toBe("vercel");
    expect(normalized.event.providerProjectId).toBe("prj_web_01");
    expect(normalized.event.externalDeploymentId).toBe("dpl_abc987");
    expect(normalized.event.status).toBe("ready");
    expect(normalized.event.environment).toBe("production");
    expect(normalized.event.branch).toBe("main");
    expect(normalized.event.commitSha).toBe("a1b2c3d4e5f67890");
    // Query tokens stripped from normalized URL
    expect(normalized.event.deploymentUrl).toBe("https://forgelab.vercel.app");
    expect(normalized.event.inspectorUrl).toBe(
      "https://vercel.com/team/forgelab/dpl_abc987"
    );
    expect(normalized.event.completedAt).toBeTruthy();
  });

  it("normalizes Render deploy_ended failure events accurately", () => {
    const normalized = normalizeRenderWebhookPayload(
      {
        id: "evt-render-99",
        type: "deploy_ended",
        timestamp: "2026-11-29T12:05:00Z",
        data: {
          id: "dep-api-42",
          serviceId: "srv-api-01",
          status: "build_failed",
          trigger: "new_commit",
          branch: "main",
          commit: {
            id: "deadbeef1234",
            message: "Update Prisma migration",
          },
        },
      },
      { webhookIdHeader: "msg_svix_99" }
    );

    expect(normalized.kind).toBe("deployment");
    if (normalized.kind !== "deployment") return;

    expect(normalized.event.provider).toBe("render");
    expect(normalized.event.webhookEventId).toBe("msg_svix_99");
    expect(normalized.event.providerProjectId).toBe("srv-api-01");
    expect(normalized.event.externalDeploymentId).toBe("dep-api-42");
    expect(normalized.event.status).toBe("error");
    expect(normalized.event.branch).toBe("main");
    expect(normalized.event.commitSha).toBe("deadbeef1234");
    expect(normalized.event.completedAt).toBe("2026-11-29T12:05:00.000Z");
  });

  it("prevents out-of-order webhook deliveries from regressing terminal deployment states", () => {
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
