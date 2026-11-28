"use client";

import * as React from "react";
import Link from "next/link";
import { motion } from "motion/react";
import {
  AlertOctagon,
  ArrowRight,
  Clock,
  Plus,
  Search,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ConsoleStagger,
  ConsoleStaggerItem,
} from "@/components/shared/console-motion";
import { LocalTimestamp } from "@/components/shared/local-timestamp";
import { StatusIndicator } from "@/components/shared/status-indicator";
import { ProjectFormDialog } from "@/features/projects/components/project-form-dialog";
import type { MonitorStatus } from "@/lib/constants/monitoring";
import {
  formatDurationMs,
  formatIncidentDuration,
  formatLatency,
  formatMonitorType,
} from "@/lib/formatting";
import type { DashboardSummary } from "@/types/domain";

interface OverviewWorkspaceProps {
  summary: DashboardSummary;
}

type StatusFilter = "all" | MonitorStatus;

const FILTER_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "down", label: "Down" },
  { value: "degraded", label: "Degraded" },
  { value: "unknown", label: "Unknown" },
  { value: "operational", label: "Operational" },
];

export function OverviewWorkspace({ summary }: OverviewWorkspaceProps) {
  const [searchQuery, setSearchQuery] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>("all");

  const filteredProjects = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return summary.projects.filter((project) => {
      if (
        statusFilter !== "all" &&
        project.aggregated_status !== statusFilter
      ) {
        return false;
      }
      if (!q) return true;
      const matchesProject =
        project.name.toLowerCase().includes(q) ||
        project.slug.toLowerCase().includes(q);
      const matchesMonitor = project.monitors.some(
        (m) =>
          m.name.toLowerCase().includes(q) ||
          m.display_target.toLowerCase().includes(q)
      );
      return matchesProject || matchesMonitor;
    });
  }, [summary.projects, searchQuery, statusFilter]);

  const latestRunDurationMs =
    summary.latestRun?.started_at && summary.latestRun?.finished_at
      ? Date.parse(summary.latestRun.finished_at) -
        Date.parse(summary.latestRun.started_at)
      : null;

  const totalCountedMonitors =
    summary.statusCounts.operational +
    summary.statusCounts.degraded +
    summary.statusCounts.down +
    summary.statusCounts.unknown;

  const operationalRatio =
    totalCountedMonitors > 0
      ? Math.round(
          (summary.statusCounts.operational / totalCountedMonitors) * 100
        )
      : null;

  const hasActiveFilters =
    searchQuery.trim().length > 0 || statusFilter !== "all";

  return (
    <div className="space-y-8">
      {/* Fleet Command Header */}
      <section className="console-panel rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground text-balance">
              Operations Overview
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <StatusIndicator status={summary.overallStatus} size="md" />
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-foreground/90">
                {summary.totalProjects}{" "}
                {summary.totalProjects === 1 ? "project" : "projects"}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-foreground/90">
                {summary.activeMonitors} active{" "}
                {summary.activeMonitors === 1 ? "monitor" : "monitors"}
              </span>
              {summary.staleMonitorCount > 0 ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-600 dark:text-amber-400 font-medium font-mono tabular-nums">
                    {summary.staleMonitorCount} stale
                  </span>
                </>
              ) : null}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <ProjectFormDialog
              mode="create"
              trigger={
                <Button type="button" size="sm">
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Add Project</span>
                </Button>
              }
            />
          </div>
        </div>

        {/* Real-Data Fleet Health Ratio Strip */}
        {totalCountedMonitors > 0 ? (
          <div className="space-y-2 border-t border-border pt-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Live fleet status distribution</span>
              <span className="font-mono tabular-nums text-foreground">
                {operationalRatio}% operational ({summary.statusCounts.operational}/
                {totalCountedMonitors})
              </span>
            </div>
            <div
              className="flex h-2 w-full overflow-hidden rounded-full bg-muted gap-0.5"
              aria-label="Fleet status distribution bar"
            >
              {summary.statusCounts.operational > 0 ? (
                <div
                  className="h-full bg-emerald-500 transition-all duration-300"
                  style={{
                    width: `${(summary.statusCounts.operational / totalCountedMonitors) * 100}%`,
                  }}
                />
              ) : null}
              {summary.statusCounts.degraded > 0 ? (
                <div
                  className="h-full bg-amber-500 transition-all duration-300"
                  style={{
                    width: `${(summary.statusCounts.degraded / totalCountedMonitors) * 100}%`,
                  }}
                />
              ) : null}
              {summary.statusCounts.down > 0 ? (
                <div
                  className="h-full bg-rose-500 transition-all duration-300"
                  style={{
                    width: `${(summary.statusCounts.down / totalCountedMonitors) * 100}%`,
                  }}
                />
              ) : null}
              {summary.statusCounts.unknown > 0 ? (
                <div
                  className="h-full bg-slate-500/70 transition-all duration-300"
                  style={{
                    width: `${(summary.statusCounts.unknown / totalCountedMonitors) * 100}%`,
                  }}
                />
              ) : null}
            </div>
          </div>
        ) : null}
      </section>

      {/* Precision KPI Strip */}
      <ConsoleStagger className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <ConsoleStaggerItem>
          <div className="console-panel rounded-xl p-5 h-full">
            <p className="text-xs font-medium text-muted-foreground">
              Operational
            </p>
            <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
              {summary.statusCounts.operational}
            </p>
            <p className="mt-1.5 text-xs text-muted-foreground leading-relaxed">
              Passing checks within latency threshold
            </p>
          </div>
        </ConsoleStaggerItem>

        <ConsoleStaggerItem>
          <div className="console-panel rounded-xl p-5 h-full">
            <p className="text-xs font-medium text-muted-foreground">
              Degraded
            </p>
            <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-amber-600 dark:text-amber-400">
              {summary.statusCounts.degraded}
            </p>
            <p className="mt-1.5 text-xs text-muted-foreground leading-relaxed">
              Slow responses or transient failures
            </p>
          </div>
        </ConsoleStaggerItem>

        <ConsoleStaggerItem>
          <div className="console-panel rounded-xl p-5 h-full">
            <p className="text-xs font-medium text-muted-foreground">Down</p>
            <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-rose-600 dark:text-rose-400">
              {summary.statusCounts.down}
            </p>
            <p className="mt-1.5 text-xs text-muted-foreground leading-relaxed">
              Confirmed outage threshold reached
            </p>
          </div>
        </ConsoleStaggerItem>

        <ConsoleStaggerItem>
          <div className="console-panel rounded-xl p-5 h-full">
            <p className="text-xs font-medium text-muted-foreground">
              Unknown / Stale
            </p>
            <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-slate-600 dark:text-slate-300">
              {summary.statusCounts.unknown}
            </p>
            <p className="mt-1.5 text-xs text-muted-foreground leading-relaxed">
              {summary.staleMonitorCount > 0
                ? `${summary.staleMonitorCount} exceeded freshness window`
                : "Awaiting fresh check evidence"}
            </p>
          </div>
        </ConsoleStaggerItem>
      </ConsoleStagger>

      {/* Active Incidents Alert Panel */}
      {summary.openIncidents.length > 0 ? (
        <section
          aria-labelledby="active-incidents-heading"
          className="space-y-3"
        >
          <div className="flex items-center justify-between gap-3">
            <h2
              id="active-incidents-heading"
              className="font-display text-base font-semibold text-rose-600 dark:text-rose-400 flex items-center gap-2"
            >
              <AlertOctagon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Active Incidents ({summary.openIncidents.length})</span>
            </h2>
            <Link
              href="/incidents"
              className="text-xs font-medium text-muted-foreground hover:text-primary inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0"
            >
              <span>View all incidents</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="console-panel rounded-xl border-rose-500/35 overflow-hidden divide-y divide-border">
            {summary.openIncidents.map((incident) => (
              <Link
                key={incident.id}
                href={`/incidents/${incident.id}`}
                className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-5 py-4 hover:bg-rose-500/[0.06] transition-colors"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-foreground">
                    {incident.project_name} / {incident.monitor_name}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5 truncate">
                    <span className="font-mono text-foreground/80">
                      {incident.reason_code}
                    </span>{" "}
                    · {incident.summary}
                  </p>
                </div>
                <div className="flex items-center gap-2.5 text-xs font-mono tabular-nums text-muted-foreground shrink-0">
                  <span className="text-rose-600 dark:text-rose-400 font-semibold">
                    Ongoing {formatIncidentDuration(incident.started_at, null)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Started <LocalTimestamp iso={incident.started_at} />
                  </span>
                </div>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {/* Monitored Projects Ledger */}
      <section aria-labelledby="projects-heading" className="space-y-4">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div>
            <h2
              id="projects-heading"
              className="font-display text-lg font-semibold tracking-tight text-foreground"
            >
              Monitored Projects
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Real-time status rollups and component telemetry
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <div className="relative w-full sm:w-64">
              <Search
                className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter projects or endpoints..."
                className="pl-9 pr-8 h-9 text-xs"
                aria-label="Filter projects or endpoints"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label="Clear search filter"
                  className="absolute right-2 top-2 rounded p-0.5 text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>

            <div
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-card/85 p-1 overflow-x-auto"
              role="group"
              aria-label="Filter by status"
            >
              {FILTER_OPTIONS.map((opt) => {
                const active = statusFilter === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setStatusFilter(opt.value)}
                    className={`relative rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? "text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {active ? (
                      <motion.span
                        layoutId="overview-status-filter"
                        transition={{
                          type: "spring",
                          stiffness: 460,
                          damping: 34,
                        }}
                        className="absolute inset-0 rounded-md bg-primary"
                        aria-hidden="true"
                      />
                    ) : null}
                    <span className="relative z-10">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {summary.projects.length === 0 ? (
          <div className="console-panel rounded-xl border-dashed p-12 text-center">
            <h3 className="font-display text-lg font-semibold text-foreground">
              No projects registered yet
            </h3>
            <p className="mt-2 text-sm text-muted-foreground max-w-md mx-auto leading-relaxed">
              Register your first deployed application and attach frontend,
              backend, or health endpoints to begin 1-minute monitoring.
            </p>
            <div className="mt-6">
              <ProjectFormDialog
                mode="create"
                trigger={
                  <Button type="button">
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>Create First Project</span>
                  </Button>
                }
              />
            </div>
          </div>
        ) : filteredProjects.length === 0 ? (
          <div className="console-panel rounded-xl p-10 text-center space-y-3">
            <p className="text-sm text-muted-foreground">
              No projects match the active search or status filter.
            </p>
            {hasActiveFilters ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setSearchQuery("");
                  setStatusFilter("all");
                }}
              >
                Reset Filters
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="space-y-4">
            {filteredProjects.map((project) => (
              <div
                key={project.id}
                className="console-panel console-panel-interactive rounded-xl overflow-hidden"
              >
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-5 py-4 border-b border-border bg-card-elevated/40">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-3">
                      <Link
                        href={`/projects/${project.id}`}
                        className="font-display text-base font-semibold text-foreground hover:text-primary transition-colors truncate"
                      >
                        {project.name}
                      </Link>
                      <StatusIndicator status={project.aggregated_status} />
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span className="font-mono">{project.slug}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {project.is_public ? "Public API enabled" : "Private"}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Last success:{" "}
                        <LocalTimestamp
                          iso={project.last_succeeded_at}
                          className="font-mono tabular-nums text-foreground"
                        />
                      </span>
                    </div>
                  </div>

                  <Link
                    href={`/projects/${project.id}`}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline whitespace-nowrap shrink-0"
                  >
                    <span>Manage Project</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>

                {project.monitors.length === 0 ? (
                  <div className="px-5 py-4 text-xs text-muted-foreground">
                    No monitors configured yet. Open this project to add
                    frontend or backend endpoints.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-border text-muted-foreground">
                          <th className="px-5 py-2.5 font-medium">Component</th>
                          <th className="px-4 py-2.5 font-medium">Status</th>
                          <th className="px-4 py-2.5 font-medium text-right">
                            Latest Latency
                          </th>
                          <th className="px-4 py-2.5 font-medium text-right">
                            Last Checked
                          </th>
                          <th className="px-5 py-2.5 font-medium text-right">
                            Last Success
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {project.monitors.map((monitor) => (
                          <tr
                            key={monitor.id}
                            className="hover:bg-primary/[0.04] transition-colors"
                          >
                            <td className="px-5 py-3">
                              <Link
                                href={`/projects/${project.id}/monitors/${monitor.id}`}
                                className="font-medium text-foreground hover:text-primary transition-colors"
                              >
                                {monitor.name}
                              </Link>
                              <div className="text-[11px] text-muted-foreground mt-0.5 flex items-center gap-1.5">
                                <span>{formatMonitorType(monitor.type)}</span>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono truncate max-w-[260px]">
                                  {monitor.display_target}
                                </span>
                                {!monitor.is_active ? (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-amber-600 dark:text-amber-400">
                                      Paused
                                    </span>
                                  </>
                                ) : null}
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <StatusIndicator
                                status={monitor.effective_status}
                                stale={monitor.is_stale}
                              />
                            </td>
                            <td className="px-4 py-3 font-mono tabular-nums text-right text-foreground whitespace-nowrap">
                              {formatLatency(monitor.last_response_time_ms)}
                            </td>
                            <td className="px-4 py-3 font-mono tabular-nums text-right text-muted-foreground whitespace-nowrap">
                              <LocalTimestamp iso={monitor.last_checked_at} />
                            </td>
                            <td className="px-5 py-3 font-mono tabular-nums text-right text-muted-foreground whitespace-nowrap">
                              <LocalTimestamp iso={monitor.last_succeeded_at} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Engine & Notification Pipeline Health */}
      <section aria-labelledby="engine-health-heading" className="space-y-3">
        <h2
          id="engine-health-heading"
          className="font-display text-sm font-semibold text-foreground flex items-center gap-2"
        >
          <Clock className="h-4 w-4 text-primary" aria-hidden="true" />
          <span>Monitoring Pipeline Health</span>
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="console-panel rounded-xl p-4">
            <p className="text-xs text-muted-foreground">Last Scheduler Run</p>
            <p className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-foreground">
              {summary.latestRun ? (
                <LocalTimestamp iso={summary.latestRun.started_at} />
              ) : (
                "No cron runs yet"
              )}
            </p>
            <p className="mt-1 text-xs text-muted-foreground capitalize">
              {summary.latestRun
                ? `Status: ${summary.latestRun.status}`
                : "Configure pg_cron to start"}
            </p>
          </div>

          <div className="console-panel rounded-xl p-4">
            <p className="text-xs text-muted-foreground">Last Successful Run</p>
            <p className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-foreground">
              {summary.lastSuccessfulRun ? (
                <LocalTimestamp iso={summary.lastSuccessfulRun.started_at} />
              ) : (
                "None recorded"
              )}
            </p>
            <p className="mt-1 text-xs text-muted-foreground font-mono tabular-nums">
              {summary.lastSuccessfulRun
                ? `${summary.lastSuccessfulRun.monitors_processed}/${summary.lastSuccessfulRun.monitors_due} processed`
                : "—"}
            </p>
          </div>

          <div className="console-panel rounded-xl p-4">
            <p className="text-xs text-muted-foreground">Last Run Duration</p>
            <p className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-foreground">
              {latestRunDurationMs !== null
                ? formatDurationMs(latestRunDurationMs)
                : "—"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground truncate">
              {summary.latestRun?.error_summary ?? "Within 45s execution budget"}
            </p>
          </div>

          <div className="console-panel rounded-xl p-4">
            <p className="text-xs text-muted-foreground">Email Outbox Queue</p>
            <p className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-foreground">
              {summary.pendingNotificationCount} pending ·{" "}
              <span
                className={
                  summary.failedNotificationCount > 0
                    ? "text-rose-600 dark:text-rose-400"
                    : ""
                }
              >
                {summary.failedNotificationCount} failed
              </span>
              {summary.stuckNotificationCount > 0 ? (
                <>
                  {" · "}
                  <span className="text-amber-600 dark:text-amber-400">
                    {summary.stuckNotificationCount} stuck
                  </span>
                </>
              ) : null}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {summary.stuckNotificationCount > 0
                ? "Stuck sending items detected (>2m)"
                : "Transactional Resend delivery"}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
