import { describe, expect, it } from "vitest";
import {
  aggregateOverallStatus,
  aggregateProjectStatus,
  aggregateStatuses,
} from "@/server/monitoring/aggregation";
import {
  classifyCheckOutcome,
  evaluateMonitorTransition,
  getEffectiveMonitorStatus,
  isMonitorStale,
  type MonitorStateSnapshot,
} from "@/server/monitoring/state-machine";

describe("Monitoring State Machine (MASTER_PLAN §5)", () => {
  const baseSnapshot: MonitorStateSnapshot = {
    currentStatus: "unknown",
    consecutiveFailures: 0,
    consecutiveSuccesses: 0,
    firstFailureAt: null,
    failureThreshold: 3,
    recoveryThreshold: 2,
    hasOpenIncident: false,
  };

  it("classifies success, slow, failure, and timeout outcomes accurately", () => {
    expect(
      classifyCheckOutcome({
        ok: true,
        timedOut: false,
        responseTimeMs: 320,
        slowThresholdMs: 2000,
      })
    ).toBe("success");

    expect(
      classifyCheckOutcome({
        ok: true,
        timedOut: false,
        responseTimeMs: 2450,
        slowThresholdMs: 2000,
      })
    ).toBe("slow");

    expect(
      classifyCheckOutcome({
        ok: false,
        timedOut: false,
        responseTimeMs: 500,
        slowThresholdMs: 2000,
      })
    ).toBe("failure");

    expect(
      classifyCheckOutcome({
        ok: false,
        timedOut: true,
        responseTimeMs: 10000,
        slowThresholdMs: 2000,
      })
    ).toBe("timeout");
  });

  it("transitions new monitor to operational on fast success and degraded on slow success", () => {
    const fast = evaluateMonitorTransition(
      baseSnapshot,
      "success",
      "2026-11-28T00:01:00.000Z"
    );
    expect(fast.nextStatus).toBe("operational");
    expect(fast.consecutiveFailures).toBe(0);
    expect(fast.consecutiveSuccesses).toBe(1);
    expect(fast.incidentAction).toBe("none");

    const slow = evaluateMonitorTransition(
      baseSnapshot,
      "slow",
      "2026-11-28T00:01:00.000Z"
    );
    expect(slow.nextStatus).toBe("degraded");
    expect(slow.consecutiveFailures).toBe(0);
    expect(slow.incidentAction).toBe("none");
  });

  it("requires 3 consecutive failures to confirm down and sets incident startedAt to the first failure", () => {
    const t1 = "2026-11-28T01:00:00.000Z";
    const t2 = "2026-11-28T01:01:00.000Z";
    const t3 = "2026-11-28T01:02:00.000Z";
    const t4 = "2026-11-28T01:03:00.000Z";

    // Failure 1 -> degraded, no incident
    const r1 = evaluateMonitorTransition(
      { ...baseSnapshot, currentStatus: "operational" },
      "failure",
      t1
    );
    expect(r1.nextStatus).toBe("degraded");
    expect(r1.consecutiveFailures).toBe(1);
    expect(r1.firstFailureAt).toBe(t1);
    expect(r1.incidentAction).toBe("none");

    // Failure 2 -> degraded, no incident
    const r2 = evaluateMonitorTransition(
      {
        ...baseSnapshot,
        currentStatus: r1.nextStatus,
        consecutiveFailures: r1.consecutiveFailures,
        firstFailureAt: r1.firstFailureAt,
      },
      "timeout",
      t2
    );
    expect(r2.nextStatus).toBe("degraded");
    expect(r2.consecutiveFailures).toBe(2);
    expect(r2.firstFailureAt).toBe(t1);
    expect(r2.incidentAction).toBe("none");

    // Failure 3 -> down, open ONE incident with startedAt = t1
    const r3 = evaluateMonitorTransition(
      {
        ...baseSnapshot,
        currentStatus: r2.nextStatus,
        consecutiveFailures: r2.consecutiveFailures,
        firstFailureAt: r2.firstFailureAt,
      },
      "failure",
      t3
    );
    expect(r3.nextStatus).toBe("down");
    expect(r3.consecutiveFailures).toBe(3);
    expect(r3.incidentAction).toBe("open");
    expect(r3.incidentStartedAt).toBe(t1);

    // Failure 4 while already down -> stays down, MUST NOT open duplicate incident
    const r4 = evaluateMonitorTransition(
      {
        ...baseSnapshot,
        currentStatus: "down",
        consecutiveFailures: 3,
        firstFailureAt: t1,
        hasOpenIncident: true,
      },
      "failure",
      t4
    );
    expect(r4.nextStatus).toBe("down");
    expect(r4.consecutiveFailures).toBe(4);
    expect(r4.incidentAction).toBe("none");
  });

  it("requires 2 consecutive successes to resolve an open incident and supports degraded recovery", () => {
    const downState: MonitorStateSnapshot = {
      currentStatus: "down",
      consecutiveFailures: 3,
      consecutiveSuccesses: 0,
      firstFailureAt: "2026-11-28T01:00:00.000Z",
      failureThreshold: 3,
      recoveryThreshold: 2,
      hasOpenIncident: true,
    };

    // 1st success -> remains down, incident still open
    const s1 = evaluateMonitorTransition(
      downState,
      "success",
      "2026-11-28T01:05:00.000Z"
    );
    expect(s1.nextStatus).toBe("down");
    expect(s1.consecutiveSuccesses).toBe(1);
    expect(s1.consecutiveFailures).toBe(0);
    expect(s1.incidentAction).toBe("none");

    // 2nd consecutive fast success -> resolves incident -> operational
    const s2 = evaluateMonitorTransition(
      {
        ...downState,
        consecutiveFailures: s1.consecutiveFailures,
        consecutiveSuccesses: s1.consecutiveSuccesses,
        firstFailureAt: s1.firstFailureAt,
      },
      "success",
      "2026-11-28T01:06:00.000Z"
    );
    expect(s2.nextStatus).toBe("operational");
    expect(s2.incidentAction).toBe("resolve");

    // 2nd consecutive slow success -> resolves incident -> degraded
    const s2Slow = evaluateMonitorTransition(
      {
        ...downState,
        consecutiveFailures: s1.consecutiveFailures,
        consecutiveSuccesses: s1.consecutiveSuccesses,
        firstFailureAt: s1.firstFailureAt,
      },
      "slow",
      "2026-11-28T01:06:00.000Z"
    );
    expect(s2Slow.nextStatus).toBe("degraded");
    expect(s2Slow.incidentAction).toBe("resolve");
  });

  it("marks monitors stale after 3 × interval_seconds and never reports stale monitors as operational", () => {
    const now = Date.parse("2026-11-28T12:00:00.000Z");

    // 179 seconds old with 60s interval -> fresh
    expect(
      isMonitorStale("2026-11-28T11:57:01.000Z", 60, now)
    ).toBe(false);

    // 181 seconds old with 60s interval -> stale
    expect(
      isMonitorStale("2026-11-28T11:56:59.000Z", 60, now)
    ).toBe(true);

    // Missing check -> stale
    expect(isMonitorStale(null, 60, now)).toBe(true);

    const staleEffective = getEffectiveMonitorStatus(
      {
        current_status: "operational",
        is_active: true,
        last_checked_at: "2026-11-28T11:50:00.000Z",
        interval_seconds: 60,
      },
      now
    );
    expect(staleEffective.isStale).toBe(true);
    expect(staleEffective.effectiveStatus).toBe("unknown");
  });

  it("aggregates project and overall statuses conservatively", () => {
    expect(aggregateStatuses([])).toBe("unknown");
    expect(aggregateStatuses(["unknown", "unknown"])).toBe("unknown");
    expect(aggregateStatuses(["operational", "operational"])).toBe("operational");
    expect(aggregateStatuses(["operational", "unknown"])).toBe("degraded");
    expect(aggregateStatuses(["operational", "degraded"])).toBe("degraded");
    expect(aggregateStatuses(["operational", "degraded", "down"])).toBe("down");

    expect(
      aggregateProjectStatus([
        { is_active: true, effective_status: "operational" },
        { is_active: false, effective_status: "down" }, // paused ignored
      ])
    ).toBe("operational");

    expect(aggregateOverallStatus(["operational", "down"])).toBe("down");
  });
});
