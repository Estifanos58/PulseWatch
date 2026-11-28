"use client";

import * as React from "react";
import { LocalTimestamp } from "@/components/shared/local-timestamp";
import { LatencyChart } from "@/features/analytics/components/latency-chart";
import {
  ANALYTICS_WINDOWS,
  type AnalyticsWindowKey,
} from "@/lib/constants/monitoring";
import { formatLatency, formatPercent } from "@/lib/formatting";
import type { MonitorCheckRecord } from "@/types/database";
import type { WindowMetrics } from "@/types/domain";

interface MonitorAnalyticsViewProps {
  metricsByWindow: Record<AnalyticsWindowKey, WindowMetrics>;
  recentChecks: MonitorCheckRecord[];
  slowThresholdMs: number;
}

const WINDOW_KEYS: AnalyticsWindowKey[] = ["24h", "7d", "30d"];

export function MonitorAnalyticsView({
  metricsByWindow,
  recentChecks,
  slowThresholdMs,
}: MonitorAnalyticsViewProps) {
  const [selectedWindow, setSelectedWindow] =
    React.useState<AnalyticsWindowKey>("24h");

  const metrics = metricsByWindow[selectedWindow];

  const filteredChecks = React.useMemo(() => {
    const cutoff =
      Date.now() - ANALYTICS_WINDOWS[selectedWindow].hours * 60 * 60 * 1000;
    return recentChecks.filter((c) => Date.parse(c.completed_at) >= cutoff);
  }, [recentChecks, selectedWindow]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-semibold text-foreground">
            Availability & Response Time
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Calculated strictly from persisted monitoring checks (UTC).
          </p>
        </div>

        <div
          className="inline-flex items-center gap-1 rounded-md border border-border bg-card p-1 self-start"
          role="tablist"
          aria-label="Analytics time window"
        >
          {WINDOW_KEYS.map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={selectedWindow === key}
              onClick={() => setSelectedWindow(key)}
              className={`rounded px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                selectedWindow === key
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {key}
            </button>
          ))}
        </div>
      </div>

      {/* Metrics Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">Availability ({selectedWindow})</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-foreground">
            {formatPercent(metrics.availabilityPercent)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground font-mono tabular-nums">
            {metrics.successfulChecks + metrics.slowChecks}/{metrics.totalChecks} checks passed
          </p>
        </div>

        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">Monitoring Coverage</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-foreground">
            {formatPercent(metrics.coveragePercent)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground font-mono tabular-nums">
            {metrics.totalChecks} of ~{metrics.expectedChecks} expected
          </p>
        </div>

        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">Average Latency</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-foreground">
            {formatLatency(metrics.averageResponseTimeMs)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground font-mono tabular-nums">
            Min {formatLatency(metrics.minResponseTimeMs)} · Max{" "}
            {formatLatency(metrics.maxResponseTimeMs)}
          </p>
        </div>

        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">Latest Response</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-foreground">
            {formatLatency(metrics.latestResponseTimeMs)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground font-mono tabular-nums">
            {metrics.slowChecks} slow · {metrics.failedChecks} failed
          </p>
        </div>
      </div>

      {/* Response Time Chart */}
      <div className="rounded-lg border border-border bg-card p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-medium text-foreground">
            Response Time Trend ({ANALYTICS_WINDOWS[selectedWindow].label})
          </h3>
          <span className="text-xs text-muted-foreground font-mono tabular-nums">
            {filteredChecks.length} data points
          </span>
        </div>
        <LatencyChart
          checks={filteredChecks}
          slowThresholdMs={slowThresholdMs}
        />
      </div>

      {/* Recent Check History Table */}
      <div className="rounded-lg border border-border bg-card overflow-hidden">
        <div className="border-b border-border px-5 py-3.5 flex items-center justify-between">
          <h3 className="text-sm font-medium text-foreground">
            Recent Check History
          </h3>
          <span className="text-xs text-muted-foreground font-mono tabular-nums">
            Showing latest {Math.min(50, filteredChecks.length)} checks
          </span>
        </div>

        {filteredChecks.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">
            No checks recorded in this window. Use &ldquo;Run Check&rdquo; above
            or wait for the scheduled 1-minute monitor cycle.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="px-5 py-2.5 font-medium">Completed</th>
                  <th className="px-4 py-2.5 font-medium">Outcome</th>
                  <th className="px-4 py-2.5 font-medium text-right">HTTP</th>
                  <th className="px-4 py-2.5 font-medium text-right">Latency</th>
                  <th className="px-5 py-2.5 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredChecks.slice(0, 50).map((check) => {
                  const outcomeColor =
                    check.outcome === "success"
                      ? "text-emerald-600 dark:text-emerald-400"
                      : check.outcome === "slow"
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-red-600 dark:text-red-400";
                  return (
                    <tr
                      key={check.id}
                      className="hover:bg-muted/40 transition-colors"
                    >
                      <td className="px-5 py-2.5 font-mono tabular-nums text-foreground whitespace-nowrap">
                        <LocalTimestamp iso={check.completed_at} mode="full" />
                      </td>
                      <td
                        className={`px-4 py-2.5 font-medium capitalize whitespace-nowrap ${outcomeColor}`}
                      >
                        {check.outcome}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-right text-foreground">
                        {check.http_status ?? "—"}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-right text-foreground">
                        {formatLatency(check.response_time_ms)}
                      </td>
                      <td className="px-5 py-2.5 text-muted-foreground max-w-md truncate">
                        {check.error_summary ??
                          (check.outcome === "slow"
                            ? `Exceeded ${slowThresholdMs} ms slow threshold`
                            : "Passed configured checks")}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
