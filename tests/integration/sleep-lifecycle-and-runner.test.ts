import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceSleepScheduleRecord } from "@/types/database";

const mockRpc = vi.fn();
const mockFrom = vi.fn();
const mockFetch = vi.fn();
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
  emergencyResumeSleepScheduleAction,
} from "@/features/scheduling/actions";
import { runScheduledMonitoringCycle } from "@/server/monitoring/runner";

describe("Integration: Service Sleep Cron Suppression & Actions", () => {
  beforeEach(() => {
    mockRpc.mockReset();
    mockFrom.mockReset();
    mockFetch.mockReset();
    mockRequireOwnerAction.mockReset();
    mockRevalidatePath.mockReset();
    vi.stubGlobal("fetch", mockFetch);
    mockRequireOwnerAction.mockResolvedValue({ email: "owner@example.com" });
  });

  it("skips sending HTTP checks to sleeping monitors and advances their next_check_at without starving awake monitors", async () => {
    const monitorNextCheckUpdates: unknown[] = [];
    const suppressedCountUpdates: unknown[] = [];
    const eventsInserted: unknown[] = [];

    const nowMs = Date.now();
    const sleepingSchedule: ServiceSleepScheduleRecord = {
      id: "sched-sleep-1",
      deployment_integration_id: "11111111-1111-4111-8111-111111111111",
      project_id: "proj-1",
      name: "Render Backend Nightly",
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
      if (fnName === "release_monitoring_lease") return { data: null, error: null };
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
        return {
          select: async () => ({
            data: [{ schedule_id: "sched-sleep-1", monitor_id: "mon-sleep-1" }],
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
            // Query from processServiceSleepLifecycle
            if (cols.includes("interval_seconds")) {
              return {
                in: () => ({
                  eq: async () => ({
                    data: [
                      {
                        id: "mon-sleep-1",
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
            // Due monitors query from runner
            return {
              eq: () => ({
                is: () => ({
                  lte: () => ({
                    order: () => ({
                      limit: async () => ({
                        data: [
                          // Returned by mock DB defensively — runner MUST still filter out sleeping monitors
                          {
                            id: "mon-sleep-1",
                            project_id: "proj-1",
                            name: "Sleeping Render API",
                            target_url: "https://render-app.example.com/health",
                            http_method: "GET",
                            interval_seconds: 60,
                            timeout_ms: 10000,
                            slow_threshold_ms: 2000,
                            is_active: true,
                            next_check_at: new Date(nowMs).toISOString(),
                            projects: {
                              name: "Render Project",
                              slug: "render-project",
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
    expect(summary.monitorsDue).toBe(0);
    expect(summary.monitorsProcessed).toBe(0);
    // Outbound HTTP fetch MUST NOT run while sleeping
    expect(mockFetch).not.toHaveBeenCalled();
    // Monitor next_check_at advanced to next_resume_at & checks_suppressed_count incremented
    expect(monitorNextCheckUpdates).toContainEqual({
      next_check_at: sleepingSchedule.next_resume_at,
    });
    expect(suppressedCountUpdates.length).toBe(1);
    void eventsInserted;
  });

  it("rejects non-Render integrations when creating a service sleep schedule (no Render API/OAuth usage)", async () => {
    mockFrom.mockImplementation((table: string) => {
      if (table === "deployment_integrations") {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: {
                  id: "11111111-1111-4111-8111-111111111111",
                  project_id: "22222222-2222-4222-8222-222222222222",
                  provider: "vercel",
                  provider_project_id: "prj_123",
                  display_label: "Vercel Frontend",
                },
                error: null,
              }),
            }),
          }),
        };
      }
      return {};
    });

    const res = await createSleepScheduleAction({
      deployment_integration_id: "11111111-1111-4111-8111-111111111111",
      name: "Frontend Sleep",
      mode: "automatic",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 240,
      warmup_grace_seconds: 180,
      monitor_ids: ["33333333-3333-4333-8333-333333333333"],
    });

    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Render/i);
  });

  it("handles Emergency Resume by waking monitors immediately into warming_up and logging audit event", async () => {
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
                  id: "sched-1",
                  deployment_integration_id: "11111111-1111-4111-8111-111111111111",
                  project_id: "proj-1",
                  name: "Render Core API",
                  mode: "automatic",
                  recurrence: "daily",
                  timezone: "UTC",
                  duration_minutes: 360,
                  preferred_start_minute: null,
                  assigned_start_minute: 60,
                  days_of_week: [],
                  day_of_month: null,
                  one_time_start_at: null,
                  warmup_grace_seconds: 180,
                  is_enabled: true,
                  is_paused: false,
                  lifecycle_state: "sleeping",
                  current_occurrence_id: "occ-1",
                  next_sleep_at: null,
                  next_resume_at: new Date(Date.now() + 3600_000).toISOString(),
                  warmup_until: null,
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
          select: () => ({
            eq: async () => ({ data: [], error: null }),
          }),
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
              data: [{ monitor_id: "mon-1" }],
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

    const res = await emergencyResumeSleepScheduleAction("sched-1");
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
