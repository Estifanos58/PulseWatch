import { describe, expect, it } from "vitest";
import { calculateWindowMetrics } from "@/server/monitoring/analytics";
import {
  buildNotificationIdempotencyKey,
  computeRetryBackoffMs,
  renderIncidentOpenedEmail,
  renderIncidentResolvedEmail,
  renderSleepProviderFailureEmail,
} from "@/server/notifications/outbox";
import {
  sanitizeErrorMessage,
  timingSafeCompare,
} from "@/server/security/sanitize";

describe("Analytics, Notifications & Sanitization", () => {
  it("calculates availability %, monitoring coverage %, and latency stats strictly from persisted checks", () => {
    const nowMs = Date.parse("2026-11-28T12:00:00.000Z");
    const createdAt = "2026-11-27T00:00:00.000Z"; // > 24h old

    const metrics = calculateWindowMetrics({
      window: "24h",
      intervalSeconds: 60,
      monitorCreatedAt: createdAt,
      nowMs,
      checks: [
        {
          outcome: "success",
          response_time_ms: 120,
          completed_at: "2026-11-28T11:59:00.000Z",
        },
        {
          outcome: "slow",
          response_time_ms: 2400,
          completed_at: "2026-11-28T11:58:00.000Z",
        },
        {
          outcome: "failure",
          response_time_ms: 480,
          completed_at: "2026-11-28T11:57:00.000Z",
        },
        {
          outcome: "timeout",
          response_time_ms: 10000,
          completed_at: "2026-11-28T11:56:00.000Z",
        },
      ],
    });

    // 2 available (success + slow) out of 4 completed = 50%
    expect(metrics.availabilityPercent).toBe(50);
    expect(metrics.totalChecks).toBe(4);
    expect(metrics.successfulChecks).toBe(1);
    expect(metrics.slowChecks).toBe(1);
    expect(metrics.failedChecks).toBe(2);
    // Coverage reflects 4 / 1440 expected checks (never inflates low volume to 100%)
    expect(metrics.coveragePercent).toBeLessThan(1);
    expect(metrics.latestResponseTimeMs).toBe(120);
    expect(metrics.averageResponseTimeMs).toBe(3250);
    expect(metrics.minResponseTimeMs).toBe(120);
    expect(metrics.maxResponseTimeMs).toBe(10000);
  });

  it("generates deterministic idempotency keys and exponential retry backoffs", () => {
    const k1 = buildNotificationIdempotencyKey("incident_opened", "inc-123");
    const k2 = buildNotificationIdempotencyKey("incident_opened", "inc-123");
    const k3 = buildNotificationIdempotencyKey("incident_resolved", "inc-123");

    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);

    expect(computeRetryBackoffMs(1)).toBe(60_000);
    expect(computeRetryBackoffMs(2)).toBe(240_000);
    expect(computeRetryBackoffMs(3)).toBe(900_000);
    expect(computeRetryBackoffMs(4)).toBe(1_800_000);
  });

  it("renders outage and recovery emails with sanitized fields and incident links", () => {
    const opened = renderIncidentOpenedEmail({
      incidentId: "inc-99",
      projectName: "ForgeLAB",
      monitorName: "Backend API",
      monitorType: "backend",
      safeTargetLabel: "https://api.forgelab.example/health",
      reasonCode: "timeout",
      summary: "Request timed out after 10000 ms",
      consecutiveFailures: 3,
      startedAt: "2026-11-28T10:00:00.000Z",
      detectedAt: "2026-11-28T10:02:00.000Z",
      appBaseUrl: "https://pulsewatch.example.com",
    });

    expect(opened.subject).toContain("DOWN");
    expect(opened.subject).toContain("ForgeLAB");
    expect(opened.text).toContain("https://pulsewatch.example.com/incidents/inc-99");

    const resolved = renderIncidentResolvedEmail({
      incidentId: "inc-99",
      projectName: "ForgeLAB",
      monitorName: "Backend API",
      monitorType: "backend",
      safeTargetLabel: "https://api.forgelab.example/health",
      reasonCode: "timeout",
      summary: "Recovered",
      startedAt: "2026-11-28T10:00:00.000Z",
      detectedAt: "2026-11-28T10:02:00.000Z",
      resolvedAt: "2026-11-28T10:15:00.000Z",
      latestResponseTimeMs: 180,
      currentStatus: "operational",
      appBaseUrl: "https://pulsewatch.example.com",
    });

    expect(resolved.subject).toContain("RECOVERED");
    expect(resolved.text).toContain("15m 0s");
    expect(resolved.text).toContain("180 ms");
  });

  it("redacts secrets, tokens, URLs, and compares secrets in constant time", () => {
    const sanitized = sanitizeErrorMessage(
      "Failed fetching https://api.example.com/v1?api_key=supersecret with Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456\n    at internalStack"
    );
    expect(sanitized).not.toContain("supersecret");
    expect(sanitized).not.toContain("eyJhbGci");
    expect(sanitized).not.toContain("internalStack");

    expect(timingSafeCompare("secret-token-value", "secret-token-value")).toBe(true);
    expect(timingSafeCompare("secret-token-value", "wrong-token-value!")).toBe(false);
    expect(timingSafeCompare("secret-token-value", "short")).toBe(false);
  });

  it("renders Render provider failure alerts cleanly with suspenders, HTTP code, and scheduling link", () => {
    const email = renderSleepProviderFailureEmail({
      providerActionId: "act-123",
      projectId: "proj-123",
      projectName: "Core Stack",
      scheduleName: "Nightly Backend Sleep",
      integrationLabel: "Core API Render",
      actionType: "resume",
      triggerSource: "cron_end",
      httpStatus: 503,
      lastProviderState: "suspended",
      suspenders: ["billing"],
      errorMessage: "Render service resume is blocked by non-user suspender(s): billing.",
      failedAt: "2026-12-12T07:00:00.000Z",
      appBaseUrl: "https://pulsewatch.example.com",
    });

    expect(email.subject).toContain("ACTION REQUIRED");
    expect(email.subject).toContain("Nightly Backend Sleep");
    expect(email.text).toContain("HTTP Status: 503");
    expect(email.text).toContain("billing");
    expect(email.text).toContain("https://pulsewatch.example.com/scheduling");
    expect(email.html).toContain("Nightly Backend Sleep");
  });
});
