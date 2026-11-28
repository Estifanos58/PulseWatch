import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { POST as runSchedulerRoute } from "@/app/api/internal/monitor/run/route";
import {
  expectedStatusCodesSchema,
  monitorInputSchema,
  projectInputSchema,
} from "@/lib/validation/schemas";
import { isAuthorizedOwnerEmail } from "@/server/auth/owner";
import { buildSanitizedPublicStatusPayload } from "@/server/repositories/pulsewatch-repository";
import type { MonitorRecord, ProjectRecord } from "@/types/database";

describe("Integration Contracts: Auth, Validation, Public API, Scheduler Security", () => {
  it("enforces strict single-owner email authorization", () => {
    expect(isAuthorizedOwnerEmail("Owner@Example.com", "owner@example.com")).toBe(true);
    expect(isAuthorizedOwnerEmail("intruder@example.com", "owner@example.com")).toBe(false);
    expect(isAuthorizedOwnerEmail(null, "owner@example.com")).toBe(false);
    expect(isAuthorizedOwnerEmail("owner@example.com", undefined)).toBe(false);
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

  it("enforces Public Status API v1 visibility and strict data minimization", () => {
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
    expect(payload.projects[0].components[0].averageLatencyMs).toBe(145);

    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("secret-project");
    expect(serialized).not.toContain("archived-public");
    expect(serialized).not.toContain("Private Admin Worker");
    expect(serialized).not.toContain("secret-origin");
    expect(serialized).not.toContain("token=abc");
    expect(serialized).not.toContain("target_url");
  });

  it("rejects unauthorized calls to POST /api/internal/monitor/run", async () => {
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevService = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const prevSecret = process.env.MONITOR_CRON_SECRET;

    try {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key-value";
      process.env.MONITOR_CRON_SECRET = "super-high-entropy-secret-123456";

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
    } finally {
      process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      process.env.SUPABASE_SERVICE_ROLE_KEY = prevService;
      process.env.MONITOR_CRON_SECRET = prevSecret;
    }
  });
});
