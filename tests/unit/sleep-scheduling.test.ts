import { describe, expect, it } from "vitest";
import {
  serviceSleepScheduleInputSchema,
  sleepCoordinatorSettingsSchema,
} from "@/lib/validation/schemas";
import { aggregateProjectStatus } from "@/server/monitoring/aggregation";
import { calculateWindowMetrics } from "@/server/monitoring/analytics";
import { getEffectiveMonitorStatus } from "@/server/monitoring/state-machine";
import {
  assignAutomaticSlots,
  detectScheduleConflicts,
} from "@/server/scheduling/coordinator";
import {
  planLifecycleStep,
  type PureLifecycleScheduleInput,
} from "@/server/scheduling/lifecycle";
import {
  computeOccurrenceWindowsInRange,
  getCurrentOrNextWindowForSchedule,
  type SchedulableSleepFields,
} from "@/server/scheduling/recurrence";
import {
  createRenderApiClient,
  parseRenderRateLimitHeaders,
  validateRenderApiScheduleTargets,
} from "@/server/scheduling/render-api";
import { computeProviderRetryDelayMs } from "@/server/scheduling/provider-actions";
import {
  getZonedDateParts,
  zonedWallTimeToUtcMs,
} from "@/server/scheduling/timezone";

function makeSchedule(
  overrides: Partial<PureLifecycleScheduleInput> = {}
): PureLifecycleScheduleInput {
  return {
    id: "sched-1",
    deployment_integration_id: null,
    project_id: "22222222-2222-4222-8222-222222222222",
    name: "Core API Nightly Sleep",
    mode: "automatic",
    recurrence: "daily",
    timezone: "UTC",
    duration_minutes: 240,
    preferred_start_minute: null,
    assigned_start_minute: 60, // 01:00 UTC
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
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    monitor_ids: ["mon-1"],
    ...overrides,
  };
}

describe("Scheduled Service Sleep Management — Validation, Recurrence & Coordinator", () => {
  it("validates coordinator and provider-independent project/monitor schedule schemas", () => {
    const validCoord = sleepCoordinatorSettingsSchema.safeParse({
      max_concurrent_sleeping: 1,
      quiet_hours_start_minute: 23 * 60,
      quiet_hours_end_minute: 7 * 60,
      default_timezone: "America/New_York",
      default_warmup_grace_seconds: 180,
    });
    expect(validCoord.success).toBe(true);

    const invalidTz = sleepCoordinatorSettingsSchema.safeParse({
      max_concurrent_sleeping: 1,
      quiet_hours_start_minute: 1380,
      quiet_hours_end_minute: 420,
      default_timezone: "Mars/Olympus_Mons",
      default_warmup_grace_seconds: 180,
    });
    expect(invalidTz.success).toBe(false);

    // Valid schedule targeting project_id + monitor_ids with NO deployment_integration_id
    const validProjectSchedule = serviceSleepScheduleInputSchema.safeParse({
      project_id: "22222222-2222-4222-8222-222222222222",
      name: "Cross-Provider API & Web Sleep",
      mode: "automatic",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 240,
      monitor_ids: [
        "33333333-3333-4333-8333-333333333333",
        "44444444-4444-4444-8444-444444444444",
      ],
    });
    expect(validProjectSchedule.success).toBe(true);
    if (validProjectSchedule.success) {
      expect(validProjectSchedule.data.deployment_integration_id).toBeNull();
    }

    const missingProject = serviceSleepScheduleInputSchema.safeParse({
      name: "Missing Project",
      mode: "automatic",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 240,
      monitor_ids: ["33333333-3333-4333-8333-333333333333"],
    });
    expect(missingProject.success).toBe(false);

    const missingDays = serviceSleepScheduleInputSchema.safeParse({
      project_id: "22222222-2222-4222-8222-222222222222",
      name: "Weekly API Sleep",
      mode: "automatic",
      recurrence: "weekly",
      timezone: "UTC",
      duration_minutes: 240,
      days_of_week: [],
      monitor_ids: ["33333333-3333-4333-8333-333333333333"],
    });
    expect(missingDays.success).toBe(false);

    const customMissingTime = serviceSleepScheduleInputSchema.safeParse({
      project_id: "22222222-2222-4222-8222-222222222222",
      name: "Custom API Sleep",
      mode: "custom",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 120,
      preferred_start_minute: null,
      monitor_ids: ["33333333-3333-4333-8333-333333333333"],
    });
    expect(customMissingTime.success).toBe(false);
  });

  it("handles IANA timezone conversions cleanly including DST spring-forward gaps", () => {
    // 2026-03-08 02:00 AM is skipped in America/New_York (spring forward from 01:59 EST -> 03:00 EDT)
    const utcFromGap = zonedWallTimeToUtcMs(
      2026,
      3,
      8,
      2,
      30,
      "America/New_York"
    );
    const resolvedLocal = getZonedDateParts(utcFromGap, "America/New_York");
    expect(resolvedLocal.year).toBe(2026);
    expect(resolvedLocal.month).toBe(3);
    expect(resolvedLocal.day).toBe(8);
    expect(resolvedLocal.hour).toBeGreaterThanOrEqual(3);

    // Unambiguous winter date: 2026-12-06 01:00 EST === 06:00 UTC
    const winterUtc = zonedWallTimeToUtcMs(
      2026,
      12,
      6,
      1,
      0,
      "America/New_York"
    );
    expect(new Date(winterUtc).toISOString()).toBe("2026-12-06T06:00:00.000Z");
  });

  it("computes daily, weekly, monthly (clamped to short months), and one-time recurrence windows", () => {
    const startMs = Date.parse("2026-01-30T00:00:00.000Z");
    const endMs = Date.parse("2026-03-05T00:00:00.000Z");

    const monthly31: SchedulableSleepFields = makeSchedule({
      recurrence: "monthly",
      day_of_month: 31,
      assigned_start_minute: 120, // 02:00 UTC
      duration_minutes: 120,
    });
    const monthlyWindows = computeOccurrenceWindowsInRange(
      monthly31,
      startMs,
      endMs
    );
    // Jan 31 and Feb 28 (2026 is non-leap year, clamped from 31 -> 28)
    expect(monthlyWindows.map((w) => w.startsAtIso)).toEqual([
      "2026-01-31T02:00:00.000Z",
      "2026-02-28T02:00:00.000Z",
    ]);

    const weeklyMonThu: SchedulableSleepFields = makeSchedule({
      recurrence: "weekly",
      days_of_week: [1, 4], // Mon, Thu
      assigned_start_minute: 60,
      duration_minutes: 180,
    });
    const weeklyWindows = computeOccurrenceWindowsInRange(
      weeklyMonThu,
      Date.parse("2026-12-06T00:00:00.000Z"), // Sunday
      Date.parse("2026-12-13T00:00:00.000Z")
    );
    // Mon Dec 7 and Thu Dec 10
    expect(weeklyWindows.map((w) => w.startsAtIso)).toEqual([
      "2026-12-07T01:00:00.000Z",
      "2026-12-10T01:00:00.000Z",
    ]);

    const oneTime: SchedulableSleepFields = makeSchedule({
      mode: "custom",
      recurrence: "one_time",
      one_time_start_at: "2026-12-08T04:30:00.000Z",
      duration_minutes: 90,
    });
    const oneTimeWindows = computeOccurrenceWindowsInRange(
      oneTime,
      Date.parse("2026-12-07T00:00:00.000Z"),
      Date.parse("2026-12-09T00:00:00.000Z")
    );
    expect(oneTimeWindows).toHaveLength(1);
    expect(oneTimeWindows[0]?.endsAtIso).toBe("2026-12-08T06:00:00.000Z");
  });

  it("staggers automatic schedules sequentially inside quiet hours respecting max_concurrent_sleeping = 1", () => {
    const nowMs = Date.parse("2026-12-06T12:00:00.000Z");
    const s1 = makeSchedule({
      id: "sched-a",
      name: "Service A",
      duration_minutes: 120,
      created_at: "2026-12-01T01:00:00.000Z",
    });
    const s2 = makeSchedule({
      id: "sched-b",
      name: "Service B",
      duration_minutes: 120,
      created_at: "2026-12-01T02:00:00.000Z",
    });
    const s3 = makeSchedule({
      id: "sched-c",
      name: "Service C",
      duration_minutes: 120,
      created_at: "2026-12-01T03:00:00.000Z",
    });

    const assignments = assignAutomaticSlots(
      [s1, s2, s3],
      {
        max_concurrent_sleeping: 1,
        quiet_hours_start_minute: 23 * 60, // 23:00
        quiet_hours_end_minute: 7 * 60, // 07:00 (8h span)
        default_timezone: "UTC",
      },
      nowMs
    );

    expect(assignments).toHaveLength(3);
    // 23:00 (1380), 01:00 (60), 03:00 (180) — zero overlap!
    expect(assignments.map((a) => a.assignedStartMinute)).toEqual([
      1380, 60, 180,
    ]);
    expect(assignments.every((a) => a.conflictWarning === null)).toBe(true);

    const updated = [s1, s2, s3].map((s, idx) => ({
      ...s,
      assigned_start_minute: assignments[idx].assignedStartMinute,
    }));
    const conflicts = detectScheduleConflicts(
      updated,
      1,
      nowMs,
      nowMs + 7 * 86400_000
    );
    expect(conflicts.warnings).toHaveLength(0);
  });

  it("detects overlapping custom schedules exceeding max_concurrent_sleeping and warns when quiet hours capacity overflows", () => {
    const nowMs = Date.parse("2026-12-06T00:00:00.000Z");
    const custom1 = makeSchedule({
      id: "custom-1",
      name: "Custom API 1",
      mode: "custom",
      preferred_start_minute: 60, // 01:00–05:00
      duration_minutes: 240,
    });
    const custom2 = makeSchedule({
      id: "custom-2",
      name: "Custom API 2",
      mode: "custom",
      preferred_start_minute: 180, // 03:00–07:00
      duration_minutes: 240,
    });

    const scan = detectScheduleConflicts(
      [custom1, custom2],
      1,
      nowMs,
      nowMs + 24 * 60 * 60 * 1000
    );
    expect(scan.warnings).toHaveLength(1);
    expect(scan.warnings[0]?.overlap_start).toBe("2026-12-06T03:00:00.000Z");
    expect(scan.warnings[0]?.overlap_end).toBe("2026-12-06T05:00:00.000Z");
    expect(scan.warnings[0]?.concurrent_count).toBe(2);

    // Adjacent back-to-back windows must NOT false-trigger conflict
    const adjacent = makeSchedule({
      id: "custom-adj",
      name: "Custom Adj",
      mode: "custom",
      preferred_start_minute: 300, // 05:00–07:00 right after custom1 ends at 05:00
      duration_minutes: 120,
    });
    const noConflictScan = detectScheduleConflicts(
      [custom1, adjacent],
      1,
      nowMs,
      nowMs + 24 * 60 * 60 * 1000
    );
    expect(noConflictScan.warnings).toHaveLength(0);
  });

  it("skips canceled occurrence keys when resolving next sleep window", () => {
    const schedule = makeSchedule({
      mode: "custom",
      preferred_start_minute: 60, // 01:00
      duration_minutes: 120,
    });
    const nowMs = Date.parse("2026-12-06T00:15:00.000Z");
    const first = getCurrentOrNextWindowForSchedule(schedule, nowMs);
    expect(first.nextWindow?.startsAtIso).toBe("2026-12-06T01:00:00.000Z");

    const canceled = new Set([first.nextWindow!.idempotencyKey]);
    const afterSkip = getCurrentOrNextWindowForSchedule(
      schedule,
      nowMs,
      canceled
    );
    expect(afterSkip.nextWindow?.startsAtIso).toBe("2026-12-07T01:00:00.000Z");
  });
});

describe("Scheduled Service Sleep — Lifecycle, State Machine, Aggregation & Analytics", () => {
  it("drives active -> sleeping -> warming_up -> active transitions and enforces concurrency limits at runtime", () => {
    const s1 = makeSchedule({
      id: "s1",
      name: "Primary API",
      mode: "custom",
      preferred_start_minute: 60, // 01:00–03:00
      duration_minutes: 120,
      warmup_grace_seconds: 180,
      monitor_ids: ["m1"],
    });
    const s2 = makeSchedule({
      id: "s2",
      name: "Secondary Worker",
      mode: "custom",
      preferred_start_minute: 60, // Also 01:00–03:00 (conflict with limit 1)
      duration_minutes: 120,
      monitor_ids: ["m2"],
    });

    // At 01:05 -> s1 enters sleep, s2 is skipped due to concurrency ceiling = 1
    const enterPlan = planLifecycleStep({
      schedules: [s1, s2],
      occurrences: [],
      maxConcurrentSleeping: 1,
      nowMs: Date.parse("2026-12-06T01:05:00.000Z"),
    });
    expect(enterPlan.actions.find((a) => a.scheduleId === "s1")?.type).toBe(
      "enter_sleep"
    );
    expect(enterPlan.actions.find((a) => a.scheduleId === "s2")?.type).toBe(
      "skip_conflict"
    );
    expect(enterPlan.sleepingMonitorIds.has("m1")).toBe(true);
    expect(enterPlan.sleepingMonitorIds.has("m2")).toBe(false);

    // At 03:00:30 -> s1 exits sleep into warming_up until 03:03:00
    const s1Sleeping = makeSchedule({
      ...s1,
      lifecycle_state: "sleeping",
      current_occurrence_id: "occ-1",
      next_resume_at: "2026-12-06T03:00:00.000Z",
    });
    const wakePlan = planLifecycleStep({
      schedules: [s1Sleeping],
      occurrences: [],
      maxConcurrentSleeping: 1,
      nowMs: Date.parse("2026-12-06T03:00:30.000Z"),
    });
    expect(wakePlan.actions[0]?.type).toBe("end_sleep_to_warmup");
    expect(wakePlan.actions[0]?.warmupUntilIso).toBe("2026-12-06T03:03:00.000Z");
    expect(wakePlan.warmingMonitorIds.has("m1")).toBe(true);
    expect(wakePlan.monitorsToWakeIds.has("m1")).toBe(true);

    // At 03:03:05 -> s1 completes warm-up -> active
    const s1Warming = makeSchedule({
      ...s1,
      lifecycle_state: "warming_up",
      current_occurrence_id: "occ-1",
      warmup_until: "2026-12-06T03:03:00.000Z",
    });
    const finishPlan = planLifecycleStep({
      schedules: [s1Warming],
      occurrences: [],
      maxConcurrentSleeping: 1,
      nowMs: Date.parse("2026-12-06T03:03:05.000Z"),
    });
    expect(finishPlan.actions[0]?.type).toBe("finish_warmup");
    expect(finishPlan.warmingMonitorIds.size).toBe(0);
  });

  it("never marks sleeping monitors as stale and preserves mixed project operational status", () => {
    const now = Date.parse("2026-12-06T04:00:00.000Z");

    // Sleeping monitor whose last check was 2 hours ago MUST be unknown + non-stale
    const sleepingView = getEffectiveMonitorStatus(
      {
        current_status: "operational",
        is_active: true,
        last_checked_at: "2026-12-06T02:00:00.000Z",
        interval_seconds: 60,
      },
      now,
      "sleeping"
    );
    expect(sleepingView.effectiveStatus).toBe("unknown");
    expect(sleepingView.isStale).toBe(false);

    // Awake Vercel frontend + Sleeping Render backend => project stays operational
    expect(
      aggregateProjectStatus([
        {
          is_active: true,
          effective_status: "operational",
          sleep_state: "none",
        },
        {
          is_active: true,
          effective_status: "unknown",
          sleep_state: "sleeping",
        },
      ])
    ).toBe("operational");

    // Project where every active monitor is sleeping => unknown (rendered as Scheduled Sleep)
    expect(
      aggregateProjectStatus([
        {
          is_active: true,
          effective_status: "unknown",
          sleep_state: "sleeping",
        },
      ])
    ).toBe("unknown");
  });

  it("excludes merged planned sleep periods from monitoring coverage denominators and surfaces plannedSleepMinutes", () => {
    const nowMs = Date.parse("2026-12-07T00:00:00.000Z");
    const createdAt = "2026-12-01T00:00:00.000Z";

    // Over 24h (1440m), service slept 6h (360m). Remaining active hours = 18h (1080 checks at 60s).
    // Include an overlapping occurrence slice to prove deduplication prevents double subtraction.
    const metrics = calculateWindowMetrics({
      window: "24h",
      checks: Array.from({ length: 1080 }, (_, idx) => ({
        outcome: "success" as const,
        response_time_ms: 120,
        completed_at: new Date(
          nowMs - (18 * 60 - idx) * 60_000
        ).toISOString(),
      })),
      intervalSeconds: 60,
      monitorCreatedAt: createdAt,
      plannedSleepIntervals: [
        {
          startAt: "2026-12-06T00:00:00.000Z",
          endAt: "2026-12-06T06:00:00.000Z",
        },
        {
          // Partial overlap should NOT double-count 02:00-04:00
          startAt: "2026-12-06T02:00:00.000Z",
          endAt: "2026-12-06T04:00:00.000Z",
        },
      ],
      nowMs,
    });

    expect(metrics.plannedSleepMinutes).toBe(360);
    expect(metrics.expectedChecks).toBe(1080);
    expect(metrics.coveragePercent).toBe(100);
    expect(metrics.availabilityPercent).toBe(100);
    expect(metrics.dataCompleteness).toBe("complete");
  });
});

describe("Render API Sleep Mode — Validation, API Client & Suspending/Resuming State Machine", () => {
  it("requires deployment_integration_id only when sleep_mode is render_api and preserves passive default", () => {
    const passive = serviceSleepScheduleInputSchema.safeParse({
      project_id: "22222222-2222-4222-8222-222222222222",
      name: "Default Passive",
      mode: "automatic",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 240,
      monitor_ids: ["33333333-3333-4333-8333-333333333333"],
    });
    expect(passive.success).toBe(true);
    if (passive.success) {
      expect(passive.data.sleep_mode).toBe("passive");
    }

    const renderMissingInt = serviceSleepScheduleInputSchema.safeParse({
      project_id: "22222222-2222-4222-8222-222222222222",
      sleep_mode: "render_api",
      deployment_integration_id: null,
      name: "Render Without Integration",
      mode: "automatic",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 240,
      monitor_ids: ["33333333-3333-4333-8333-333333333333"],
    });
    expect(renderMissingInt.success).toBe(false);

    const renderValid = serviceSleepScheduleInputSchema.safeParse({
      project_id: "22222222-2222-4222-8222-222222222222",
      sleep_mode: "render_api",
      deployment_integration_id: "11111111-1111-4111-8111-111111111111",
      name: "Render API Sleep",
      mode: "automatic",
      recurrence: "daily",
      timezone: "UTC",
      duration_minutes: 240,
      monitor_ids: ["33333333-3333-4333-8333-333333333333"],
    });
    expect(renderValid.success).toBe(true);
  });

  it("blocks non-Render integrations, non-Render domains, unrelated frontends, and cross-service monitor overlap", () => {
    const projectId = "22222222-2222-4222-8222-222222222222";
    const renderIntegration = {
      id: "11111111-1111-4111-8111-111111111111",
      project_id: projectId,
      provider: "render" as const,
      provider_project_id: "srv-abc123def",
      display_label: "Core API on Render",
      is_active: true,
    };

    // Valid Render backend monitor passes
    expect(
      validateRenderApiScheduleTargets({
        projectId,
        integration: renderIntegration,
        selectedMonitors: [
          {
            id: "mon-api",
            project_id: projectId,
            name: "Core API Health",
            type: "health",
            target_url: "https://core-api.onrender.com/health",
          },
        ],
      })
    ).toEqual({ ok: true });

    // Vercel integration rejected
    const vercelIntCheck = validateRenderApiScheduleTargets({
      projectId,
      integration: { ...renderIntegration, provider: "vercel" },
      selectedMonitors: [
        {
          id: "mon-api",
          project_id: projectId,
          name: "Core API",
          type: "backend",
          target_url: "https://api.example.com/health",
        },
      ],
    });
    expect(vercelIntCheck.ok).toBe(false);

    // Vercel frontend URL rejected under Render API schedule
    const vercelMonitorCheck = validateRenderApiScheduleTargets({
      projectId,
      integration: renderIntegration,
      selectedMonitors: [
        {
          id: "mon-web",
          project_id: projectId,
          name: "Web Frontend",
          type: "frontend",
          target_url: "https://portfolio.vercel.app/",
        },
      ],
    });
    expect(vercelMonitorCheck.ok).toBe(false);

    // Custom-domain frontend monitor rejected unless explicitly *.onrender.com
    const customFrontendCheck = validateRenderApiScheduleTargets({
      projectId,
      integration: renderIntegration,
      selectedMonitors: [
        {
          id: "mon-web",
          project_id: projectId,
          name: "Custom Frontend",
          type: "frontend",
          target_url: "https://app.example.com/",
        },
      ],
    });
    expect(customFrontendCheck.ok).toBe(false);

    // Overlapping monitor already owned by another Render service schedule rejected
    const overlapCheck = validateRenderApiScheduleTargets({
      projectId,
      integration: renderIntegration,
      selectedMonitors: [
        {
          id: "mon-api",
          project_id: projectId,
          name: "Core API",
          type: "backend",
          target_url: "https://core-api.onrender.com/health",
        },
      ],
      otherActiveRenderApiSchedules: [
        {
          id: "other-sched",
          deployment_integration_id: "99999999-9999-4999-8999-999999999999",
          monitor_ids: ["mon-api"],
        },
      ],
    });
    expect(overlapCheck.ok).toBe(false);
  });

  it("handles official Render API responses, 202 Accepted non-completion, 429 rate-limit headers, auth/404 errors, and backoff", async () => {
    const nowMs = 1_765_000_000_000;
    const rateHeaders = new Headers({
      "Ratelimit-Limit": "100",
      "Ratelimit-Remaining": "0",
      "Ratelimit-Reset": String(Math.floor((nowMs + 45_000) / 1000)),
    });
    const parsedLimit = parseRenderRateLimitHeaders(rateHeaders, nowMs);
    expect(parsedLimit.limit).toBe(100);
    expect(parsedLimit.remaining).toBe(0);
    expect(parsedLimit.retryAfterMs).toBeGreaterThanOrEqual(44_000);

    expect(
      computeProviderRetryDelayMs({
        attemptCount: 1,
        rateLimited: true,
        retryAfterMs: 45_000,
      })
    ).toBe(45_000);

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      expect(init?.headers).toMatchObject({
        Authorization: "Bearer rnd_secret_test",
      });
      if (url.endsWith("/suspend")) {
        return new Response(null, { status: 202 });
      }
      if (url.endsWith("/resume")) {
        return new Response(JSON.stringify({ message: "Too many requests" }), {
          status: 429,
          headers: { "Retry-After": "30" },
        });
      }
      if (url.endsWith("/services/srv-badauth")) {
        return new Response(JSON.stringify({ message: "Unauthorized" }), {
          status: 401,
        });
      }
      return new Response(
        JSON.stringify({
          id: "srv-abc123",
          name: "core-api",
          type: "web_service",
          suspended: "not_suspended",
          suspenders: [],
          serviceDetails: { plan: "free" },
        }),
        { status: 200 }
      );
    };

    const client = createRenderApiClient(mockFetch);

    // 202 Accepted sets accepted=true with service=null -> caller MUST verify via GET
    const suspendRes = await client.suspendService("srv-abc123", "rnd_secret_test");
    expect(suspendRes.ok).toBe(true);
    expect(suspendRes.httpStatus).toBe(202);
    expect(suspendRes.accepted).toBe(true);
    expect(suspendRes.service).toBeNull();

    // 429 classifies as retryable + rateLimited with parsed Retry-After
    const rateRes = await client.resumeService("srv-abc123", "rnd_secret_test");
    expect(rateRes.ok).toBe(false);
    expect(rateRes.httpStatus).toBe(429);
    expect(rateRes.retryable).toBe(true);
    expect(rateRes.rateLimited).toBe(true);
    expect(rateRes.retryAfterMs).toBe(30_000);

    // 401 classifies as non-retryable auth failure
    const authRes = await client.getService("srv-badauth", "rnd_secret_test");
    expect(authRes.ok).toBe(false);
    expect(authRes.retryable).toBe(false);
    expect(authRes.errorCode).toBe("render_auth_failed");

    // GET service inspects suspended & plan cleanly
    const getRes = await client.getService("srv-abc123", "rnd_secret_test");
    expect(getRes.ok).toBe(true);
    expect(getRes.service?.suspended).toBe("not_suspended");
    expect(getRes.service?.plan).toBe("free");
  });

  it("plans Render API schedules through suspending and resuming states and counts suspending toward concurrency limit", () => {
    const sRender = makeSchedule({
      id: "sched-render",
      name: "Render Backend API",
      sleep_mode: "render_api",
      deployment_integration_id: "11111111-1111-4111-8111-111111111111",
      mode: "custom",
      preferred_start_minute: 60, // 01:00–03:00
      duration_minutes: 120,
      monitor_ids: ["m-render"],
    });
    const sPassive = makeSchedule({
      id: "sched-passive",
      name: "Passive Worker",
      sleep_mode: "passive",
      mode: "custom",
      preferred_start_minute: 61,
      duration_minutes: 120,
      monitor_ids: ["m-passive"],
    });

    // Entry queues start_provider_suspend (does NOT jump directly to sleeping)
    // and blocks sPassive from violating maxConcurrentSleeping = 1
    const startPlan = planLifecycleStep({
      schedules: [sRender, sPassive],
      occurrences: [],
      maxConcurrentSleeping: 1,
      nowMs: Date.parse("2026-12-06T01:02:00.000Z"),
    });
    expect(startPlan.actions.find((a) => a.scheduleId === "sched-render")?.type).toBe(
      "start_provider_suspend"
    );
    expect(startPlan.actions.find((a) => a.scheduleId === "sched-passive")?.type).toBe(
      "skip_conflict"
    );
    expect(startPlan.suspendingMonitorIds.has("m-render")).toBe(true);
    expect(startPlan.sleepingMonitorIds.has("m-render")).toBe(false);

    // Exiting sleeping Render API schedule enters `resuming` rather than immediately warming_up
    const sleepingRender = makeSchedule({
      ...sRender,
      lifecycle_state: "sleeping",
      current_occurrence_id: "occ-r1",
      next_resume_at: "2026-12-06T03:00:00.000Z",
    });
    const endPlan = planLifecycleStep({
      schedules: [sleepingRender],
      occurrences: [],
      maxConcurrentSleeping: 1,
      nowMs: Date.parse("2026-12-06T03:00:15.000Z"),
    });
    expect(endPlan.actions[0]?.type).toBe("start_provider_resume");
    expect(endPlan.resumingMonitorIds.has("m-render")).toBe(true);
    expect(endPlan.warmingMonitorIds.has("m-render")).toBe(false);

    // Aborting a `suspending` schedule whose window ended transitions safely to abort_suspending -> resuming
    const lateSuspending = makeSchedule({
      ...sRender,
      lifecycle_state: "suspending",
      current_occurrence_id: "occ-r2",
      next_resume_at: "2026-12-06T03:00:00.000Z",
    });
    const abortPlan = planLifecycleStep({
      schedules: [lateSuspending],
      occurrences: [],
      maxConcurrentSleeping: 1,
      nowMs: Date.parse("2026-12-06T03:05:00.000Z"),
    });
    expect(abortPlan.actions[0]?.type).toBe("abort_suspending");
    expect(abortPlan.resumingMonitorIds.has("m-render")).toBe(true);

    // A `resuming` schedule STILL occupies its concurrency slot until Render confirms awake
    const resumingSchedule = makeSchedule({
      ...sRender,
      lifecycle_state: "resuming",
      current_occurrence_id: "occ-r1",
    });
    const resumingBlocksPeer = planLifecycleStep({
      schedules: [resumingSchedule, sPassive],
      occurrences: [],
      maxConcurrentSleeping: 1,
      nowMs: Date.parse("2026-12-06T01:05:00.000Z"),
    });
    expect(
      resumingBlocksPeer.actions.find((a) => a.scheduleId === "sched-passive")
        ?.type
    ).toBe("skip_conflict");
    expect(resumingBlocksPeer.resumingMonitorIds.has("m-render")).toBe(true);
  });

  it("rejects mixed service hostnames in one Render API schedule, cross-project srv ID reuse, and extended non-Render PaaS hosts", () => {
    const projectId = "22222222-2222-4222-8222-222222222222";
    const renderIntegration = {
      id: "11111111-1111-4111-8111-111111111111",
      project_id: projectId,
      provider: "render" as const,
      provider_project_id: "srv-abc123def",
      display_label: "Core API on Render",
      is_active: true,
    };

    // Mixed hosts in single Render API schedule -> rejected
    const multiHostCheck = validateRenderApiScheduleTargets({
      projectId,
      integration: renderIntegration,
      selectedMonitors: [
        {
          id: "mon-api",
          project_id: projectId,
          name: "API Service",
          type: "backend",
          target_url: "https://core-api.onrender.com/health",
        },
        {
          id: "mon-worker",
          project_id: projectId,
          name: "Worker Service",
          type: "backend",
          target_url: "https://worker-jobs.onrender.com/health",
        },
      ],
    });
    expect(multiHostCheck.ok).toBe(false);
    if (!multiHostCheck.ok) {
      expect(multiHostCheck.error).toMatch(/same service hostname/i);
    }

    // Extended non-Render PaaS suffix (.railway.app) rejected
    const railwayCheck = validateRenderApiScheduleTargets({
      projectId,
      integration: renderIntegration,
      selectedMonitors: [
        {
          id: "mon-rw",
          project_id: projectId,
          name: "Railway Backend",
          type: "backend",
          target_url: "https://api-prod.railway.app/health",
        },
      ],
    });
    expect(railwayCheck.ok).toBe(false);

    // Same Render service ID (`srv-abc123def`) already bound in another project/integration rejected
    const reuseCheck = validateRenderApiScheduleTargets({
      projectId,
      integration: renderIntegration,
      selectedMonitors: [
        {
          id: "mon-api",
          project_id: projectId,
          name: "Core API",
          type: "backend",
          target_url: "https://core-api.onrender.com/health",
        },
      ],
      otherActiveRenderApiSchedules: [
        {
          id: "other-sched",
          project_id: "99999999-9999-4999-8999-999999999999",
          deployment_integration_id: "77777777-7777-4777-8777-777777777777",
          provider_service_id: "srv-abc123def",
          monitor_ids: ["mon-other"],
        },
      ],
    });
    expect(reuseCheck.ok).toBe(false);
    if (!reuseCheck.ok) {
      expect(reuseCheck.error).toMatch(/already bound/i);
    }
  });
});
