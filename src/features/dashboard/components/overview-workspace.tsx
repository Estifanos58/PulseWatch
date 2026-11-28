"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertOctagon,
  ArrowRight,
  Clock,
  Plus,
  Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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

  return (
    <div className="space-y-8">
      {/* Top Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-border pb-5">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-foreground">
            Operations Overview
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <StatusIndicator status={summary.overallStatus} size="md" />
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {summary.totalProjects} projects
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {summary.activeMonitors} active monitors
            </span>
            {summary.staleMonitorCount > 0 ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-600 dark:text-amber-400 font-medium">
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

      {/* KPI Strip: Status Counts */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">Operational</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
            {summary.statusCounts.operational}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Passing checks within latency threshold
          </p>
        </div>

        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">Degraded</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-amber-600 dark:text-amber-400">
            {summary.statusCounts.degraded}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Slow responses or transient failures
          </p>
        </div>

        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">Down</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-red-600 dark:text-red-400">
            {summary.statusCounts.down}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Confirmed outage threshold reached
          </p>
        </div>

        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">Unknown / Stale</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-slate-500 dark:text-slate-400">
            {summary.statusCounts.unknown}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {summary.staleMonitorCount > 0
              ? `${summary.staleMonitorCount} exceeded freshness window`
              : "Awaiting fresh check evidence"}
          </p>
        </div>
      </div>

      {/* Active Incidents Banner (only when open incidents exist) */}
      {summary.openIncidents.length > 0 ? (
        <section aria-labelledby="active-incidents-heading" className="space-y-3">
          <div className="flex items-center justify-between">
            <h2
              id="active-incidents-heading"
              className="font-display text-sm font-semibold text-red-600 dark:text-red-400 flex items-center gap-2"
            >
              <AlertOctagon className="h-4 w-4" aria-hidden="true" />
              <span>Active Incidents ({summary.openIncidents.length})</span>
            </h2>
            <Link
              href="/incidents"
              className="text-xs font-medium text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
            >
              <span>All incidents</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="rounded-lg border border-red-500/30 bg-card divide-y divide-border">
            {summary.openIncidents.map((incident) => (
              <Link
                key={incident.id}
                href={`/incidents/${incident.id}`}
                className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-5 py-3.5 hover:bg-muted/40 transition-colors"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">
                    {incident.project_name} / {incident.monitor_name}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5 truncate">
                    {incident.reason_code} · {incident.summary}
                  </p>
                </div>
                <div className="flex items-center gap-3 text-xs font-mono tabular-nums text-muted-foreground shrink-0">
                  <span className="text-red-600 dark:text-red-400 font-medium">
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

      {/* Projects & Components Ledger */}
      <section aria-labelledby="projects-heading" className="space-y-4">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <h2
            id="projects-heading"
            className="font-display text-base font-semibold text-foreground"
          >
            Monitored Projects
          </h2>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <div className="relative w-full sm:w-64">
              <Search
                className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter projects or endpoints..."
                className="pl-8 h-9 text-xs"
                aria-label="Filter projects or endpoints"
              />
            </div>

            <div className="inline-flex items-center gap-1 rounded-md border border-border bg-card p-1 overflow-x-auto">
              {FILTER_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setStatusFilter(opt.value)}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    statusFilter === opt.value
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {summary.projects.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border bg-card p-10 text-center">
            <h3 className="font-display text-base font-semibold text-foreground">
              No projects registered yet
            </h3>
            <p className="mt-1.5 text-sm text-muted-foreground max-w-md mx-auto">
              Register your first deployed application and attach frontend,
              backend, or health endpoints to begin 1-minute monitoring.
            </p>
            <div className="mt-5">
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
          <div className="rounded-lg border border-border bg-card p-8 text-center text-sm text-muted-foreground">
            No projects match the active search or status filter.
          </div>
        ) : (
          <div className="space-y-4">
            {filteredProjects.map((project) => (
              <div
                key={project.id}
                className="rounded-lg border border-border bg-card overflow-hidden"
              >
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-5 py-4 border-b border-border">
                  <div className="min-w-0">
                    <div className="flex items-center gap-3">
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
                    className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline whitespace-nowrap shrink-0"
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
                            className="hover:bg-muted/40 transition-colors"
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

      {/* Engine & Notification Pipeline Health (MASTER_PLAN §16) */}
      <section aria-labelledby="engine-health-heading" className="space-y-3">
        <h2
          id="engine-health-heading"
          className="font-display text-sm font-semibold text-foreground flex items-center gap-2"
        >
          <Clock className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <span>Monitoring Pipeline Health</span>
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-lg border border-border bg-card p-4">
            <p className="text-xs text-muted-foreground">Last Scheduler Run</p>
            <p className="mt-1 font-mono text-sm font-medium tabular-nums text-foreground">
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

          <div className="rounded-lg border border-border bg-card p-4">
            <p className="text-xs text-muted-foreground">Last Successful Run</p>
            <p className="mt-1 font-mono text-sm font-medium tabular-nums text-foreground">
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

          <div className="rounded-lg border border-border bg-card p-4">
            <p className="text-xs text-muted-foreground">Last Run Duration</p>
            <p className="mt-1 font-mono text-sm font-medium tabular-nums text-foreground">
              {latestRunDurationMs !== null
                ? formatDurationMs(latestRunDurationMs)
                : "—"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {summary.latestRun?.error_summary ?? "Within 45s execution budget"}
            </p>
          </div>

          <div className="rounded-lg border border-border bg-card p-4">
            <p className="text-xs text-muted-foreground">Email Outbox Queue</p>
            <p className="mt-1 font-mono text-sm font-medium tabular-nums text-foreground">
              {summary.pendingNotificationCount} pending ·{" "}
              <span
                className={
                  summary.failedNotificationCount > 0
                    ? "text-red-600 dark:text-red-400"
                    : ""
                }
              >
                {summary.failedNotificationCount} failed
              </span>
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Transactional Resend delivery
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
