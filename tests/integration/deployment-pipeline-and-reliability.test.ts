import { existsSync, readFileSync } from "fs";
import path from "path";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { GET as getHealthDetailed } from "@/app/api/health/route";
import { GET as getHealthReady } from "@/app/api/health/ready/route";
import { dispatchDueNotifications } from "@/server/notifications/dispatcher";
import type { NotificationOutboxRecord } from "@/types/database";

describe("Phase 1 — Cron SQL Syntax, Public Assets Hygiene & Secured Health Endpoints", () => {
  it("supabase/cron_setup.sql uses distinct dollar-quote delimiters and duplicate-safe unschedule loops", () => {
    const sqlPath = path.resolve(process.cwd(), "supabase/cron_setup.sql");
    const sql = readFileSync(sqlPath, "utf8");

    // Must NOT use ambiguous nested $$ delimiters
    expect(sql).not.toContain("do $$");
    expect(sql).toContain("do $do$");
    expect(sql).toContain("$cmd$");
    expect(sql).toContain("/api/internal/monitor/run");
    // Unschedule loop handles any duplicate job rows safely
    expect(sql).toMatch(/for\s+v_job_id\s+in[\s\S]*cron\.unschedule\(v_job_id\)/i);
  });

  it("removes duplicated internal documentation from public/assets/aistudio", () => {
    const publicDocsDir = path.resolve(process.cwd(), "public/assets/aistudio");
    expect(existsSync(publicDocsDir)).toBe(false);
    // Authoritative docs remain in /docs and root AGENTS.md
    expect(existsSync(path.resolve(process.cwd(), "docs/MASTER_PLAN.md"))).toBe(true);
    expect(existsSync(path.resolve(process.cwd(), "AGENTS.md"))).toBe(true);
  });

  it("GET /api/health requires owner session or MONITOR_CRON_SECRET bearer token", async () => {
    const prevCron = process.env.MONITOR_CRON_SECRET;
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.SUPABASE_SECRET_KEY;
    try {
      process.env.MONITOR_CRON_SECRET = "health-test-cron-secret-9876543210";
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      delete process.env.SUPABASE_SECRET_KEY;

      // Unauthenticated request -> 401 (no diagnostics leaked)
      const unauthReq = new NextRequest("http://localhost:3000/api/health", {
        method: "GET",
      });
      const unauthRes = await getHealthDetailed(unauthReq);
      expect(unauthRes.status).toBe(401);
      const unauthBody = (await unauthRes.json()) as Record<string, unknown>;
      expect(unauthBody.database).toBeUndefined();
      expect(unauthBody.configuration).toBeUndefined();

      // Valid bearer token -> authorized diagnostics returned
      const authReq = new NextRequest("http://localhost:3000/api/health", {
        method: "GET",
        headers: {
          Authorization: "Bearer health-test-cron-secret-9876543210",
        },
      });
      const authRes = await getHealthDetailed(authReq);
      expect([200, 503]).toContain(authRes.status);
      const authBody = (await authRes.json()) as Record<string, unknown>;
      expect(authBody.service).toBe("pulsewatch");
      expect(authBody.database).toBeDefined();
      expect(authBody.scheduler).toBeDefined();
    } finally {
      process.env.MONITOR_CRON_SECRET = prevCron;
      process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      process.env.SUPABASE_SECRET_KEY = prevKey;
    }
  });

  it("GET /api/health/ready returns a strictly sanitized readiness probe without leaking env var names or DB errors", async () => {
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.SUPABASE_SECRET_KEY;
    try {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      delete process.env.SUPABASE_SECRET_KEY;

      const res = await getHealthReady();
      expect(res.status).toBe(503);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.status).toBe("not_ready");
      expect(body.ready).toBe(false);

      const serialized = JSON.stringify(body);
      expect(serialized).not.toContain("SUPABASE_SECRET_KEY");
      expect(serialized).not.toContain("MONITOR_CRON_SECRET");
      expect(serialized).not.toContain("missingCoreVars");
      expect(serialized).not.toContain("database");
    } finally {
      process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      process.env.SUPABASE_SECRET_KEY = prevKey;
    }
  });
});

describe("Phase 2 — Deployment Outbox Notification Dispatch", () => {
  it("dispatches deployment_failed outbox notifications via Resend sender", async () => {
    const sentEmails: Array<{ subject: string; idempotencyKey?: string }> = [];
    const deployOutboxItem: NotificationOutboxRecord = {
      id: "outbox-dep-1",
      incident_id: null,
      deployment_id: "dep-uuid-100",
      event_type: "deployment_failed",
      channel: "email",
      recipient: "owner@example.com",
      idempotency_key: "deployment_failed:dep-uuid-100",
      delivery_status: "sending",
      attempt_count: 1,
      next_attempt_at: new Date().toISOString(),
      sent_at: null,
      provider_message_id: null,
      last_error: null,
      payload: {
        project_id: "proj-uuid-1",
        project_name: "ForgeLAB",
        integration_label: "Core API",
        provider: "render",
        environment: "production",
        status: "error",
        external_deployment_id: "dep-900",
        branch: "main",
        commit_sha: "abc1234567",
        commit_message: "Migrate worker queue",
      },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const summary = await dispatchDueNotifications({
      appBaseUrl: "https://pulsewatch.example.com",
      sender: async (req) => {
        sentEmails.push({
          subject: req.subject,
          idempotencyKey: req.idempotencyKey,
        });
        return {
          ok: true,
          messageId: "re_deploy_msg_1",
          error: null,
          retryable: false,
        };
      },
      storage: {
        async claimDue() {
          return { data: [deployOutboxItem], error: null };
        },
        async updateItem() {
          return { error: null };
        },
      },
    });

    expect(summary.sent).toBe(1);
    expect(sentEmails[0].subject).toContain("[PulseWatch DEPLOY FAILED]");
    expect(sentEmails[0].idempotencyKey).toBe("deployment_failed:dep-uuid-100");
  });
});
