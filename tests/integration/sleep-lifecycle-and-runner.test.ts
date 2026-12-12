import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceSleepScheduleRecord } from "@/types/database";

const mockRpc = vi.fn();
const mockFrom = vi.fn();
const mockExecuteMonitorCheck = vi.fn();
const mockRequireOwnerAction = vi.fn();
const mockRevalidatePath = vi.fn();

vi.mock("@/server/db/supabase-server", () => ({
  createSupabaseServiceClient: () => ({
    rpc: mockRpc,
    from: mockFrom,
  }),
}));

vi.mock("@/server/monitoring/check-executor", () => ({
  executeMonitorCheck: (...args: unknown[]) => mockExecuteMonitorCheck(...args),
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
  emergencyResumeSleepScheduleAction,
  updateSleepScheduleAction,
} from "@/features/scheduling/actions";
import { runScheduledMonitoringCycle } from "@/server/monitoring/runner";

const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_PROJECT_ID = "99999999-9999-4999-8999-999999999999";
const MON_A = "33333333-3333-4333-8333-333333333333";
const MON_B = "44444444-4444-4444-8444-444444444444";
const MON_C = "55555555-5555-4555-8555-555555555555";
const LEGACY_INT_ID = "11111111-1111-4111-8111-111111111111";

describe("Integration: Provider-Independent Service Sleep, Ownership, Lifecycle & Runner", () => {
  beforeEach(() => {
    mockRpc.mockReset();
    mockFrom.mockReset();
    mockExecuteMonitorCheck.mockReset();
    mockRequireOwnerAction.mockReset();
    mockRevalidatePath.mockReset();
    mockRequireOwnerAction.mockResolvedValue({ email: "owner@example.com" });
    mockExecuteMonitorCheck.mockResolvedValue({
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      outcome: "success",
      httpStatus: 200,
      responseTimeMs: 42,
      errorCode: null,
      errorSummary: null,
    });
  });

  it("pauses only selected monitors during sleep while sibling monitors on the same project keep running", async () => {
    const monitorNextCheckUpdates: unknown[] = [];
    const suppressedCountUpdates: unknown[] = [];
    const eventsInserted: unknown[] = [];

    const nowMs = Date.now();
    const sleepingSchedule: ServiceSleepScheduleRecord = {
      id: "sched-sleep-1",
      deployment_integration_id: null,
      project_id: PROJECT_ID,
      name: "Backend Worker Nightly Sleep",
      mode: "custom",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 240,
      preferred_start_minute: 0,
      assigned_start_minute: null,
      days_of_week: [],
      day_of_month: null,
      one_time_start_at: null,
      warmup_grace_seconds: 180,
      is_enabled: true,
      is_paused: false,
      lifecycle_state: "sleeping",
      current_occurrence_id: "occ-active-1",
      next_sleep_at: null,
      next_resume_at: new Date(nowMs + 2 * 60 * 60 * 1000).toISOString(),
      warmup_until: null,
      last_sleep_started_at: new Date(nowMs - 60 * 60 * 1000).toISOString(),
      last_resumed_at: null,
      emergency_resumed_at: null,
      conflict_warning: null,
      created_at: new Date(nowMs - 86400_000).toISOString(),
      updated_at: new Date(nowMs - 86400_000).toISOString(),
    };

    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === "acquire_monitoring_lease") return { data: true, error: null };
      if (fnName === "acquire_monitor_check_lease") return { data: true, error: null };
      if (fnName === "apply_monitor_check_atomic") {
        return {
          data: {
            applied: true,
            duplicate: false,
            stale_out_of_order: false,
            config_changed: false,
            incident_action: "none",
            next_status: "operational",
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    mockFrom.mockImplementation((table: string) => {
      if (table === "monitoring_runs") {
        return {
          insert: async () => ({ error: null }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      if (table === "sleep_coordinator_settings") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "owner",
                  max_concurrent_sleeping: 1,
                  quiet_hours_start_minute: 1380,
                  quiet_hours_end_minute: 420,
                  default_timezone: "UTC",
                  default_warmup_grace_seconds: 180,
                  updated_at: new Date().toISOString(),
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
            order: async () => ({
              data: [sleepingSchedule],
              error: null,
            }),
          }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      if (table === "service_sleep_schedule_monitors") {
        // Only MON_A is linked to the sleeping schedule; MON_B on the same project is NOT linked
        return {
          select: async () => ({
            data: [{ schedule_id: "sched-sleep-1", monitor_id: MON_A }],
            error: null,
          }),
        };
      }
      if (table === "service_sleep_occurrences") {
        return {
          select: () => ({
            or: async () => ({
              data: [
                {
                  id: "occ-active-1",
                  schedule_id: "sched-sleep-1",
                  idempotency_key: "sched-sleep-1:key",
                  status: "sleeping",
                  actual_started_at: sleepingSchedule.last_sleep_started_at,
                  checks_suppressed_count: 5,
                },
              ],
              error: null,
            }),
          }),
          update: (payload: unknown) => ({
            eq: async () => {
              suppressedCountUpdates.push(payload);
              return { error: null };
            },
          }),
        };
      }
      if (table === "service_sleep_lifecycle_events") {
        return {
          insert: async (row: unknown) => {
            eventsInserted.push(row);
            return { error: null };
          },
        };
      }
      if (table === "monitors") {
        return {
          select: (cols: string) => {
            if (cols.includes("interval_seconds")) {
              return {
                in: () => ({
                  eq: async () => ({
                    data: [
                      {
                        id: MON_A,
                        interval_seconds: 60,
                        is_active: true,
                        next_check_at: new Date(nowMs - 1000).toISOString(),
                        current_status: "operational",
                      },
                    ],
                    error: null,
                  }),
                }),
              };
            }
            return {
              eq: () => ({
                is: () => ({
                  lte: () => ({
                    order: () => ({
                      limit: async () => ({
                        data: [
                          {
                            id: MON_A,
                            project_id: PROJECT_ID,
                            name: "Sleeping Fly Backend",
                            type: "backend",
                            target_url: "https://api.fly.dev/health",
                            http_method: "GET",
                            expected_status_codes: [200],
                            expected_body_text: null,
                            interval_seconds: 60,
                            timeout_ms: 10000,
                            slow_threshold_ms: 2000,
                            config_version: 1,
                            is_active: true,
                            next_check_at: new Date(nowMs).toISOString(),
                            projects: {
                              name: "Multi-Host App",
                              slug: "multi-host-app",
                              archived_at: null,
                            },
                          },
                          {
                            id: MON_B,
                            project_id: PROJECT_ID,
                            name: "Awake Vercel Frontend",
                            type: "frontend",
                            target_url: "https://web.vercel.app/",
                            http_method: "GET",
                            expected_status_codes: [200],
                            expected_body_text: null,
                            interval_seconds: 60,
                            timeout_ms: 10000,
                            slow_threshold_ms: 2000,
                            config_version: 1,
                            is_active: true,
                            next_check_at: new Date(nowMs).toISOString(),
                            projects: {
                              name: "Multi-Host App",
                              slug: "multi-host-app",
                              archived_at: null,
                            },
                          },
                        ],
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            };
          },
          update: (payload: unknown) => ({
            in: async () => {
              monitorNextCheckUpdates.push(payload);
              return { error: null };
            },
          }),
        };
      }
      return {};
    });

    const summary = await runScheduledMonitoringCycle();

    expect(summary.status).toBe("completed");
    expect(summary.monitorsDue).toBe(1);
    expect(summary.monitorsProcessed).toBe(1);
    expect(mockExecuteMonitorCheck).toHaveBeenCalledTimes(1);
    expect(mockExecuteMonitorCheck).toHaveBeenCalledWith(
      expect.objectContaining({ targetUrl: "https://web.vercel.app/" })
    );
    expect(monitorNextCheckUpdates).toContainEqual({
      next_check_at: sleepingSchedule.next_resume_at,
    });
    expect(suppressedCountUpdates.length).toBe(1);
    void eventsInserted;
  });

  it("schedules services across multiple hosting providers without any deployment integration", async () => {
    const queriedTables: string[] = [];
    const insertedSchedules: unknown[] = [];
    const insertedLinks: unknown[] = [];
    const scheduleUpdates: unknown[] = [];

    mockFrom.mockImplementation((table: string) => {
      queriedTables.push(table);
      if (table === "projects") {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: {
                  id: PROJECT_ID,
                  name: "Cross-Cloud Stack",
                  archived_at: null,
                },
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
                  id: MON_A,
                  project_id: PROJECT_ID,
                  target_url: "https://web.vercel.app",
                },
                {
                  id: MON_B,
                  project_id: PROJECT_ID,
                  target_url: "https://api.fly.dev/health",
                },
                {
                  id: MON_C,
                  project_id: PROJECT_ID,
                  target_url: "https://worker.railway.app/status",
                },
              ],
              error: null,
            }),
          }),
        };
      }
      if (table === "service_sleep_schedules") {
        return {
          insert: (payload: unknown) => {
            insertedSchedules.push(payload);
            return {
              select: () => ({
                single: async () => ({
                  data: {
                    id: "sched-new-1",
                    ...(payload as Record<string, unknown>),
                  },
                  error: null,
                }),
              }),
            };
          },
          select: () => ({
            order: async () => ({ data: [], error: null }),
            eq: () => ({
              single: async () => ({
                data: insertedSchedules[0]
                  ? {
                      id: "sched-new-1",
                      ...(insertedSchedules[0] as Record<string, unknown>),
                    }
                  : null,
                error: null,
              }),
            }),
          }),
          update: (payload: unknown) => {
            scheduleUpdates.push(payload);
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      if (table === "service_sleep_schedule_monitors") {
        return {
          insert: async (rows: unknown) => {
            insertedLinks.push(rows);
            return { error: null };
          },
        };
      }
      if (table === "sleep_coordinator_settings") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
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
      if (table === "service_sleep_lifecycle_events") {
        return {
          insert: async () => ({ error: null }),
        };
      }
      return {};
    });

    const res = await createSleepScheduleAction({
      project_id: PROJECT_ID,
      name: "Multi-Provider Nightly Sleep",
      mode: "automatic",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 240,
      warmup_grace_seconds: 180,
      monitor_ids: [MON_A, MON_B, MON_C],
    });

    expect(res.ok).toBe(true);
    expect(queriedTables).not.toContain("deployment_integrations");
    expect(insertedSchedules[0]).toMatchObject({
      project_id: PROJECT_ID,
      deployment_integration_id: null,
      name: "Multi-Provider Nightly Sleep",
    });
    expect(insertedLinks[0]).toEqual([
      { schedule_id: "sched-new-1", monitor_id: MON_A },
      { schedule_id: "sched-new-1", monitor_id: MON_B },
      { schedule_id: "sched-new-1", monitor_id: MON_C },
    ]);
    expect(mockRevalidatePath).toHaveBeenCalledWith("/scheduling");
  });

  it("rejects monitors belonging to a different project and archived projects", async () => {
    mockFrom.mockImplementation((table: string) => {
      if (table === "projects") {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: {
                  id: PROJECT_ID,
                  name: "Project One",
                  archived_at: null,
                },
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
                { id: MON_A, project_id: PROJECT_ID },
                { id: MON_B, project_id: OTHER_PROJECT_ID },
              ],
              error: null,
            }),
          }),
        };
      }
      return {};
    });

    const mismatchRes = await createSleepScheduleAction({
      project_id: PROJECT_ID,
      name: "Cross-Project Invalid",
      mode: "automatic",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 240,
      warmup_grace_seconds: 180,
      monitor_ids: [MON_A, MON_B],
    });

    expect(mismatchRes.ok).toBe(false);
    expect(mismatchRes.error).toMatch(/selected project/i);

    mockFrom.mockImplementation((table: string) => {
      if (table === "projects") {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: {
                  id: PROJECT_ID,
                  name: "Archived Project",
                  archived_at: "2026-12-01T00:00:00.000Z",
                },
                error: null,
              }),
            }),
          }),
        };
      }
      return {};
    });

    const archivedRes = await createSleepScheduleAction({
      project_id: PROJECT_ID,
      name: "Archived Schedule",
      mode: "automatic",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 240,
      warmup_grace_seconds: 180,
      monitor_ids: [MON_A],
    });

    expect(archivedRes.ok).toBe(false);
    expect(archivedRes.error).toMatch(/archived/i);
  });

  it("keeps legacy Render-linked schedules functional post-migration across lifecycle transitions and edits", async () => {
    const nowMs = Date.now();
    const legacySchedule: ServiceSleepScheduleRecord = {
      id: "sched-legacy-render",
      deployment_integration_id: LEGACY_INT_ID,
      project_id: PROJECT_ID,
      name: "Legacy Render Backend",
      mode: "custom",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 120,
      preferred_start_minute: 60,
      assigned_start_minute: null,
      days_of_week: [],
      day_of_month: null,
      one_time_start_at: null,
      warmup_grace_seconds: 180,
      is_enabled: true,
      is_paused: false,
      lifecycle_state: "sleeping",
      current_occurrence_id: "occ-legacy-1",
      next_sleep_at: null,
      // Window just ended 10s ago -> must transition sleeping -> warming_up
      next_resume_at: new Date(nowMs - 10_000).toISOString(),
      warmup_until: null,
      last_sleep_started_at: new Date(nowMs - 2 * 3600_000).toISOString(),
      last_resumed_at: null,
      emergency_resumed_at: null,
      conflict_warning: null,
      created_at: new Date(nowMs - 86400_000).toISOString(),
      updated_at: new Date(nowMs - 86400_000).toISOString(),
    };

    const scheduleUpdates: unknown[] = [];
    const monitorWakeUpdates: unknown[] = [];

    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === "acquire_monitoring_lease") return { data: true, error: null };
      return { data: null, error: null };
    });

    mockFrom.mockImplementation((table: string) => {
      if (table === "monitoring_runs") {
        return {
          insert: async () => ({ error: null }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      if (table === "sleep_coordinator_settings") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
        };
      }
      if (table === "service_sleep_schedules") {
        return {
          select: () => ({
            order: async () => ({ data: [legacySchedule], error: null }),
            eq: () => ({
              single: async () => ({ data: legacySchedule, error: null }),
            }),
          }),
          update: (payload: unknown) => {
            scheduleUpdates.push(payload);
            return {
              eq: () =>
                Object.assign(Promise.resolve({ error: null }), {
                  select: () => ({
                    single: async () => ({
                      data: {
                        ...legacySchedule,
                        ...(payload as Record<string, unknown>),
                      },
                      error: null,
                    }),
                  }),
                }),
            };
          },
        };
      }
      if (table === "service_sleep_schedule_monitors") {
        return {
          select: async () => ({
            data: [{ schedule_id: legacySchedule.id, monitor_id: MON_A }],
            error: null,
          }),
          delete: () => ({ eq: async () => ({ error: null }) }),
          insert: async () => ({ error: null }),
        };
      }
      if (table === "service_sleep_occurrences") {
        return {
          select: () => ({
            or: async () => ({ data: [], error: null }),
            eq: async () => ({ data: [], error: null }),
          }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      if (table === "service_sleep_lifecycle_events") {
        return { insert: async () => ({ error: null }) };
      }
      if (table === "monitors") {
        return {
          select: (cols: string) => {
            if (cols.startsWith("id, project_id")) {
              return {
                in: async () => ({
                  data: [{ id: MON_A, project_id: PROJECT_ID }],
                  error: null,
                }),
              };
            }
            return {
              eq: () => ({
                is: () => ({
                  lte: () => ({
                    order: () => ({
                      limit: async () => ({ data: [], error: null }),
                    }),
                  }),
                }),
              }),
            };
          },
          update: (payload: unknown) => {
            monitorWakeUpdates.push(payload);
            return {
              in: () =>
                Object.assign(Promise.resolve({ error: null }), {
                  gt: async () => ({ error: null }),
                }),
            };
          },
        };
      }
      if (table === "projects") {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: { id: PROJECT_ID, name: "Legacy Project", archived_at: null },
                error: null,
              }),
            }),
          }),
        };
      }
      return {};
    });

    await runScheduledMonitoringCycle();
    expect(scheduleUpdates).toContainEqual(
      expect.objectContaining({ lifecycle_state: "warming_up" })
    );
    expect(monitorWakeUpdates).toHaveLength(1);

    scheduleUpdates.length = 0;
    const editRes = await updateSleepScheduleAction(legacySchedule.id, {
      project_id: PROJECT_ID,
      name: "Legacy Schedule Renamed",
      mode: "custom",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 180,
      preferred_start_minute: 120,
      warmup_grace_seconds: 180,
      monitor_ids: [MON_A],
    });
    expect(editRes.ok).toBe(true);
    expect(scheduleUpdates[0]).toMatchObject({
      project_id: PROJECT_ID,
      deployment_integration_id: LEGACY_INT_ID,
      name: "Legacy Schedule Renamed",
    });
  });

  it("enforces global concurrency limits at runtime and handles Emergency Resume", async () => {
    const now = new Date();
    const utcMinute = now.getUTCHours() * 60 + now.getUTCMinutes();
    const overlappingSchedules: ServiceSleepScheduleRecord[] = [
      {
        id: "sched-a",
        deployment_integration_id: null,
        project_id: PROJECT_ID,
        name: "Fly Backend",
        mode: "custom",
        recurrence: "daily",
        timezone: "UTC",
        duration_minutes: 120,
        preferred_start_minute: utcMinute,
        assigned_start_minute: null,
        days_of_week: [],
        day_of_month: null,
        one_time_start_at: null,
        warmup_grace_seconds: 180,
        is_enabled: true,
        is_paused: false,
        lifecycle_state: "active",
        current_occurrence_id: null,
        next_sleep_at: null,
        next_resume_at: null,
        warmup_until: null,
        last_sleep_started_at: null,
        last_resumed_at: null,
        emergency_resumed_at: null,
        conflict_warning: null,
        created_at: new Date(now.getTime() - 200_000).toISOString(),
        updated_at: new Date(now.getTime() - 200_000).toISOString(),
      },
      {
        id: "sched-b",
        deployment_integration_id: null,
        project_id: OTHER_PROJECT_ID,
        name: "Railway Worker",
        mode: "custom",
        recurrence: "daily",
        timezone: "UTC",
        duration_minutes: 120,
        preferred_start_minute: utcMinute,
        assigned_start_minute: null,
        days_of_week: [],
        day_of_month: null,
        one_time_start_at: null,
        warmup_grace_seconds: 180,
        is_enabled: true,
        is_paused: false,
        lifecycle_state: "active",
        current_occurrence_id: null,
        next_sleep_at: null,
        next_resume_at: null,
        warmup_until: null,
        last_sleep_started_at: null,
        last_resumed_at: null,
        emergency_resumed_at: null,
        conflict_warning: null,
        created_at: new Date(now.getTime() - 100_000).toISOString(),
        updated_at: new Date(now.getTime() - 100_000).toISOString(),
      },
    ];

    const upsertedOccurrences: unknown[] = [];

    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === "acquire_monitoring_lease") return { data: true, error: null };
      return { data: null, error: null };
    });

    mockFrom.mockImplementation((table: string) => {
      if (table === "monitoring_runs") {
        return {
          insert: async () => ({ error: null }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      if (table === "sleep_coordinator_settings") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "owner",
                  max_concurrent_sleeping: 1,
                  quiet_hours_start_minute: 1380,
                  quiet_hours_end_minute: 420,
                  default_timezone: "UTC",
                  default_warmup_grace_seconds: 180,
                  updated_at: now.toISOString(),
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
            order: async () => ({ data: overlappingSchedules, error: null }),
          }),
          update: () => ({ eq: async () => ({ error: null }) }),
        };
      }
      if (table === "service_sleep_schedule_monitors") {
        return {
          select: async () => ({
            data: [
              { schedule_id: "sched-a", monitor_id: MON_A },
              { schedule_id: "sched-b", monitor_id: MON_B },
            ],
            error: null,
          }),
        };
      }
      if (table === "service_sleep_occurrences") {
        return {
          select: () => ({
            or: async () => ({ data: [], error: null }),
          }),
          upsert: (payload: unknown) => {
            upsertedOccurrences.push(payload);
            return {
              select: () => ({
                single: async () => ({
                  data: { id: "occ-gen-1" },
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
      if (table === "monitors") {
        return {
          select: (cols: string) => {
            if (cols.includes("interval_seconds")) {
              return {
                in: () => ({
                  eq: async () => ({ data: [], error: null }),
                }),
              };
            }
            return {
              eq: () => ({
                is: () => ({
                  lte: () => ({
                    order: () => ({
                      limit: async () => ({ data: [], error: null }),
                    }),
                  }),
                }),
              }),
            };
          },
          update: () => ({ in: async () => ({ error: null }) }),
        };
      }
      return {};
    });

    await runScheduledMonitoringCycle();
    expect(upsertedOccurrences).toContainEqual(
      expect.objectContaining({
        schedule_id: "sched-a",
        deployment_integration_id: null,
        status: "sleeping",
      })
    );
    expect(upsertedOccurrences).toContainEqual(
      expect.objectContaining({
        schedule_id: "sched-b",
        deployment_integration_id: null,
        status: "skipped_conflict",
      })
    );

    // Emergency Resume
    const monitorWakeUpdates: unknown[] = [];
    const scheduleUpdates: unknown[] = [];
    const occurrenceUpdates: unknown[] = [];
    const events: unknown[] = [];

    mockFrom.mockImplementation((table: string) => {
      if (table === "service_sleep_schedules") {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: {
                  ...overlappingSchedules[0],
                  lifecycle_state: "sleeping",
                  current_occurrence_id: "occ-1",
                  next_resume_at: new Date(Date.now() + 3600_000).toISOString(),
                },
                error: null,
              }),
            }),
            order: async () => ({ data: [], error: null }),
          }),
          update: (payload: unknown) => {
            scheduleUpdates.push(payload);
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      if (table === "service_sleep_occurrences") {
        return {
          select: () => ({ eq: async () => ({ data: [], error: null }) }),
          update: (payload: unknown) => {
            occurrenceUpdates.push(payload);
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      if (table === "service_sleep_schedule_monitors") {
        return {
          select: () => ({
            eq: async () => ({
              data: [{ monitor_id: MON_A }],
              error: null,
            }),
          }),
        };
      }
      if (table === "monitors") {
        return {
          update: (payload: unknown) => {
            monitorWakeUpdates.push(payload);
            return { in: async () => ({ error: null }) };
          },
        };
      }
      if (table === "sleep_coordinator_settings") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
        };
      }
      if (table === "service_sleep_lifecycle_events") {
        return {
          insert: async (payload: unknown) => {
            events.push(payload);
            return { error: null };
          },
        };
      }
      return {};
    });

    const res = await emergencyResumeSleepScheduleAction("sched-a");
    expect(res.ok).toBe(true);
    expect(occurrenceUpdates[0]).toMatchObject({
      status: "emergency_resumed",
    });
    expect(scheduleUpdates[0]).toMatchObject({
      lifecycle_state: "warming_up",
    });
    expect(monitorWakeUpdates).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: "emergency_resumed",
      details: { actor_type: "owner" },
    });
    expect(mockRevalidatePath).toHaveBeenCalledWith("/scheduling");
  });
});
