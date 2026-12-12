import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getHealthLive } from "@/app/api/health/live/route";
import {
  buildOperationalHealthSummary,
  evaluateSchedulerHealth,
} from "@/server/health/status";
import { dispatchDueNotifications } from "@/server/notifications/dispatcher";
import type { EnvReadiness } from "@/server/env";
import type { NotificationOutboxRecord } from "@/types/database";

const mockFrom = vi.fn();
const mockRpc = vi.fn();

vi.mock("@/server/db/supabase-server", () => ({
  createSupabaseServiceClient: () => ({
    from: mockFrom,
    rpc: mockRpc,
  }),
}));

import {
  DatabaseOperationError,
  assertQueryOk,
  getDashboardSummary,
  isMissingSchemaError,
} from "@/server/repositories/pulsewatch-repository";

function makeReadiness(overrides: Partial<EnvReadiness> = {}): EnvReadiness {
  return {
    isProduction: true,
    schedulingEnabled: true,
    supabasePublicConfigured: true,
    supabaseServiceConfigured: true,
    supabaseKeySource: "SUPABASE_SECRET_KEY",
    ownerEmailConfigured: true,
    cronSecretConfigured: true,
    renderApiConfigured: false,
    resendConfigured: true,
    alertRecipientConfigured: true,
    appBaseUrlConfigured: true,
    appBaseUrlValidForEnv: true,
    missingCoreVars: [],
    missingProductionVars: [],
    missingOptionalVars: [],
    isReadyForDashboard: true,
    isReadyForProduction: true,
    isReadyForCron: true,
    isReadyForEmail: true,
    ...overrides,
  };
}

describe("Priority 3 — Operational Health & Scheduler Verification", () => {
  it("GET /api/health/live returns 200 alive without touching external dependencies", async () => {
    const response = await getHealthLive();
    expect(response.status).toBe(200);
    const json = (await response.json()) as { status: string; service: string };
    expect(json.service).toBe("pulsewatch");
    expect(json.status).toBe("alive");
  });

  it("never claims scheduler is healthy merely because env vars are configured", () => {
    const nowMs = Date.parse("2026-11-28T12:00:00.000Z");
    const readiness = makeReadiness();

    // Zero recorded cron runs -> never_run -> overall degraded (NOT healthy)
    const neverRun = evaluateSchedulerHealth({
      runs: [],
      readiness,
      nowMs,
    });
    expect(neverRun.status).toBe("never_run");

    const summaryNeverRun = buildOperationalHealthSummary({
      readiness,
      database: { status: "connected", latencyMs: 12, error: null },
      scheduler: neverRun,
      notifications: {
        emailProviderConfigured: true,
        pendingCount: 0,
        failedCount: 0,
        stuckSendingCount: 0,
        lastFailedAt: null,
        lastVerifiedTestEmailAt: null,
        lastVerifiedTestEmailStatus: null,
      },
    });
    expect(summaryNeverRun.status).toBe("degraded");

    // Stale cron run (> 5 min ago) -> stale
    const stale = evaluateSchedulerHealth({
      runs: [
        {
          trigger_source: "cron",
          started_at: "2026-11-28T11:50:00.000Z",
          finished_at: "2026-11-28T11:50:04.000Z",
          status: "completed",
        },
      ],
      readiness,
      nowMs,
    });
    expect(stale.status).toBe("stale");
    expect(stale.minutesSinceLastSuccess).toBeGreaterThan(5);

    // Recent completed cron run (1 min ago) -> healthy
    const healthyScheduler = evaluateSchedulerHealth({
      runs: [
        {
          trigger_source: "cron",
          started_at: "2026-11-28T11:59:00.000Z",
          finished_at: "2026-11-28T11:59:03.000Z",
          status: "completed",
        },
      ],
      readiness,
      nowMs,
    });
    expect(healthyScheduler.status).toBe("healthy");

    const summaryHealthy = buildOperationalHealthSummary({
      readiness,
      database: { status: "connected", latencyMs: 9, error: null },
      scheduler: healthyScheduler,
      notifications: {
        emailProviderConfigured: true,
        pendingCount: 0,
        failedCount: 0,
        stuckSendingCount: 0,
        lastFailedAt: null,
        lastVerifiedTestEmailAt: "2026-11-28T11:00:00.000Z",
        lastVerifiedTestEmailStatus: "sent",
      },
    });
    expect(summaryHealthy.status).toBe("healthy");

    // Stuck notifications degrade operational health
    const summaryStuck = buildOperationalHealthSummary({
      readiness,
      database: { status: "connected", latencyMs: 9, error: null },
      scheduler: healthyScheduler,
      notifications: {
        emailProviderConfigured: true,
        pendingCount: 0,
        failedCount: 0,
        stuckSendingCount: 2,
        lastFailedAt: null,
        lastVerifiedTestEmailAt: null,
        lastVerifiedTestEmailStatus: null,
      },
    });
    expect(summaryStuck.status).toBe("degraded");
  });
});

describe("Priority 6 — Database Error Propagation & Notification Update Error Handling", () => {
  beforeEach(() => {
    mockFrom.mockReset();
    mockRpc.mockReset();
  });

  it("throws DatabaseOperationError instead of silently returning empty dashboard arrays on DB failure", async () => {
    expect(() =>
      assertQueryOk({ message: "connection refused", code: "08006" }, "test_op")
    ).toThrow(DatabaseOperationError);

    // Simulate Supabase returning a database error on `projects` query
    const makeErrorChain = (err: { message: string } | null) => {
      const result = { data: null, count: null, error: err };
      const chain: Record<string, unknown> = {};
      const methods = ["select", "order", "is", "eq", "lt", "gte", "in", "limit"];
      for (const m of methods) {
        chain[m] = () => chain;
      }
      chain.then = (resolve: (v: unknown) => void) => resolve(result);
      return chain;
    };

    mockFrom.mockImplementation((table: string) => {
      if (table === "projects") {
        return makeErrorChain({ message: "database connection timed out" });
      }
      return makeErrorChain(null);
    });

    await expect(getDashboardSummary()).rejects.toThrow(DatabaseOperationError);
  });

  it("distinguishes missing Supabase tables (PGRST205 / 42P01) from real database outages", () => {
    const schemaCacheErr = new DatabaseOperationError(
      "dashboard:projects",
      "Could not find the table 'public.projects' in the schema cache",
      "PGRST205"
    );
    const pgMissingRelationErr = new DatabaseOperationError(
      "dashboard_layout:open_incident_count",
      'relation "public.incidents" does not exist',
      "42P01"
    );
    const timeoutErr = new DatabaseOperationError(
      "dashboard:projects",
      "database connection timed out",
      "08006"
    );

    expect(isMissingSchemaError(schemaCacheErr)).toBe(true);
    expect(isMissingSchemaError(pgMissingRelationErr)).toBe(true);
    expect(
      isMissingSchemaError({
        message: "Could not find the table 'public.projects' in the schema cache",
      })
    ).toBe(true);
    expect(isMissingSchemaError(timeoutErr)).toBe(false);
    expect(isMissingSchemaError(new Error("NEXT_REDIRECT"))).toBe(false);
    expect(isMissingSchemaError(null)).toBe(false);
  });

  it("records updateErrors without crashing when notification_outbox .update() fails", async () => {
    const sampleItem: NotificationOutboxRecord = {
      id: "outbox-db-err",
      incident_id: "inc-99",
      event_type: "incident_opened",
      channel: "email",
      recipient: "owner@example.com",
      idempotency_key: "incident_opened:inc-99",
      delivery_status: "sending",
      attempt_count: 1,
      next_attempt_at: new Date().toISOString(),
      sent_at: null,
      provider_message_id: null,
      last_error: null,
      payload: {
        project_name: "ForgeLAB",
        monitor_name: "API",
        monitor_type: "backend",
        safe_target_label: "https://api.example.com/health",
        reason_code: "timeout",
        summary: "Timed out",
      },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const summary = await dispatchDueNotifications({
      appBaseUrl: "https://pulsewatch.example.com",
      sender: async () => ({
        ok: true,
        messageId: "re_msg_777",
        error: null,
        retryable: false,
      }),
      storage: {
        async claimDue() {
          return { data: [sampleItem], error: null };
        },
        async updateItem() {
          return { error: { message: "deadlock detected while updating outbox" } };
        },
      },
    });

    // Must NOT throw (monitoring never interrupted), and MUST report updateErrors accurately
    expect(summary.claimed).toBe(1);
    expect(summary.sent).toBe(0);
    expect(summary.updateErrors).toBe(1);
  });
});

