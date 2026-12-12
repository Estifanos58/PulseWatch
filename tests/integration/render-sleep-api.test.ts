import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ServiceSleepProviderActionRecord,
  ServiceSleepScheduleRecord,
} from "@/types/database";

const mockRpc = vi.fn();
const mockFrom = vi.fn();
const mockRequireOwnerAction = vi.fn();
const mockRevalidatePath = vi.fn();

vi.mock("@/server/db/supabase-server", () => ({
  createSupabaseServiceClient: () => ({
    rpc: mockRpc,
    from: mockFrom,
  }),
}));

vi.mock("@/server/auth/owner", () => ({
  requireOwnerAction: (...args: unknown[]) => mockRequireOwnerAction(...args),
}));

vi.mock("next/cache", () => ({
  revalidatePath: (...args: unknown[]) => mockRevalidatePath(...args),
}));

vi.mock("@/server/notifications/dispatcher", () => ({
  dispatchDueNotifications: async () => ({
    claimed: 0,
    sent: 0,
    requeued: 0,
    permanentlyFailed: 0,
  }),
}));

import {
  createSleepScheduleAction,
  deleteSleepScheduleAction,
  emergencyResumeSleepScheduleAction,
} from "@/features/scheduling/actions";
import { processServiceSleepLifecycle } from "@/server/scheduling/lifecycle";
import { processSingleProviderAction } from "@/server/scheduling/provider-actions";
import type { RenderApiClient } from "@/server/scheduling/render-api";

const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const INT_ID = "11111111-1111-4111-8111-111111111111";
const MON_API = "33333333-3333-4333-8333-333333333333";
const MON_VERCEL = "44444444-4444-4444-8444-444444444444";

function makeRenderSchedule(
  overrides: Partial<ServiceSleepScheduleRecord> = {}
): ServiceSleepScheduleRecord {
  const now = Date.now();
  return {
    id: "sched-render-1",
    deployment_integration_id: INT_ID,
    project_id: PROJECT_ID,
    sleep_mode: "render_api",
    name: "Render Core API",
    mode: "custom",
    recurrence: "daily",
    timezone: "UTC",
    duration_minutes: 240,
    preferred_start_minute: 60,
    assigned_start_minute: null,
    days_of_week: [],
    day_of_month: null,
    one_time_start_at: null,
    warmup_grace_seconds: 180,
    is_enabled: true,
    is_paused: false,
    lifecycle_state: "suspending",
    current_occurrence_id: "occ-1",
    next_sleep_at: null,
    next_resume_at: new Date(now + 2 * 3600_000).toISOString(),
    warmup_until: null,
    last_sleep_started_at: null,
    last_resumed_at: null,
    emergency_resumed_at: null,
    conflict_warning: null,
    last_provider_state: null,
    last_provider_sync_at: null,
    last_provider_error: null,
    created_at: new Date(now - 86400_000).toISOString(),
    updated_at: new Date(now - 86400_000).toISOString(),
    ...overrides,
  };
}

function makeAction(
  overrides: Partial<ServiceSleepProviderActionRecord> = {}
): ServiceSleepProviderActionRecord {
  const nowIso = new Date().toISOString();
  return {
    id: "act-1",
    schedule_id: "sched-render-1",
    occurrence_id: "occ-1",
    deployment_integration_id: INT_ID,
    project_id: PROJECT_ID,
    provider: "render",
    provider_service_id: "srv-core123",
    action_type: "suspend",
    trigger_source: "cron_start",
    idempotency_key: "render:suspend:occ-1:key",
    status: "pending",
    attempt_count: 0,
    max_attempts: 8,
    next_attempt_at: nowIso,
    lease_owner: "run-1",
    lease_expires_at: new Date(Date.now() + 90_000).toISOString(),
    last_http_status: null,
    last_provider_state: null,
    last_suspenders: [],
    last_error: null,
    accepted_at: null,
    confirmed_at: null,
    created_at: nowIso,
    updated_at: nowIso,
    ...overrides,
  };
}

describe("Integration: Render API Suspend/Resume Queue & Safety Recovery", () => {
  beforeEach(() => {
    mockRpc.mockReset();
    mockFrom.mockReset();
    mockRequireOwnerAction.mockReset();
    mockRevalidatePath.mockReset();
    mockRequireOwnerAction.mockResolvedValue({ email: "owner@example.com" });
    delete process.env.RENDER_API_KEY;
  });

  it("treats 202 Accepted on suspend as awaiting_confirmation until GET confirms suspended, without re-POSTing", async () => {
    const actionUpdates: Array<Record<string, unknown>> = [];
    const scheduleUpdates: Array<Record<string, unknown>> = [];
    const occUpdates: Array<Record<string, unknown>> = [];
    const events: Array<Record<string, unknown>> = [];

    mockFrom.mockImplementation((table: string) => {
      if (table === "service_sleep_provider_actions") {
        return {
          update: (p: Record<string, unknown>) => {
            actionUpdates.push(p);
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      if (table === "service_sleep_schedules") {
        return {
          update: (p: Record<string, unknown>) => {
            scheduleUpdates.push(p);
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      if (table === "service_sleep_occurrences") {
        return {
          update: (p: Record<string, unknown>) => {
            occUpdates.push(p);
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      if (table === "service_sleep_lifecycle_events") {
        return {
          insert: async (p: Record<string, unknown>) => {
            events.push(p);
            return { error: null };
          },
        };
      }
      return {};
    });

    const suspendCalls: string[] = [];
    let currentSuspendedState: "not_suspended" | "suspended" = "not_suspended";
    const mockClient: RenderApiClient = {
      async suspendService(id) {
        suspendCalls.push(id);
        return {
          ok: true,
          httpStatus: 202,
          accepted: true,
          retryable: false,
          rateLimited: false,
          retryAfterMs: null,
          service: null,
          errorCode: null,
          errorMessage: null,
        };
      },
      async resumeService() {
        throw new Error("Unexpected resume");
      },
      async getService(id) {
        return {
          ok: true,
          httpStatus: 200,
          accepted: false,
          retryable: false,
          rateLimited: false,
          retryAfterMs: null,
          service: {
            id,
            name: "core-api",
            type: "web_service",
            suspended: currentSuspendedState,
            suspenders: currentSuspendedState === "suspended" ? ["user"] : [],
            plan: "free",
          },
          errorCode: null,
          errorMessage: null,
        };
      },
    };

    const schedule = makeRenderSchedule({ lifecycle_state: "suspending" });
    const initialAction = makeAction();

    // Tick 1: POST returns 202, GET still says not_suspended -> stays awaiting_confirmation, NOT sleeping!
    const tick1 = await processSingleProviderAction({
      admin: { from: mockFrom, rpc: mockRpc } as never,
      action: initialAction,
      schedule,
      runId: "run-1",
      apiKey: "rnd_live_key",
      renderClient: mockClient,
    });

    expect(tick1.outcome).toBe("awaiting_confirmation");
    expect(suspendCalls).toHaveLength(1);
    expect(scheduleUpdates.some((u) => u.lifecycle_state === "sleeping")).toBe(
      false
    );
    expect(actionUpdates).toContainEqual(
      expect.objectContaining({ status: "awaiting_confirmation" })
    );

    // Tick 2: Render finishes suspension (GET -> suspended). accepted_at is already set so NO second POST!
    currentSuspendedState = "suspended";
    const tick2 = await processSingleProviderAction({
      admin: { from: mockFrom, rpc: mockRpc } as never,
      action: makeAction({
        status: "awaiting_confirmation",
        attempt_count: 1,
        accepted_at: new Date().toISOString(),
      }),
      schedule,
      runId: "run-2",
      apiKey: "rnd_live_key",
      renderClient: mockClient,
    });

    expect(tick2.outcome).toBe("confirmed");
    expect(suspendCalls).toHaveLength(1); // Still only 1 POST!
    expect(occUpdates).toContainEqual(
      expect.objectContaining({ status: "sleeping" })
    );
    expect(scheduleUpdates).toContainEqual(
      expect.objectContaining({
        lifecycle_state: "sleeping",
        last_provider_state: "suspended",
      })
    );
    expect(events).toContainEqual(
      expect.objectContaining({ event_type: "provider_suspend_confirmed" })
    );
  });

  it("blocks resume completion until GET confirms not_suspended, fails cleanly on non-user blockers, and recovers permanent suspend errors", async () => {
    const monitorWakeUpdates: unknown[] = [];
    const scheduleUpdates: Array<Record<string, unknown>> = [];
    const actionUpdates: Array<Record<string, unknown>> = [];
    const events: Array<Record<string, unknown>> = [];

    mockFrom.mockImplementation((table: string) => {
      if (table === "service_sleep_provider_actions") {
        return {
          update: (p: Record<string, unknown>) => {
            actionUpdates.push(p);
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      if (table === "service_sleep_schedules") {
        return {
          update: (p: Record<string, unknown>) => {
            scheduleUpdates.push(p);
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      if (table === "service_sleep_schedule_monitors") {
        return {
          select: () => ({
            eq: async () => ({
              data: [{ monitor_id: MON_API }],
              error: null,
            }),
          }),
        };
      }
      if (table === "monitors") {
        return {
          update: (p: unknown) => {
            monitorWakeUpdates.push(p);
            return {
              in: () => ({ gt: async () => ({ error: null }) }),
            };
          },
        };
      }
      if (table === "service_sleep_occurrences") {
        return { update: () => ({ eq: async () => ({ error: null }) }) };
      }
      if (table === "service_sleep_lifecycle_events") {
        return {
          insert: async (p: Record<string, unknown>) => {
            events.push(p);
            return { error: null };
          },
        };
      }
      return {};
    });

    // Case 1: Billing suspender prevents resume
    const blockedResumeClient: RenderApiClient = {
      async suspendService() {
        throw new Error("unused");
      },
      async resumeService() {
        return {
          ok: true,
          httpStatus: 202,
          accepted: true,
          retryable: false,
          rateLimited: false,
          retryAfterMs: null,
          service: null,
          errorCode: null,
          errorMessage: null,
        };
      },
      async getService(id) {
        return {
          ok: true,
          httpStatus: 200,
          accepted: false,
          retryable: false,
          rateLimited: false,
          retryAfterMs: null,
          service: {
            id,
            name: "core-api",
            type: "web_service",
            suspended: "suspended",
            suspenders: ["billing"],
            plan: "free",
          },
          errorCode: null,
          errorMessage: null,
        };
      },
    };

    const blockedRes = await processSingleProviderAction({
      admin: { from: mockFrom, rpc: mockRpc } as never,
      action: makeAction({ action_type: "resume", trigger_source: "cron_end" }),
      schedule: makeRenderSchedule({ lifecycle_state: "resuming" }),
      runId: "run-blk",
      apiKey: "rnd_live_key",
      renderClient: blockedResumeClient,
    });

    expect(blockedRes.outcome).toBe("failed");
    expect(monitorWakeUpdates).toHaveLength(0);
    expect(actionUpdates).toContainEqual(
      expect.objectContaining({
        status: "failed",
        last_suspenders: ["billing"],
      })
    );
    expect(events).toContainEqual(
      expect.objectContaining({ event_type: "provider_resume_failed" })
    );

    // Case 2: Permanent suspend failure (static_site) reverts suspending -> active & wakes monitors
    const staticSiteClient: RenderApiClient = {
      async suspendService() {
        return {
          ok: true,
          httpStatus: 202,
          accepted: true,
          retryable: false,
          rateLimited: false,
          retryAfterMs: null,
          service: null,
          errorCode: null,
          errorMessage: null,
        };
      },
      async resumeService() {
        throw new Error("unused");
      },
      async getService(id) {
        return {
          ok: true,
          httpStatus: 200,
          accepted: false,
          retryable: false,
          rateLimited: false,
          retryAfterMs: null,
          service: {
            id,
            name: "static-web",
            type: "static_site",
            suspended: "not_suspended",
            suspenders: [],
            plan: "free",
          },
          errorCode: null,
          errorMessage: null,
        };
      },
    };

    const staticFail = await processSingleProviderAction({
      admin: { from: mockFrom, rpc: mockRpc } as never,
      action: makeAction({ action_type: "suspend" }),
      schedule: makeRenderSchedule({ lifecycle_state: "suspending" }),
      runId: "run-static",
      apiKey: "rnd_live_key",
      renderClient: staticSiteClient,
    });

    expect(staticFail.outcome).toBe("failed");
    expect(scheduleUpdates).toContainEqual(
      expect.objectContaining({ lifecycle_state: "active" })
    );
    expect(monitorWakeUpdates.length).toBeGreaterThan(0);
  });

  it("enforces server-only RENDER_API_KEY and non-Render monitor restrictions in createSleepScheduleAction and triggers Render resume on delete", async () => {
    // 1. Rejects when RENDER_API_KEY is absent
    mockFrom.mockImplementation((table: string) => {
      if (table === "projects") {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: { id: PROJECT_ID, name: "API Stack", archived_at: null },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "monitors") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                {
                  id: MON_API,
                  project_id: PROJECT_ID,
                  name: "Render API",
                  type: "backend",
                  target_url: "https://api.onrender.com/health",
                },
              ],
              error: null,
            }),
          }),
        };
      }
      return {};
    });

    const noKeyRes = await createSleepScheduleAction({
      project_id: PROJECT_ID,
      sleep_mode: "render_api",
      deployment_integration_id: INT_ID,
      name: "Render Key Missing",
      mode: "automatic",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 120,
      warmup_grace_seconds: 180,
      monitor_ids: [MON_API],
    });
    expect(noKeyRes.ok).toBe(false);
    expect(noKeyRes.error).toMatch(/RENDER_API_KEY/i);

    // 2. Rejects Vercel frontend monitor when RENDER_API_KEY is set
    process.env.RENDER_API_KEY = "rnd_server_secret_test_value";
    mockFrom.mockImplementation((table: string) => {
      if (table === "projects") {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: { id: PROJECT_ID, name: "API Stack", archived_at: null },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "monitors") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                {
                  id: MON_VERCEL,
                  project_id: PROJECT_ID,
                  name: "Vercel App",
                  type: "frontend",
                  target_url: "https://my-app.vercel.app/",
                },
              ],
              error: null,
            }),
          }),
        };
      }
      if (table === "deployment_integrations") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: INT_ID,
                  project_id: PROJECT_ID,
                  provider: "render",
                  provider_project_id: "srv-core123",
                  display_label: "Render Backend",
                  is_active: true,
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "service_sleep_schedules") {
        return {
          select: () => ({
            eq: () => ({
              eq: async () => ({ data: [], error: null }),
            }),
          }),
        };
      }
      if (table === "service_sleep_schedule_monitors") {
        return { select: async () => ({ data: [], error: null }) };
      }
      return {};
    });

    const vercelMonitorReject = await createSleepScheduleAction({
      project_id: PROJECT_ID,
      sleep_mode: "render_api",
      deployment_integration_id: INT_ID,
      name: "Bad Frontend Link",
      mode: "automatic",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 120,
      warmup_grace_seconds: 180,
      monitor_ids: [MON_VERCEL],
    });
    expect(vercelMonitorReject.ok).toBe(false);
    expect(vercelMonitorReject.error).toMatch(/non-Render/i);

    // 3. Deleting a sleeping render_api schedule wakes monitors AND enqueues durable resume + calls Render API
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/resume")) {
          return new Response(null, { status: 202 });
        }
        return new Response(
          JSON.stringify({
            id: "srv-core123",
            name: "core-api",
            type: "web_service",
            suspended: "not_suspended",
            suspenders: [],
          }),
          { status: 200 }
        );
      });

    const enqueuedResumes: unknown[] = [];
    const deletedScheduleIds: string[] = [];

    mockFrom.mockImplementation((table: string) => {
      if (table === "service_sleep_schedules") {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: makeRenderSchedule({ lifecycle_state: "sleeping" }),
                error: null,
              }),
            }),
            order: async () => ({ data: [], error: null }),
          }),
          delete: () => ({
            eq: async (_col: string, val: string) => {
              deletedScheduleIds.push(val);
              return { error: null };
            },
          }),
        };
      }
      if (table === "service_sleep_schedule_monitors") {
        return {
          select: () => ({
            eq: async () => ({ data: [{ monitor_id: MON_API }], error: null }),
          }),
        };
      }
      if (table === "monitors") {
        return {
          update: () => ({
            in: () => ({ gt: async () => ({ error: null }) }),
          }),
        };
      }
      if (table === "deployment_integrations") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: INT_ID,
                  project_id: PROJECT_ID,
                  provider: "render",
                  provider_project_id: "srv-core123",
                  display_label: "Render Backend",
                  is_active: true,
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "service_sleep_provider_actions") {
        return {
          update: () => ({
            eq: () => ({
              eq: () => ({
                in: async () => ({ error: null }),
              }),
            }),
          }),
          upsert: (payload: Record<string, unknown>) => {
            enqueuedResumes.push(payload);
            return {
              select: () => ({
                maybeSingle: async () => ({ data: { id: "act-del-1" }, error: null }),
              }),
            };
          },
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: makeAction({
                  id: "act-del-1",
                  action_type: "resume",
                  trigger_source: "schedule_deleted",
                }),
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "service_sleep_lifecycle_events") {
        return { insert: async () => ({ error: null }) };
      }
      if (table === "sleep_coordinator_settings") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          }),
        };
      }
      if (table === "service_sleep_occurrences") {
        return {
          select: () => ({
            eq: async () => ({ data: [], error: null }),
          }),
        };
      }
      return {};
    });

    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === "claim_sleep_provider_action") {
        return {
          data: [
            makeAction({
              id: "act-del-1",
              schedule_id: null,
              occurrence_id: null,
              action_type: "resume",
              trigger_source: "schedule_deleted",
            }),
          ],
          error: null,
        };
      }
      return { data: null, error: null };
    });

    const delRes = await deleteSleepScheduleAction("sched-render-1");
    expect(delRes.ok).toBe(true);
    expect(deletedScheduleIds).toEqual(["sched-render-1"]);
    expect(enqueuedResumes).toContainEqual(
      expect.objectContaining({
        action_type: "resume",
        trigger_source: "schedule_deleted",
        provider_service_id: "srv-core123",
      })
    );
    expect(mockRpc).toHaveBeenCalledWith(
      "claim_sleep_provider_action",
      expect.objectContaining({ p_action_id: "act-del-1" })
    );
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.render.com/v1/services/srv-core123/resume",
      expect.objectContaining({ method: "POST" })
    );
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.render.com/v1/services/srv-core123",
      expect.objectContaining({ method: "GET" })
    );

    fetchSpy.mockRestore();
  });

  it("refuses to take ownership of a Render service already suspended externally and fires pre-suspend GET inspection before POST /suspend", async () => {
    const suspendCalls: string[] = [];
    const scheduleUpdates: Array<Record<string, unknown>> = [];
    const monitorWakeUpdates: unknown[] = [];
    const outboxInserts: Array<Record<string, unknown>> = [];

    mockFrom.mockImplementation((table: string) => {
      if (table === "service_sleep_provider_actions") {
        return {
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      if (table === "service_sleep_schedules") {
        return {
          update: (p: Record<string, unknown>) => {
            scheduleUpdates.push(p);
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      if (table === "service_sleep_schedule_monitors") {
        return {
          select: () => ({
            eq: async () => ({
              data: [{ monitor_id: MON_API }],
              error: null,
            }),
          }),
        };
      }
      if (table === "monitors") {
        return {
          update: (p: unknown) => {
            monitorWakeUpdates.push(p);
            return { in: () => ({ gt: async () => ({ error: null }) }) };
          },
        };
      }
      if (table === "service_sleep_occurrences") {
        return { update: () => ({ eq: async () => ({ error: null }) }) };
      }
      if (table === "service_sleep_lifecycle_events") {
        return { insert: async () => ({ error: null }) };
      }
      if (table === "notification_settings") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { alert_email: "owner@example.com" },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "projects") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { name: "API Stack" }, error: null }),
            }),
          }),
        };
      }
      if (table === "deployment_integrations") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { display_label: "Render Backend" },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "notification_outbox") {
        return {
          upsert: async (p: Record<string, unknown>) => {
            outboxInserts.push(p);
            return { error: null };
          },
        };
      }
      return {};
    });

    const preSuspendedClient: RenderApiClient = {
      async suspendService(id) {
        suspendCalls.push(id);
        throw new Error("POST /suspend must not be called when already suspended!");
      },
      async resumeService() {
        throw new Error("unused");
      },
      async getService(id) {
        return {
          ok: true,
          httpStatus: 200,
          accepted: false,
          retryable: false,
          rateLimited: false,
          retryAfterMs: null,
          service: {
            id,
            name: "core-api",
            type: "web_service",
            suspended: "suspended",
            suspenders: ["user"],
            plan: "free",
          },
          errorCode: null,
          errorMessage: null,
        };
      },
    };

    const res = await processSingleProviderAction({
      admin: { from: mockFrom, rpc: mockRpc } as never,
      action: makeAction({ action_type: "suspend", trigger_source: "cron_start" }),
      schedule: makeRenderSchedule({ lifecycle_state: "suspending" }),
      runId: "run-precheck",
      apiKey: "rnd_live_key",
      renderClient: preSuspendedClient,
    });

    expect(res.outcome).toBe("failed");
    expect(suspendCalls).toHaveLength(0);
    expect(scheduleUpdates).toContainEqual(
      expect.objectContaining({ lifecycle_state: "active" })
    );
    expect(monitorWakeUpdates.length).toBeGreaterThan(0);
    expect(outboxInserts).toContainEqual(
      expect.objectContaining({
        event_type: "sleep_provider_failed",
        recipient: "owner@example.com",
      })
    );
  });

  it("serializes Emergency Resume via claim_sleep_provider_action without duplicate Render API calls when another worker holds the lease", async () => {
    process.env.RENDER_API_KEY = "rnd_live_key";
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === "claim_sleep_provider_action") {
        // Empty array = lease busy on this provider_service_id
        return { data: [], error: null };
      }
      return { data: null, error: null };
    });

    mockFrom.mockImplementation((table: string) => {
      if (table === "service_sleep_schedules") {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: makeRenderSchedule({ lifecycle_state: "sleeping" }),
                error: null,
              }),
            }),
            order: async () => ({ data: [], error: null }),
          }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      if (table === "deployment_integrations") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: INT_ID,
                  project_id: PROJECT_ID,
                  provider: "render",
                  provider_project_id: "srv-core123",
                  display_label: "Render Backend",
                  is_active: true,
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "service_sleep_occurrences") {
        return {
          update: () => ({ eq: async () => ({ error: null }) }),
          select: () => ({ eq: async () => ({ data: [], error: null }) }),
        };
      }
      if (table === "service_sleep_provider_actions") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                in: () => ({
                  order: () => ({
                    limit: () => ({
                      maybeSingle: async () => ({
                        data: { id: "act-existing-resume" },
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === "service_sleep_lifecycle_events") {
        return { insert: async () => ({ error: null }) };
      }
      if (table === "sleep_coordinator_settings") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          }),
        };
      }
      return {};
    });

    const res = await emergencyResumeSleepScheduleAction("sched-render-1");
    expect(res.ok).toBe(true);
    expect(res.data?.providerOutcome).toBe("busy_queued");
    expect(mockRpc).toHaveBeenCalledWith(
      "claim_sleep_provider_action",
      expect.objectContaining({ p_action_id: "act-existing-resume" })
    );
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockRestore();
  });

  it("reconciles permanently failed resumes after cooldown even when schedule_id is null (deleted schedule)", async () => {
    const nowMs = Date.parse("2026-12-12T10:00:00.000Z");
    const oldFailedIso = new Date(nowMs - 20 * 60_000).toISOString();
    const enqueuedReconciliations: Array<Record<string, unknown>> = [];
    const failedAction = makeAction({
      id: "act-failed-del",
      schedule_id: null,
      occurrence_id: null,
      action_type: "resume",
      trigger_source: "schedule_deleted",
      status: "failed",
      attempt_count: 8,
      updated_at: oldFailedIso,
      created_at: oldFailedIso,
    });

    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === "claim_due_sleep_provider_actions") {
        return { data: [], error: null };
      }
      return { data: null, error: null };
    });

    mockFrom.mockImplementation((table: string) => {
      if (table === "sleep_coordinator_settings") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          }),
        };
      }
      if (table === "service_sleep_schedules") {
        return { select: () => ({ order: async () => ({ data: [], error: null }) }) };
      }
      if (table === "service_sleep_schedule_monitors") {
        return { select: async () => ({ data: [], error: null }) };
      }
      if (table === "service_sleep_occurrences") {
        return { select: () => ({ or: async () => ({ data: [], error: null }) }) };
      }
      if (table === "service_sleep_provider_actions") {
        return {
          select: () => ({
            order: () => ({
              limit: async () => ({ data: [failedAction], error: null }),
            }),
          }),
          update: () => ({
            eq: () => ({
              eq: () => ({
                in: async () => ({ error: null }),
              }),
            }),
          }),
          upsert: (payload: Record<string, unknown>) => {
            enqueuedReconciliations.push(payload);
            return {
              select: () => ({
                maybeSingle: async () => ({
                  data: { id: "act-reconcile-1" },
                  error: null,
                }),
              }),
            };
          },
        };
      }
      if (table === "service_sleep_lifecycle_events") {
        return { insert: async () => ({ error: null }) };
      }
      return {};
    });

    await processServiceSleepLifecycle({
      admin: { from: mockFrom, rpc: mockRpc } as never,
      runId: "cron-reconcile",
      nowMs,
    });

    expect(enqueuedReconciliations).toContainEqual(
      expect.objectContaining({
        schedule_id: null,
        provider_service_id: "srv-core123",
        action_type: "resume",
        trigger_source: "reconciliation",
      })
    );
  });

  it("handles missing sleep_mode column (unmigrated 0007 schema cache) gracefully for Passive schedules while blocking Render API mode", async () => {
    const insertCalls: Array<Record<string, unknown>> = [];

    mockFrom.mockImplementation((table: string) => {
      if (table === "projects") {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: { id: PROJECT_ID, name: "API Stack", archived_at: null },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "monitors") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                {
                  id: MON_API,
                  project_id: PROJECT_ID,
                  name: "Backend Health",
                  type: "health",
                  target_url: "https://api.onrender.com/health",
                },
              ],
              error: null,
            }),
          }),
        };
      }
      if (table === "service_sleep_schedules") {
        return {
          insert: (payload: Record<string, unknown>) => {
            insertCalls.push(payload);
            return {
              select: () => ({
                single: async () => {
                  if ("sleep_mode" in payload) {
                    return {
                      data: null,
                      error: {
                        code: "PGRST204",
                        message:
                          "Could not find the 'sleep_mode' column of 'service_sleep_schedules' in the schema cache",
                      },
                    };
                  }
                  return {
                    data: makeRenderSchedule({
                      id: "sched-passive-legacy",
                      deployment_integration_id: null,
                      name: "Passive Fallback",
                    }),
                    error: null,
                  };
                },
              }),
            };
          },
          select: () => ({
            eq: () => ({
              eq: async () => ({
                data: null,
                error: {
                  code: "PGRST204",
                  message:
                    "Could not find the 'sleep_mode' column of 'service_sleep_schedules' in the schema cache",
                },
              }),
              single: async () => ({
                data: makeRenderSchedule({
                  id: "sched-passive-legacy",
                  deployment_integration_id: null,
                  name: "Passive Fallback",
                }),
                error: null,
              }),
            }),
            order: async () => ({ data: [], error: null }),
          }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      if (table === "deployment_integrations") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: INT_ID,
                  project_id: PROJECT_ID,
                  provider: "render",
                  provider_project_id: "srv-core123",
                  display_label: "Render Backend",
                  is_active: true,
                },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "service_sleep_schedule_monitors") {
        return {
          insert: async () => ({ error: null }),
          select: async () => ({ data: [], error: null }),
        };
      }
      if (table === "service_sleep_lifecycle_events") {
        return { insert: async () => ({ error: null }) };
      }
      if (table === "sleep_coordinator_settings") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          }),
        };
      }
      if (table === "service_sleep_occurrences") {
        return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
      }
      return {};
    });

    // Passive schedule succeeds via column-omission fallback
    const passiveRes = await createSleepScheduleAction({
      project_id: PROJECT_ID,
      sleep_mode: "passive",
      name: "Passive Nightly",
      mode: "automatic",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 240,
      warmup_grace_seconds: 180,
      monitor_ids: [MON_API],
    });
    expect(passiveRes.ok).toBe(true);
    expect(insertCalls).toHaveLength(2);
    expect("sleep_mode" in insertCalls[0]!).toBe(true);
    expect("sleep_mode" in insertCalls[1]!).toBe(false);

    // Render API schedule reports Migration 0007 guidance clearly when schema cache lacks sleep_mode
    process.env.RENDER_API_KEY = "rnd_live_key";
    const renderRes = await createSleepScheduleAction({
      project_id: PROJECT_ID,
      sleep_mode: "render_api",
      deployment_integration_id: INT_ID,
      name: "Render Blocked Pre-0007",
      mode: "automatic",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 240,
      warmup_grace_seconds: 180,
      monitor_ids: [MON_API],
    });
    expect(renderRes.ok).toBe(false);
    expect(renderRes.error).toMatch(/migration 0007/i);
  });

  it("verifies Migration 0007 SQL fixes (GROUP BY mw.window_start, atomic claim RPC, notification outbox, and PostgREST reload)", () => {
    const sqlPath = path.resolve(
      process.cwd(),
      "supabase/migrations/202612120007_render_api_sleep_management.sql"
    );
    const sql = fs.readFileSync(sqlPath, "utf8");

    expect(sql).toMatch(/group by[\s\S]*?mw\.monitor_id,[\s\S]*?mw\.window_start/i);
    expect(sql).toContain("claim_sleep_provider_action(");
    expect(sql).toContain("pg_advisory_xact_lock");
    expect(sql).toContain("provider_action_id");
    expect(sql).toContain("'sleep_provider_failed'");
    expect(sql.toLowerCase()).toContain("notify pgrst, 'reload schema'");
  });
});
