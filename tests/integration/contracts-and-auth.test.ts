import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { POST as runSchedulerRoute } from "@/app/api/internal/monitor/run/route";
import {
  expectedStatusCodesSchema,
  monitorInputSchema,
  projectInputSchema,
} from "@/lib/validation/schemas";
import {
  isAuthorizedOwnerEmail,
  isVerifiedOwnerUser,
  requireOwnerAction,
} from "@/server/auth/owner";
import { getAppBaseUrl, getEnvReadiness } from "@/server/env";
import { buildSanitizedPublicStatusPayload } from "@/server/repositories/pulsewatch-repository";
import type { MonitorRecord, ProjectRecord } from "@/types/database";

describe("Integration Contracts: Auth, Validation, Env, Public API, Scheduler Security", () => {
  it("allows direct workspace access without sign-in when database config is present", async () => {
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.SUPABASE_SECRET_KEY;
    try {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
      process.env.SUPABASE_SECRET_KEY = "sb_secret_test_key_value";

      const operator = await requireOwnerAction();
      expect(operator.userId).toBe("workspace-operator");
    } finally {
      process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      process.env.SUPABASE_SECRET_KEY = prevKey;
    }

    expect(isAuthorizedOwnerEmail("Owner@Example.com", "owner@example.com")).toBe(true);
    expect(isAuthorizedOwnerEmail("intruder@example.com", "owner@example.com")).toBe(false);
    expect(isAuthorizedOwnerEmail(null, "owner@example.com")).toBe(false);
    expect(isAuthorizedOwnerEmail("owner@example.com", undefined)).toBe(false);

    // Verified owner helper still checks confirmed email timestamp
    expect(
      isVerifiedOwnerUser(
        { email: "owner@example.com", email_confirmed_at: "2026-11-01T00:00:00.000Z" },
        "owner@example.com"
      )
    ).toBe(true);
    expect(
      isVerifiedOwnerUser(
        { email: "owner@example.com", email_confirmed_at: null, confirmed_at: null },
        "owner@example.com"
      )
    ).toBe(false);
    expect(
      isVerifiedOwnerUser(
        { email: "other@example.com", email_confirmed_at: "2026-11-01T00:00:00.000Z" },
        "owner@example.com"
      )
    ).toBe(false);
  });

  it("supports SUPABASE_SECRET_KEY canonically with SUPABASE_SERVICE_ROLE_KEY fallback and enforces production env requirements", () => {
    const saved = { ...process.env };
    try {
      delete process.env.SUPABASE_SECRET_KEY;
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      delete process.env.MONITOR_CRON_SECRET;
      delete process.env.APP_BASE_URL;
      delete process.env.ENABLE_SCHEDULED_MONITORING;
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test_12345";
      process.env.OWNER_EMAIL = "owner@example.com";
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";

      // Legacy fallback still works when canonical key is absent
      process.env.SUPABASE_SERVICE_ROLE_KEY = "legacy_service_role_key_value";
      const legacyReadiness = getEnvReadiness();
      expect(legacyReadiness.supabaseServiceConfigured).toBe(true);
      expect(legacyReadiness.supabaseKeySource).toBe("SUPABASE_SERVICE_ROLE_KEY");
      expect(legacyReadiness.missingProductionVars).toContain("APP_BASE_URL");
      expect(legacyReadiness.missingProductionVars).toContain("MONITOR_CRON_SECRET");
      expect(legacyReadiness.isReadyForProduction).toBe(false);
      expect(() => getAppBaseUrl()).toThrow(/APP_BASE_URL/);

      // Canonical SUPABASE_SECRET_KEY takes precedence and satisfies production readiness with HTTPS APP_BASE_URL + cron secret
      process.env.SUPABASE_SECRET_KEY = "sb_secret_canonical_key_value";
      process.env.APP_BASE_URL = "https://pulsewatch.example.com/";
      process.env.MONITOR_CRON_SECRET = "0123456789abcdef0123456789abcdef";

      const prodReadiness = getEnvReadiness();
      expect(prodReadiness.supabaseKeySource).toBe("SUPABASE_SECRET_KEY");
      expect(prodReadiness.isReadyForProduction).toBe(true);
      expect(prodReadiness.missingProductionVars).toHaveLength(0);
      expect(getAppBaseUrl()).toBe("https://pulsewatch.example.com");

      // Localhost APP_BASE_URL is rejected in production
      process.env.APP_BASE_URL = "http://localhost:3000";
      expect(getEnvReadiness().appBaseUrlValidForEnv).toBe(false);
      expect(getEnvReadiness().isReadyForProduction).toBe(false);
    } finally {
      for (const key of Object.keys(process.env)) {
        if (!(key in saved)) delete process.env[key];
      }
      Object.assign(process.env, saved);
    }
  });

  it("validates project and monitor CRUD payloads strictly", () => {
    const validProject = projectInputSchema.safeParse({
      name: "ForgeLAB",
      slug: "forgelab",
      description: "Developer toolkit",
      is_public: false,
      sort_order: 1,
    });
    expect(validProject.success).toBe(true);

    const invalidSlug = projectInputSchema.safeParse({
      name: "Bad Slug",
      slug: "Bad Slug!",
    });
    expect(invalidSlug.success).toBe(false);

    // Timeout > 20,000ms rejected
    const excessTimeout = monitorInputSchema.safeParse({
      project_id: "11111111-1111-4111-8111-111111111111",
      name: "API",
      type: "backend",
      target_url: "https://api.example.com/health",
      timeout_ms: 25000,
    });
    expect(excessTimeout.success).toBe(false);

    // HEAD + expected_body_text rejected
    const headWithBody = monitorInputSchema.safeParse({
      project_id: "11111111-1111-4111-8111-111111111111",
      name: "API",
      type: "backend",
      target_url: "https://api.example.com/health",
      http_method: "HEAD",
      expected_body_text: "ok",
    });
    expect(headWithBody.success).toBe(false);

    expect(expectedStatusCodesSchema.parse("200, 204")).toEqual([200, 204]);
    expect(expectedStatusCodesSchema.parse("")).toBeNull();
  });

  it("enforces Public Status API v1 visibility, coverage, completeness, and strict data minimization", () => {
    const nowMs = Date.parse("2026-11-28T12:00:00.000Z");

    const projects: ProjectRecord[] = [
      {
        id: "p-public",
        name: "Public App",
        slug: "public-app",
        description: "Internal notes should not leak",
        is_public: true,
        sort_order: 0,
        created_at: "2026-11-01T00:00:00.000Z",
        updated_at: "2026-11-28T00:00:00.000Z",
        archived_at: null,
      },
      {
        id: "p-private",
        name: "Secret Project",
        slug: "secret-project",
        description: null,
        is_public: false,
        sort_order: 1,
        created_at: "2026-11-01T00:00:00.000Z",
        updated_at: "2026-11-28T00:00:00.000Z",
        archived_at: null,
      },
      {
        id: "p-archived",
        name: "Archived Public Project",
        slug: "archived-public",
        description: null,
        is_public: true,
        sort_order: 2,
        created_at: "2026-11-01T00:00:00.000Z",
        updated_at: "2026-11-28T00:00:00.000Z",
        archived_at: "2026-11-20T00:00:00.000Z",
      },
    ];

    const monitors: MonitorRecord[] = [
      {
        id: "m-public-ok",
        project_id: "p-public",
        name: "Frontend",
        type: "frontend",
        target_url: "https://secret-origin.internal-cdn.example.com/health?token=abc",
        http_method: "GET",
        expected_status_codes: [200],
        expected_body_text: null,
        interval_seconds: 60,
        timeout_ms: 10000,
        slow_threshold_ms: 2000,
        failure_threshold: 3,
        recovery_threshold: 2,
        is_active: true,
        is_public: true,
        config_version: 1,
        current_status: "operational",
        consecutive_failures: 0,
        consecutive_successes: 5,
        first_failure_at: null,
        last_checked_at: "2026-11-28T11:59:30.000Z",
        last_succeeded_at: "2026-11-28T11:59:30.000Z",
        last_response_time_ms: 145,
        last_http_status: 200,
        next_check_at: "2026-11-28T12:00:30.000Z",
        created_at: "2026-11-01T00:00:00.000Z",
        updated_at: "2026-11-28T11:59:30.000Z",
      },
      {
        id: "m-private-down",
        project_id: "p-public",
        name: "Private Admin Worker",
        type: "backend",
        target_url: "https://admin-only.example.com/health",
        http_method: "GET",
        expected_status_codes: null,
        expected_body_text: null,
        interval_seconds: 60,
        timeout_ms: 10000,
        slow_threshold_ms: 2000,
        failure_threshold: 3,
        recovery_threshold: 2,
        is_active: true,
        is_public: false, // NOT published
        config_version: 1,
        current_status: "down",
        consecutive_failures: 5,
        consecutive_successes: 0,
        first_failure_at: "2026-11-28T11:50:00.000Z",
        last_checked_at: "2026-11-28T11:59:30.000Z",
        last_succeeded_at: null,
        last_response_time_ms: null,
        last_http_status: 500,
        next_check_at: "2026-11-28T12:00:30.000Z",
        created_at: "2026-11-01T00:00:00.000Z",
        updated_at: "2026-11-28T11:59:30.000Z",
      },
    ];

    const payload = buildSanitizedPublicStatusPayload({
      projects,
      monitors,
      checks30d: [
        {
          monitor_id: "m-public-ok",
          outcome: "success",
          response_time_ms: 145,
          completed_at: "2026-11-28T11:59:30.000Z",
        },
      ],
      nowMs,
    });

    expect(payload.version).toBe("v1");
    expect(payload.projects).toHaveLength(1);
    expect(payload.projects[0].slug).toBe("public-app");
    expect(payload.projects[0].components).toHaveLength(1);
    expect(payload.projects[0].components[0].name).toBe("Frontend");
    expect(payload.projects[0].components[0].uptime24hPercent).toBe(100);
    expect(payload.projects[0].components[0].uptime30dPercent).toBe(100);
    // Low coverage MUST be surfaced explicitly so 1 check is never presented as complete 100% uptime
    expect(payload.projects[0].components[0].coverage24hPercent).toBeLessThan(1);
    expect(payload.projects[0].components[0].coverage30dPercent).toBeLessThan(1);
    expect(payload.projects[0].components[0].dataCompleteness).toBe("insufficient");
    expect(payload.projects[0].dataCompleteness).toBe("insufficient");
    expect(payload.projects[0].components[0].averageLatencyMs).toBe(145);

    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("secret-project");
    expect(serialized).not.toContain("archived-public");
    expect(serialized).not.toContain("Private Admin Worker");
    expect(serialized).not.toContain("secret-origin");
    expect(serialized).not.toContain("token=abc");
    expect(serialized).not.toContain("target_url");
  });

  it("rejects unauthorized calls and respects ENABLE_SCHEDULED_MONITORING on POST /api/internal/monitor/run", async () => {
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevSecretKey = process.env.SUPABASE_SECRET_KEY;
    const prevCronSecret = process.env.MONITOR_CRON_SECRET;
    const prevEnabled = process.env.ENABLE_SCHEDULED_MONITORING;

    try {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
      process.env.SUPABASE_SECRET_KEY = "sb_secret_test_key_value";
      process.env.MONITOR_CRON_SECRET = "super-high-entropy-secret-123456";
      delete process.env.ENABLE_SCHEDULED_MONITORING;

      // Missing Authorization header -> 401
      const reqNoAuth = new NextRequest("http://localhost:3000/api/internal/monitor/run", {
        method: "POST",
      });
      const resNoAuth = await runSchedulerRoute(reqNoAuth);
      expect(resNoAuth.status).toBe(401);

      // Wrong secret -> 401
      const reqWrong = new NextRequest("http://localhost:3000/api/internal/monitor/run", {
        method: "POST",
        headers: { Authorization: "Bearer wrong-secret-token" },
      });
      const resWrong = await runSchedulerRoute(reqWrong);
      expect(resWrong.status).toBe(401);

      // Disabled via ENABLE_SCHEDULED_MONITORING=false -> 503
      process.env.ENABLE_SCHEDULED_MONITORING = "false";
      const reqDisabled = new NextRequest("http://localhost:3000/api/internal/monitor/run", {
        method: "POST",
        headers: { Authorization: "Bearer super-high-entropy-secret-123456" },
      });
      const resDisabled = await runSchedulerRoute(reqDisabled);
      expect(resDisabled.status).toBe(503);
    } finally {
      process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      process.env.SUPABASE_SECRET_KEY = prevSecretKey;
      process.env.MONITOR_CRON_SECRET = prevCronSecret;
      process.env.ENABLE_SCHEDULED_MONITORING = prevEnabled;
    }
  });
});
