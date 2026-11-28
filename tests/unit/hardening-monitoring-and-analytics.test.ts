import { describe, expect, it } from "vitest";
import {
  calculateWindowMetrics,
  classifyDataCompleteness,
  mapAnalyticsRpcRowToWindowMetrics,
} from "@/server/monitoring/analytics";
import { executeMonitorCheck } from "@/server/monitoring/check-executor";
import {
  executeAndPersistMonitorCheck,
  type AtomicCheckRpcResponse,
  type DueMonitorWithProject,
  type MonitorExecutionPorts,
} from "@/server/monitoring/runner";
import {
  evaluateMonitorTransition,
  hasMonitorTargetConfigChanged,
  isOutOfOrderCheck,
} from "@/server/monitoring/state-machine";
import { buildSanitizedPublicStatusPayload } from "@/server/repositories/pulsewatch-repository";
import type { MonitorRecord, ProjectRecord } from "@/types/database";

function createTestMonitor(overrides: Partial<DueMonitorWithProject> = {}): DueMonitorWithProject {
  return {
    id: "m-1",
    project_id: "p-1",
    name: "Core API",
    type: "backend",
    target_url: "https://api.example.com/health",
    http_method: "GET",
    expected_status_codes: [200],
    expected_body_text: null,
    interval_seconds: 60,
    timeout_ms: 5000,
    slow_threshold_ms: 2000,
    failure_threshold: 3,
    recovery_threshold: 2,
    is_active: true,
    is_public: true,
    config_version: 1,
    current_status: "operational",
    consecutive_failures: 0,
    consecutive_successes: 3,
    first_failure_at: null,
    last_checked_at: "2026-11-28T11:59:00.000Z",
    last_succeeded_at: "2026-11-28T11:59:00.000Z",
    last_response_time_ms: 150,
    last_http_status: 200,
    next_check_at: "2026-11-28T12:00:00.000Z",
    created_at: "2026-10-01T00:00:00.000Z",
    updated_at: "2026-11-28T11:59:00.000Z",
    projects: {
      name: "ForgeLAB",
      slug: "forgelab",
      archived_at: null,
    },
    ...overrides,
  };
}

/**
 * In-memory simulator mirroring the PostgreSQL row-locked `apply_monitor_check_atomic`
 * + `acquire_monitor_check_lease` RPCs to test concurrent overlapping checks,
 * out-of-order completions, repeated failures, recovery, and config_version guards.
 */
function createAtomicMonitorSimulator(initialMonitor: DueMonitorWithProject) {
  let state = { ...initialMonitor };
  let openIncidentCount = 0;
  let totalIncidentsCreated = 0;
  let totalIncidentsResolved = 0;
  const activeLeases = new Map<string, string>();
  const checkSlots = new Set<string>();

  const ports: MonitorExecutionPorts = {
    async acquireMonitorLease(monitorId, ownerRunId) {
      if (activeLeases.has(monitorId)) {
        return false;
      }
      activeLeases.set(monitorId, ownerRunId);
      return true;
    },

    async releaseMonitorLease(monitorId, ownerRunId) {
      if (activeLeases.get(monitorId) === ownerRunId) {
        activeLeases.delete(monitorId);
      }
    },

    async executeCheck() {
      return {
        startedAt: "2026-11-28T12:00:00.000Z",
        completedAt: "2026-11-28T12:00:01.000Z",
        outcome: "success",
        httpStatus: 200,
        responseTimeMs: 120,
        errorCode: null,
        errorSummary: null,
        redirectCount: 0,
      };
    },

    async applyCheckAtomic(params): Promise<AtomicCheckRpcResponse> {
      if (state.config_version !== params.expectedConfigVersion) {
        return {
          applied: false,
          reason: "config_version_mismatch",
          duplicate: false,
          stale_out_of_order: false,
          config_changed: true,
          next_status: state.current_status,
          incident_action: "none",
        };
      }

      const slotKey = `${params.monitorId}:${params.scheduledFor}`;
      if (checkSlots.has(slotKey)) {
        return {
          applied: false,
          reason: "duplicate_slot",
          duplicate: true,
          stale_out_of_order: false,
          config_changed: false,
          next_status: state.current_status,
          incident_action: "none",
        };
      }
      checkSlots.add(slotKey);

      if (isOutOfOrderCheck(state.last_checked_at, params.check.completedAt)) {
        return {
          applied: false,
          reason: "out_of_order_result",
          duplicate: false,
          stale_out_of_order: true,
          config_changed: false,
          next_status: state.current_status,
          incident_action: "none",
        };
      }

      const transition = evaluateMonitorTransition(
        {
          currentStatus: state.current_status,
          consecutiveFailures: state.consecutive_failures,
          consecutiveSuccesses: state.consecutive_successes,
          firstFailureAt: state.first_failure_at,
          failureThreshold: state.failure_threshold,
          recoveryThreshold: state.recovery_threshold,
          hasOpenIncident: openIncidentCount > 0,
        },
        params.check.outcome,
        params.check.completedAt
      );

      state = {
        ...state,
        current_status: transition.nextStatus,
        consecutive_failures: transition.consecutiveFailures,
        consecutive_successes: transition.consecutiveSuccesses,
        first_failure_at: transition.firstFailureAt,
        last_checked_at: params.check.completedAt,
      };

      if (transition.incidentAction === "open" && openIncidentCount === 0) {
        openIncidentCount = 1;
        totalIncidentsCreated += 1;
      } else if (transition.incidentAction === "resolve" && openIncidentCount > 0) {
        openIncidentCount = 0;
        totalIncidentsResolved += 1;
      }

      return {
        applied: true,
        reason: null,
        duplicate: false,
        stale_out_of_order: false,
        config_changed: false,
        next_status: transition.nextStatus,
        consecutive_failures: transition.consecutiveFailures,
        consecutive_successes: transition.consecutiveSuccesses,
        incident_action: transition.incidentAction,
      };
    },
  };

  return {
    ports,
    getState: () => state,
    bumpConfigVersion: () => {
      state = {
        ...state,
        config_version: state.config_version + 1,
        current_status: "unknown",
        consecutive_failures: 0,
        consecutive_successes: 0,
        first_failure_at: null,
        last_checked_at: null,
      };
    },
    getMetrics: () => ({
      openIncidentCount,
      totalIncidentsCreated,
      totalIncidentsResolved,
      activeLeaseCount: activeLeases.size,
    }),
  };
}

describe("Priority 1 — Concurrency, Per-Monitor Leases, Out-of-Order & Atomic Transitions", () => {
  it("prevents overlapping manual and scheduled checks on the same monitor and always releases the lease", async () => {
    const monitor = createTestMonitor();
    const sim = createAtomicMonitorSimulator(monitor);

    let releaseFirstCheck!: () => void;
    const firstCheckGate = new Promise<void>((resolve) => {
      releaseFirstCheck = resolve;
    });

    const slowPorts: MonitorExecutionPorts = {
      ...sim.ports,
      async executeCheck() {
        await firstCheckGate;
        return {
          startedAt: "2026-11-28T12:00:00.000Z",
          completedAt: "2026-11-28T12:00:02.000Z",
          outcome: "success",
          httpStatus: 200,
          responseTimeMs: 120,
          errorCode: null,
          errorSummary: null,
          redirectCount: 0,
        };
      },
    };

    // Start scheduled check (holds per-monitor lease)
    const scheduledPromise = executeAndPersistMonitorCheck({
      monitor,
      runId: "run-cron-1",
      scheduledFor: "2026-11-28T12:00:00.000Z",
      fallbackAlertEmail: null,
      ports: slowPorts,
    });

    // Wait one microtask so scheduled check acquires lease
    await Promise.resolve();

    // Concurrent manual check on the exact same monitor MUST skip due to active lease
    const manualResult = await executeAndPersistMonitorCheck({
      monitor,
      runId: "run-manual-1",
      scheduledFor: "2026-11-28T12:00:01.000Z",
      fallbackAlertEmail: null,
      ports: slowPorts,
    });

    expect(manualResult.skippedDueToLease).toBe(true);
    expect(manualResult.applied).toBe(false);

    // Finish first check and confirm lease is released cleanly
    releaseFirstCheck();
    const scheduledResult = await scheduledPromise;
    expect(scheduledResult.skippedDueToLease).toBe(false);
    expect(scheduledResult.applied).toBe(true);
    expect(sim.getMetrics().activeLeaseCount).toBe(0);
  });

  it("ignores out-of-order check completions and mid-flight config version changes", async () => {
    const monitor = createTestMonitor({
      last_checked_at: "2026-11-28T12:05:00.000Z",
      current_status: "operational",
    });
    const sim = createAtomicMonitorSimulator(monitor);

    // 1. Out-of-order stale failure (completed BEFORE last_checked_at) must NOT degrade monitor
    const outOfOrder = await executeAndPersistMonitorCheck({
      monitor,
      runId: "run-late",
      scheduledFor: "2026-11-28T12:04:00.000Z",
      fallbackAlertEmail: null,
      ports: {
        ...sim.ports,
        async executeCheck() {
          return {
            startedAt: "2026-11-28T12:04:00.000Z",
            completedAt: "2026-11-28T12:04:05.000Z",
            outcome: "failure",
            httpStatus: 500,
            responseTimeMs: 400,
            errorCode: "http_status_mismatch",
            errorSummary: "HTTP 500",
            redirectCount: 0,
          };
        },
      },
    });

    expect(outOfOrder.applied).toBe(false);
    expect(outOfOrder.staleOutOfOrder).toBe(true);
    expect(sim.getState().current_status).toBe("operational");

    // 2. Target config edited mid-flight -> config_version bumps -> stale in-flight failure rejected
    const configRace = await executeAndPersistMonitorCheck({
      monitor,
      runId: "run-inflight-old-config",
      scheduledFor: "2026-11-28T12:06:00.000Z",
      fallbackAlertEmail: null,
      ports: {
        ...sim.ports,
        async executeCheck() {
          // Owner edits target URL while check is in flight
          sim.bumpConfigVersion();
          return {
            startedAt: "2026-11-28T12:06:00.000Z",
            completedAt: "2026-11-28T12:06:02.000Z",
            outcome: "failure",
            httpStatus: 502,
            responseTimeMs: 250,
            errorCode: "http_status_mismatch",
            errorSummary: "Old endpoint 502",
            redirectCount: 0,
          };
        },
      },
    });

    expect(configRace.applied).toBe(false);
    expect(configRace.configChanged).toBe(true);
    expect(sim.getState().current_status).toBe("unknown");
  });

  it("handles repeated failures, duplicate slot suppression, and confirmed recovery atomically", async () => {
    const monitor = createTestMonitor({
      current_status: "operational",
      consecutive_failures: 0,
      consecutive_successes: 0,
      last_checked_at: "2026-11-28T11:59:00.000Z",
    });
    const sim = createAtomicMonitorSimulator(monitor);

    const runStep = (
      minute: number,
      outcome: "failure" | "timeout" | "success",
      slotMinute: number = minute
    ) => {
      const ts = `2026-11-28T12:${String(minute).padStart(2, "0")}:00.000Z`;
      const slot = `2026-11-28T12:${String(slotMinute).padStart(2, "0")}:00.000Z`;
      return executeAndPersistMonitorCheck({
        monitor: sim.getState(),
        runId: `run-${minute}-${slotMinute}`,
        scheduledFor: slot,
        fallbackAlertEmail: null,
        ports: {
          ...sim.ports,
          async executeCheck() {
            return {
              startedAt: ts,
              completedAt: ts,
              outcome,
              httpStatus: outcome === "success" ? 200 : 503,
              responseTimeMs: outcome === "success" ? 110 : 5000,
              errorCode: outcome === "success" ? null : "http_status_mismatch",
              errorSummary: outcome === "success" ? null : "HTTP 503",
              redirectCount: 0,
            };
          },
        },
      });
    };

    // Failure 1 & 2 -> degraded, no incident
    expect((await runStep(1, "failure")).nextStatus).toBe("degraded");
    expect((await runStep(2, "timeout")).nextStatus).toBe("degraded");
    expect(sim.getMetrics().totalIncidentsCreated).toBe(0);

    // Duplicate retry of slot 2 -> suppressed idempotently
    const dup = await runStep(2, "timeout", 2);
    expect(dup.duplicate).toBe(true);
    expect(sim.getMetrics().totalIncidentsCreated).toBe(0);

    // Failure 3 -> down, opens exactly 1 incident
    const f3 = await runStep(3, "failure");
    expect(f3.nextStatus).toBe("down");
    expect(f3.incidentAction).toBe("open");
    expect(sim.getMetrics().totalIncidentsCreated).toBe(1);

    // Failure 4 while down -> stays down, does NOT open duplicate incident
    const f4 = await runStep(4, "failure");
    expect(f4.nextStatus).toBe("down");
    expect(f4.incidentAction).toBe("none");
    expect(sim.getMetrics().totalIncidentsCreated).toBe(1);

    // Recovery: 1st success stays down; 2nd consecutive success resolves incident
    const s1 = await runStep(5, "success");
    expect(s1.nextStatus).toBe("down");
    expect(s1.incidentAction).toBe("none");

    const s2 = await runStep(6, "success");
    expect(s2.nextStatus).toBe("operational");
    expect(s2.incidentAction).toBe("resolve");
    expect(sim.getMetrics().openIncidentCount).toBe(0);
    expect(sim.getMetrics().totalIncidentsResolved).toBe(1);
  });
});

describe("Priority 2 — Large-Dataset Analytics Accuracy & Public Coverage", () => {
  it("accurately aggregates datasets exceeding 500, 5,000, and 10,000 records with zero truncation", () => {
    const nowMs = Date.parse("2026-11-28T12:00:00.000Z");
    const createdAt = "2026-10-01T00:00:00.000Z";
    const totalRecords = 12_000;

    // Generate 12,000 checks spaced every 3 minutes across ~25 days (well inside 30d window).
    // Place failures specifically in older slices (indices >= 500, >= 5000, and >= 10000)
    // that previously would have been silently truncated by hardcoded query limits!
    const checks: Array<{
      outcome: "success" | "slow" | "failure" | "timeout";
      response_time_ms: number | null;
      completed_at: string;
    }> = [];

    let expectedSuccess = 0;
    let expectedSlow = 0;
    let expectedFailed = 0;

    for (let i = 0; i < totalRecords; i += 1) {
      const ts = new Date(nowMs - i * 3 * 60 * 1000).toISOString();
      let outcome: "success" | "slow" | "failure" | "timeout" = "success";
      let latency: number | null = 100;

      // Failures injected specifically past 500, past 5,000, and past 10,000 rows
      if (i >= 10_500 && i < 11_000) {
        outcome = "failure";
        latency = 500;
        expectedFailed += 1;
      } else if (i >= 5_500 && i < 5_800) {
        outcome = "timeout";
        latency = 10_000;
        expectedFailed += 1;
      } else if (i >= 600 && i < 700) {
        outcome = "slow";
        latency = 2_500;
        expectedSlow += 1;
      } else {
        expectedSuccess += 1;
      }

      checks.push({
        outcome,
        response_time_ms: latency,
        completed_at: ts,
      });
    }

    const metrics30d = calculateWindowMetrics({
      window: "30d",
      checks,
      intervalSeconds: 180, // 3 min interval -> 14,400 expected checks in 30d
      monitorCreatedAt: createdAt,
      nowMs,
    });

    expect(metrics30d.totalChecks).toBe(12_000);
    expect(metrics30d.successfulChecks).toBe(expectedSuccess);
    expect(metrics30d.slowChecks).toBe(expectedSlow);
    expect(metrics30d.failedChecks).toBe(expectedFailed); // 800 failures (500 beyond 10k + 300 beyond 5k)
    // Availability = (12000 - 800) / 12000 = 93.33% (NOT inflated by truncating rows > 10,000)
    expect(metrics30d.availabilityPercent).toBe(93.33);
    expect(metrics30d.expectedChecks).toBe(14_400);
    expect(metrics30d.coveragePercent).toBe(83.33);
    expect(metrics30d.dataCompleteness).toBe("complete");
    expect(metrics30d.isTrustworthy).toBe(true);
    expect(metrics30d.minResponseTimeMs).toBe(100);
    expect(metrics30d.maxResponseTimeMs).toBe(10_000);

    // 24h window contains 481 checks (0..480 * 3 min = 1440 min)
    const metrics24h = calculateWindowMetrics({
      window: "24h",
      checks,
      intervalSeconds: 180,
      monitorCreatedAt: createdAt,
      nowMs,
    });
    expect(metrics24h.totalChecks).toBe(481);
    expect(metrics24h.availabilityPercent).toBe(100);
    expect(metrics24h.coveragePercent).toBe(100);
    expect(metrics24h.dataCompleteness).toBe("complete");

    // 7d window includes the slow checks at index 600..699 (past old 500-row limit!)
    const metrics7d = calculateWindowMetrics({
      window: "7d",
      checks,
      intervalSeconds: 180,
      monitorCreatedAt: createdAt,
      nowMs,
    });
    expect(metrics7d.totalChecks).toBe(3_361);
    expect(metrics7d.slowChecks).toBe(100);
    expect(metrics7d.dataCompleteness).toBe("complete");
  });

  it("maps PostgreSQL 43,200-check 30d RPC rows accurately and flags insufficient coverage honestly", () => {
    const fullRow = mapAnalyticsRpcRowToWindowMetrics({
      monitor_id: "m-1",
      window_key: "30d",
      total_checks: 43200,
      successful_checks: 43000,
      slow_checks: 100,
      failed_checks: 100,
      expected_checks: 43200,
      availability_percent: "99.77",
      coverage_percent: "100.00",
      average_response_time_ms: 184,
      latest_response_time_ms: 140,
      min_response_time_ms: 42,
      max_response_time_ms: 3420,
    });

    expect(fullRow.totalChecks).toBe(43200);
    expect(fullRow.availabilityPercent).toBe(99.77);
    expect(fullRow.coveragePercent).toBe(100);
    expect(fullRow.dataCompleteness).toBe("complete");
    expect(fullRow.isTrustworthy).toBe(true);

    // Incomplete coverage: only 10 checks out of 1,440 expected -> MUST NOT be complete
    expect(classifyDataCompleteness(0, null)).toBe("insufficient");
    expect(classifyDataCompleteness(10, 0.69)).toBe("insufficient");
    expect(classifyDataCompleteness(600, 41.67)).toBe("partial");
    expect(classifyDataCompleteness(1200, 83.33)).toBe("complete");

    // Public status API uses complete PostgreSQL-aggregated metrics when provided
    const nowMs = Date.parse("2026-11-28T12:00:00.000Z");
    const project: ProjectRecord = {
      id: "p-1",
      name: "ForgeLAB",
      slug: "forgelab",
      description: null,
      is_public: true,
      sort_order: 0,
      created_at: "2026-10-01T00:00:00.000Z",
      updated_at: "2026-11-28T00:00:00.000Z",
      archived_at: null,
    };
    const monitor: MonitorRecord = createTestMonitor();

    const metricsMap = new Map([
      [
        monitor.id,
        {
          "24h": { ...fullRow, window: "24h" as const, availabilityPercent: 99.93, coveragePercent: 99.5 },
          "7d": { ...fullRow, window: "7d" as const },
          "30d": fullRow,
        },
      ],
    ]);

    const publicPayload = buildSanitizedPublicStatusPayload({
      projects: [project],
      monitors: [monitor],
      metricsByMonitor: metricsMap,
      nowMs,
    });

    expect(publicPayload.projects[0].uptime30dPercent).toBe(99.77);
    expect(publicPayload.projects[0].coverage30dPercent).toBe(100);
    expect(publicPayload.projects[0].coverage24hPercent).toBe(99.5);
    expect(publicPayload.projects[0].dataCompleteness).toBe("complete");
  });
});

describe("Priority 5 — Strict Overall Deadline & Target Configuration Reconfiguration", () => {
  it("aborts hanging DNS lookups strictly within the configured overall wall-clock deadline", async () => {
    const start = Date.now();
    const result = await executeMonitorCheck(
      {
        targetUrl: "https://slow-dns.example.com/health",
        httpMethod: "GET",
        expectedStatusCodes: [200],
        expectedBodyText: null,
        timeoutMs: 120,
        slowThresholdMs: 500,
      },
      {
        dnsLookupFn: () =>
          new Promise((resolve) => {
            setTimeout(() => resolve([{ address: "93.184.216.34", family: 4 }]), 2000);
          }),
      }
    );
    const elapsed = Date.now() - start;

    expect(result.outcome).toBe("timeout");
    expect(result.errorCode).toBe("timeout");
    expect(elapsed).toBeLessThan(800);
  });

  it("aborts slow-drip multi-hop redirects strictly at the overall wall-clock deadline", async () => {
    const start = Date.now();
    const result = await executeMonitorCheck(
      {
        targetUrl: "https://redirect.example.com/hop1",
        httpMethod: "GET",
        expectedStatusCodes: [200],
        expectedBodyText: null,
        timeoutMs: 150,
        slowThresholdMs: 500,
      },
      {
        dnsLookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
        hopExecutor: () =>
          new Promise((resolve) => {
            setTimeout(
              () =>
                resolve({
                  statusCode: 302,
                  locationHeader: "https://redirect.example.com/hop2",
                  bodyText: "",
                }),
              100
            );
          }),
      }
    );
    const elapsed = Date.now() - start;

    expect(result.outcome).toBe("timeout");
    expect(result.errorCode).toBe("timeout");
    expect(elapsed).toBeLessThan(800);
  });

  it("detects target check configuration changes accurately without false triggers on metadata edits", () => {
    const base = {
      target_url: "https://api.example.com/health",
      http_method: "GET",
      expected_status_codes: [200, 204],
      expected_body_text: "ok",
    };

    // Reordered identical status codes or whitespace -> no change
    expect(
      hasMonitorTargetConfigChanged(base, {
        ...base,
        expected_status_codes: [204, 200],
      })
    ).toBe(false);

    // Target URL change -> must reset
    expect(
      hasMonitorTargetConfigChanged(base, {
        ...base,
        target_url: "https://api-v2.example.com/health",
      })
    ).toBe(true);

    // Method change -> must reset
    expect(
      hasMonitorTargetConfigChanged(base, {
        ...base,
        http_method: "HEAD",
      })
    ).toBe(true);

    // Expected status codes change -> must reset
    expect(
      hasMonitorTargetConfigChanged(base, {
        ...base,
        expected_status_codes: [200],
      })
    ).toBe(true);

    // Expected body assertion change -> must reset
    expect(
      hasMonitorTargetConfigChanged(base, {
        ...base,
        expected_body_text: "healthy",
      })
    ).toBe(true);
  });
});
