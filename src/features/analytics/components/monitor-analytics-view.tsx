"use client";

import * as React from "react";
import { motion } from "motion/react";
import { CONSOLE_EASE } from "@/components/shared/console-motion";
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
  const [referenceNowMs] = React.useState<number>(() => Date.now());

  const metrics = metricsByWindow[selectedWindow];

  const filteredChecks = React.useMemo(() => {
    const cutoff =
      referenceNowMs - ANALYTICS_WINDOWS[selectedWindow].hours * 60 * 60 * 1000;
    return recentChecks.filter((c) => Date.parse(c.completed_at) >= cutoff);
  }, [recentChecks, referenceNowMs, selectedWindow]);

  const coverageBarWidth =
    metrics.coveragePercent !== null && metrics.coveragePercent !== undefined
      ? Math.min(100, Math.max(0, metrics.coveragePercent))
      : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold tracking-tight text-foreground">
            Availability &amp; Response Time
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Calculated strictly from persisted monitoring checks (UTC).
          </p>
        </div>

        <div
          className="inline-flex items-center gap-1 rounded-lg border border-border bg-card p-1 self-start"
          role="tablist"
          aria-label="Analytics time window"
        >
          {WINDOW_KEYS.map((key) => {
            const active = selectedWindow === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSelectedWindow(key)}
                className={`relative rounded-md px-3.5 py-1.5 text-xs font-mono font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? "text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {active ? (
                  <motion.span
                    layoutId="analytics-window-tab"
                    transition={{
                      type: "spring",
                      stiffness: 460,
                      damping: 34,
                    }}
                    className="absolute inset-0 rounded-md bg-primary"
                    aria-hidden="true"
                  />
                ) : null}
                <span className="relative z-10">{key}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Unified 4-Column Hairline-Divided Telemetry Band */}
      <div className="rounded-xl border border-border bg-card grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-border overflow-hidden">
        <div className="p-5 border-r lg:border-r-0 border-border">
          <p className="text-xs font-medium text-muted-foreground">
            Availability ({selectedWindow})
          </p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-foreground">
            {formatPercent(metrics.availabilityPercent)}
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground font-mono tabular-nums">
            {metrics.successfulChecks + metrics.slowChecks}/{metrics.totalChecks}{" "}
            checks passed
          </p>
          {!metrics.isTrustworthy ? (
            <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
              Low coverage — sample not yet representative
            </p>
          ) : null}
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-muted-foreground">
            Monitoring Coverage
          </p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-foreground">
            {formatPercent(metrics.coveragePercent)}
          </p>
          <div className="mt-2 h-1.5 w-full rounded-full bg-muted overflow-hidden">
            <motion.div
              initial={false}
              animate={{ width: `${coverageBarWidth}%` }}
              transition={{ duration: 0.35, ease: CONSOLE_EASE }}
              className="h-full rounded-full bg-accent"
            />
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground font-mono tabular-nums">
            {metrics.totalChecks} of ~{metrics.expectedChecks} expected ·{" "}
            <span className="capitalize">{metrics.dataCompleteness}</span>
          </p>
          {(metrics.plannedSleepMinutes ?? 0) > 0 ? (
            <p className="mt-1 text-[11px] text-indigo-600 dark:text-indigo-400 font-mono tabular-nums">
              Excludes{" "}
              {Math.round(((metrics.plannedSleepMinutes ?? 0) / 60) * 10) / 10}h
              ({metrics.plannedSleepMinutes}m) planned sleep
            </p>
          ) : null}
        </div>

        <div className="p-5 border-r lg:border-r-0 border-border">
          <p className="text-xs font-medium text-muted-foreground">
            Average Latency
          </p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-accent">
            {formatLatency(metrics.averageResponseTimeMs)}
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground font-mono tabular-nums">
            Min {formatLatency(metrics.minResponseTimeMs)} · Max{" "}
            {formatLatency(metrics.maxResponseTimeMs)}
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-muted-foreground">
            Latest Response
          </p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-foreground">
            {formatLatency(metrics.latestResponseTimeMs)}
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground font-mono tabular-nums">
            {metrics.slowChecks} slow · {metrics.failedChecks} failed
          </p>
        </div>
      </div>

      {/* Response Time Chart */}
      <div className="console-panel rounded-xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
          <div>
            <h3 className="font-display text-base font-semibold text-foreground">
              Response Time Telemetry ({ANALYTICS_WINDOWS[selectedWindow].label}
              )
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Hover chart points or check segments for exact latency &amp; HTTP
              status
            </p>
          </div>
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
      <div className="console-panel rounded-xl overflow-hidden">
        <div className="border-b border-border px-5 py-4 flex items-center justify-between bg-card-elevated/60">
          <h3 className="font-display text-sm font-semibold text-foreground">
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
                  <th className="px-4 py-2.5 font-medium text-right">
                    Latency
                  </th>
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
                        : "text-rose-600 dark:text-rose-400";
                  return (
                    <tr
                      key={check.id}
                      className="hover:bg-muted/45 transition-colors"
                    >
                      <td className="px-5 py-3 font-mono tabular-nums text-foreground whitespace-nowrap">
                        <LocalTimestamp iso={check.completed_at} mode="full" />
                      </td>
                      <td
                        className={`px-4 py-3 font-medium capitalize whitespace-nowrap ${outcomeColor}`}
                      >
                        {check.outcome}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-right text-foreground">
                        {check.http_status ?? "—"}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-right text-foreground">
                        {formatLatency(check.response_time_ms)}
                      </td>
                      <td className="px-5 py-3 text-muted-foreground max-w-md truncate">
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
