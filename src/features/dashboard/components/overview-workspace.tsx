"use client";

import * as React from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  Clock,
  Moon,
  Plus,
  Search,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AnimatedNumber,
  CONSOLE_EASE,
} from "@/components/shared/console-motion";
import { LocalTimestamp } from "@/components/shared/local-timestamp";
import { StatusIndicator } from "@/components/shared/status-indicator";
import {
  DeploymentStatusIndicator,
  formatDeploymentProvider,
} from "@/features/deployments/components/deployment-status-badge";
import { ProjectFormDialog } from "@/features/projects/components/project-form-dialog";
import type {
  MonitorStatus,
  ProjectEnvironment,
} from "@/lib/constants/monitoring";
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
type EnvironmentFilter = "all" | ProjectEnvironment;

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
  const [envFilter, setEnvFilter] = React.useState<EnvironmentFilter>("all");

  const filteredProjects = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return summary.projects.filter((project) => {
      if (
        statusFilter !== "all" &&
        project.aggregated_status !== statusFilter
      ) {
        return false;
      }
      if (
        envFilter !== "all" &&
        (project.environment ?? "production") !== envFilter
      ) {
        return false;
      }
      if (!q) return true;
      const matchesProject =
        project.name.toLowerCase().includes(q) ||
        project.slug.toLowerCase().includes(q) ||
        (project.category?.toLowerCase().includes(q) ?? false) ||
        (project.tags?.some((t) => t.toLowerCase().includes(q)) ?? false);
      const matchesMonitor = project.monitors.some(
        (m) =>
          m.name.toLowerCase().includes(q) ||
          m.display_target.toLowerCase().includes(q)
      );
      return matchesProject || matchesMonitor;
    });
  }, [summary.projects, searchQuery, statusFilter, envFilter]);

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
    searchQuery.trim().length > 0 ||
    statusFilter !== "all" ||
    envFilter !== "all";

  const activeMaintenanceWindows = summary.activeMaintenanceWindows ?? [];
  const staleMonitors = summary.staleMonitors ?? [];
  const recentEngineErrors = summary.recentEngineErrors ?? [];

  return (
    <div className="space-y-8">
      {/* Unboxed Architectural Header */}
      <header className="border-b border-border pb-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground text-balance">
              Operations Overview
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <StatusIndicator status={summary.overallStatus} size="md" />
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-foreground">
                {summary.totalProjects}{" "}
                {summary.totalProjects === 1 ? "project" : "projects"}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-foreground">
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
              {(summary.sleepingMonitors ?? 0) > 0 ? (
                <>
                  <span aria-hidden="true">·</span>
                  <Link
                    href="/scheduling"
                    className="text-indigo-600 dark:text-indigo-400 font-medium font-mono tabular-nums hover:underline"
                  >
                    {summary.sleepingMonitors ?? 0} scheduled sleep
                  </Link>
                </>
              ) : null}
              {(summary.warmingUpMonitors ?? 0) > 0 ? (
                <>
                  <span aria-hidden="true">·</span>
                  <Link
                    href="/scheduling"
                    className="text-sky-600 dark:text-sky-400 font-medium font-mono tabular-nums hover:underline"
                  >
                    {summary.warmingUpMonitors ?? 0} warming up
                  </Link>
                </>
              ) : null}
              {activeMaintenanceWindows.length > 0 ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-600 dark:text-amber-400 font-medium font-mono tabular-nums">
                    {activeMaintenanceWindows.length} active maintenance
                  </span>
                </>
              ) : null}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button asChild type="button" variant="outline" size="sm">
              <Link href="/scheduling">
                <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sleep Schedules</span>
              </Link>
            </Button>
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

        {/* Live Fleet Health Distribution Bar */}
        {totalCountedMonitors > 0 ? (
          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>Live target availability distribution</span>
              <span className="font-mono tabular-nums text-foreground">
                {operationalRatio}% operational ({summary.statusCounts.operational}
                /{totalCountedMonitors})
              </span>
            </div>
            <div
              className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted gap-0.5"
              aria-label="Fleet status distribution bar"
            >
              {summary.statusCounts.operational > 0 ? (
                <motion.div
                  initial={false}
                  animate={{
                    width: `${(summary.statusCounts.operational / totalCountedMonitors) * 100}%`,
                  }}
                  transition={{ duration: 0.35, ease: CONSOLE_EASE }}
                  className="h-full bg-emerald-500"
                />
              ) : null}
              {summary.statusCounts.degraded > 0 ? (
                <motion.div
                  initial={false}
                  animate={{
                    width: `${(summary.statusCounts.degraded / totalCountedMonitors) * 100}%`,
                  }}
                  transition={{ duration: 0.35, ease: CONSOLE_EASE }}
                  className="h-full bg-amber-500"
                />
              ) : null}
              {summary.statusCounts.down > 0 ? (
                <motion.div
                  initial={false}
                  animate={{
                    width: `${(summary.statusCounts.down / totalCountedMonitors) * 100}%`,
                  }}
                  transition={{ duration: 0.35, ease: CONSOLE_EASE }}
                  className="h-full bg-rose-500"
                />
              ) : null}
              {summary.statusCounts.unknown > 0 ? (
                <motion.div
                  initial={false}
                  animate={{
                    width: `${(summary.statusCounts.unknown / totalCountedMonitors) * 100}%`,
                  }}
                  transition={{ duration: 0.35, ease: CONSOLE_EASE }}
                  className="h-full bg-zinc-400 dark:bg-zinc-600"
                />
              ) : null}
            </div>
          </div>
        ) : null}
      </header>

      {/* Unified Hairline-Divided KPI Band */}
      <section
        aria-label="Fleet status summary"
        className="rounded-xl border border-border bg-card grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-border overflow-hidden"
      >
        <div className="p-5 border-r lg:border-r-0 border-border">
          <p className="text-xs font-medium text-muted-foreground">
            Operational
          </p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
            <AnimatedNumber value={summary.statusCounts.operational} />
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground leading-relaxed">
            Passing checks within latency threshold
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-muted-foreground">Degraded</p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-amber-600 dark:text-amber-400">
            <AnimatedNumber value={summary.statusCounts.degraded} />
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground leading-relaxed">
            Slow responses or transient failures
          </p>
        </div>

        <div className="p-5 border-r lg:border-r-0 border-border">
          <p className="text-xs font-medium text-muted-foreground">Down</p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-rose-600 dark:text-rose-400">
            <AnimatedNumber value={summary.statusCounts.down} />
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground leading-relaxed">
            Confirmed outage threshold reached
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-muted-foreground">
            Unknown / Sleeping
          </p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-zinc-600 dark:text-zinc-300">
            <AnimatedNumber value={summary.statusCounts.unknown} />
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground leading-relaxed">
            {(summary.sleepingMonitors ?? 0) > 0
              ? `${summary.sleepingMonitors ?? 0} in scheduled sleep${summary.staleMonitorCount > 0 ? ` · ${summary.staleMonitorCount} stale` : ""}`
              : summary.staleMonitorCount > 0
                ? `${summary.staleMonitorCount} exceeded freshness window`
                : "Awaiting fresh check evidence"}
          </p>
        </div>
      </section>

      {/* Active Maintenance Windows Banner */}
      {activeMaintenanceWindows.length > 0 ? (
        <section className="console-panel rounded-xl border-amber-500/35 overflow-hidden">
          <div className="border-b border-border bg-card-elevated/60 px-5 py-3 flex items-center justify-between">
            <h2 className="font-display text-xs font-semibold text-amber-600 dark:text-amber-400 flex items-center gap-2 uppercase tracking-wider">
              <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                Active Maintenance Windows ({activeMaintenanceWindows.length})
              </span>
            </h2>
            <span className="text-[11px] text-muted-foreground">
              Checks continue running · Outage emails suppressed
            </span>
          </div>
          <div className="divide-y divide-border">
            {activeMaintenanceWindows.map((mw) => (
              <Link
                key={mw.id}
                href={`/projects/${mw.project_id}`}
                className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 px-5 py-3 text-xs hover:bg-muted/45 transition-colors"
              >
                <div>
                  <span className="font-semibold text-foreground">
                    {mw.project_name}
                  </span>
                  <span className="mx-1.5 text-muted-foreground">·</span>
                  <span className="text-foreground/90">{mw.title}</span>
                </div>
                <span className="font-mono text-[11px] text-muted-foreground">
                  Ends <LocalTimestamp iso={mw.ends_at} mode="full" />
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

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
              className="group text-xs font-medium text-accent hover:underline inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0"
            >
              <span>View all incidents</span>
              <ArrowRight className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
            </Link>
          </div>

          <div className="console-panel rounded-xl border-rose-500/35 overflow-hidden divide-y divide-border">
            {summary.openIncidents.map((incident) => (
              <Link
                key={incident.id}
                href={`/incidents/${incident.id}`}
                className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-5 py-4 hover:bg-rose-500/[0.05] transition-colors"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-foreground">
                    {incident.project_name} / {incident.monitor_name}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5 truncate">
                    <span className="font-mono text-foreground/85">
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
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h2
              id="projects-heading"
              className="font-display text-lg font-semibold tracking-tight text-foreground"
            >
              Monitored Projects
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Real-time status rollups, latest releases, and component telemetry
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <div className="relative w-full sm:w-56">
              <Search
                className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter projects, tags, URLs..."
                className="pl-9 pr-8 h-9 text-xs"
                aria-label="Filter projects, tags, or endpoints"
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

            <Select
              value={envFilter}
              onValueChange={(v) => setEnvFilter(v as EnvironmentFilter)}
            >
              <SelectTrigger className="w-full sm:w-[130px] h-9 text-xs">
                <SelectValue placeholder="Environment" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Envs</SelectItem>
                <SelectItem value="production">Production</SelectItem>
                <SelectItem value="staging">Staging</SelectItem>
                <SelectItem value="development">Development</SelectItem>
                <SelectItem value="other">Other</SelectItem>
              </SelectContent>
            </Select>

            <div
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-card p-1 overflow-x-auto"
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
                    className={`relative rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
              No projects match the active search, environment, or status
              filter.
            </p>
            {hasActiveFilters ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setSearchQuery("");
                  setStatusFilter("all");
                  setEnvFilter("all");
                }}
              >
                Reset Filters
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="space-y-4">
            <AnimatePresence initial={false} mode="popLayout">
              {filteredProjects.map((project) => (
                <motion.div
                  key={project.id}
                  layout="position"
                  initial={false}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16, ease: CONSOLE_EASE }}
                  className="console-panel console-panel-interactive rounded-xl overflow-hidden"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-5 py-4 border-b border-border bg-card-elevated/60">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-3">
                        <Link
                          href={`/projects/${project.id}`}
                          className="font-display text-base font-semibold text-foreground hover:text-accent transition-colors truncate"
                        >
                          {project.name}
                        </Link>
                        <StatusIndicator
                          status={project.aggregated_status}
                          sleepState={
                            (project.sleeping_monitor_count ?? 0) > 0 &&
                            project.sleeping_monitor_count ===
                              project.active_monitor_count
                              ? "sleeping"
                              : "none"
                          }
                        />
                        {(project.sleeping_monitor_count ?? 0) > 0 &&
                        project.sleeping_monitor_count !==
                          project.active_monitor_count ? (
                          <span className="font-mono text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
                            {project.sleeping_monitor_count} sleeping
                          </span>
                        ) : null}
                        {(project.warming_up_monitor_count ?? 0) > 0 ? (
                          <span className="font-mono text-[11px] font-medium text-sky-600 dark:text-sky-400">
                            {project.warming_up_monitor_count} warming up
                          </span>
                        ) : null}
                        {(project.active_maintenance_count ?? 0) > 0 ? (
                          <span className="font-mono text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                            Maintenance
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span className="font-mono">{project.slug}</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">
                          {project.environment ?? "production"}
                        </span>
                        {project.category ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{project.category}</span>
                          </>
                        ) : null}
                        {project.latest_deployment ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1">
                              <span>Latest deploy:</span>
                              <DeploymentStatusIndicator
                                status={project.latest_deployment.status}
                              />
                              <span>
                                (
                                {formatDeploymentProvider(
                                  project.latest_deployment.provider
                                )}
                                )
                              </span>
                            </span>
                          </>
                        ) : null}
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
                      className="group inline-flex items-center gap-1.5 text-xs font-medium text-accent hover:underline whitespace-nowrap shrink-0"
                    >
                      <span>Manage Project</span>
                      <ArrowRight className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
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
                            <th className="px-5 py-2.5 font-medium">
                              Component
                            </th>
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
                              className="hover:bg-muted/45 transition-colors"
                            >
                              <td className="px-5 py-3">
                                <Link
                                  href={`/projects/${project.id}/monitors/${monitor.id}`}
                                  className="font-medium text-foreground hover:text-accent transition-colors"
                                >
                                  {monitor.name}
                                </Link>
                                <div className="text-[11px] text-muted-foreground mt-0.5 flex items-center gap-1.5">
                                  <span>{formatMonitorType(monitor.type)}</span>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono truncate max-w-[260px]">
                                    {monitor.display_target}
                                  </span>
                                  {monitor.in_maintenance ? (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="text-amber-600 dark:text-amber-400">
                                        Maintenance
                                      </span>
                                    </>
                                  ) : null}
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
                                  sleepState={monitor.sleep_state}
                                />
                              </td>
                              <td className="px-4 py-3 font-mono tabular-nums text-right text-foreground whitespace-nowrap">
                                {formatLatency(monitor.last_response_time_ms)}
                              </td>
                              <td className="px-4 py-3 font-mono tabular-nums text-right text-muted-foreground whitespace-nowrap">
                                <LocalTimestamp iso={monitor.last_checked_at} />
                              </td>
                              <td className="px-5 py-3 font-mono tabular-nums text-right text-muted-foreground whitespace-nowrap">
                                <LocalTimestamp
                                  iso={monitor.last_succeeded_at}
                                />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        )}
      </section>

      {/* Self-Monitoring: Unified 3-Column Hairline Band */}
      <section aria-labelledby="engine-health-heading" className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2
            id="engine-health-heading"
            className="font-display text-sm font-semibold text-foreground flex items-center gap-2"
          >
            <Clock
              className="h-4 w-4 text-muted-foreground"
              aria-hidden="true"
            />
            <span>Platform Self-Monitoring &amp; Pipeline Health</span>
          </h2>
          <Link
            href="/settings"
            className="group text-xs font-medium text-accent hover:underline inline-flex items-center gap-1 transition-colors"
          >
            <span>Full Operational Diagnostics</span>
            <ArrowRight className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
          </Link>
        </div>

        <div className="rounded-xl border border-border bg-card grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-border overflow-hidden">
          <div className="p-4">
            <p className="text-xs text-muted-foreground">
              Monitoring Engine / Scheduler
            </p>
            <p className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-foreground">
              {summary.latestRun ? (
                <LocalTimestamp iso={summary.latestRun.started_at} />
              ) : (
                "No cron runs yet"
              )}
            </p>
            <p className="mt-1 text-xs text-muted-foreground capitalize">
              {summary.latestRun
                ? `Status: ${summary.latestRun.status}${latestRunDurationMs !== null ? ` (${formatDurationMs(latestRunDurationMs)})` : ""}`
                : "Configure pg_cron to start"}
            </p>
          </div>

          <div className="p-4">
            <p className="text-xs text-muted-foreground">
              Monitor Freshness Watchdog
            </p>
            <p
              className={`mt-1.5 font-mono text-sm font-semibold tabular-nums ${
                summary.staleMonitorCount > 0
                  ? "text-amber-600 dark:text-amber-400"
                  : "text-emerald-600 dark:text-emerald-400"
              }`}
            >
              {summary.staleMonitorCount > 0
                ? `${summary.staleMonitorCount} stale monitor(s)`
                : "All active monitors fresh"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground font-mono tabular-nums">
              {summary.lastSuccessfulRun
                ? `Last OK: ${summary.lastSuccessfulRun.monitors_processed}/${summary.lastSuccessfulRun.monitors_due} processed`
                : "Threshold: > 3x interval"}
            </p>
          </div>

          <div className="p-4">
            <p className="text-xs text-muted-foreground">
              Email Delivery Pipeline
            </p>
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
                : "Transactional Resend outbox"}
            </p>
          </div>
        </div>

        {/* Actionable Pipeline Alerts (Stale Monitors or Engine Errors) */}
        {staleMonitors.length > 0 || recentEngineErrors.length > 0 ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {staleMonitors.length > 0 ? (
              <div className="console-panel rounded-xl border-amber-500/35 p-4 space-y-2">
                <p className="text-xs font-semibold text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Stale Monitors ({staleMonitors.length})</span>
                </p>
                <div className="space-y-1.5">
                  {staleMonitors.slice(0, 5).map((m) => (
                    <Link
                      key={m.id}
                      href={`/projects/${m.project_id}/monitors/${m.id}`}
                      className="flex items-center justify-between text-xs hover:text-accent transition-colors"
                    >
                      <span className="truncate">
                        {m.project_name} / {m.name}
                      </span>
                      <span className="font-mono text-[11px] text-muted-foreground shrink-0 ml-2">
                        Last: <LocalTimestamp iso={m.last_checked_at} />
                      </span>
                    </Link>
                  ))}
                </div>
              </div>
            ) : null}

            {recentEngineErrors.length > 0 ? (
              <div className="console-panel rounded-xl border-rose-500/35 p-4 space-y-2">
                <p className="text-xs font-semibold text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Recent Monitoring Engine Errors</span>
                </p>
                <div className="space-y-1.5">
                  {recentEngineErrors.slice(0, 4).map((run) => (
                    <div
                      key={run.id}
                      className="flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="truncate text-muted-foreground">
                        <span className="font-mono text-foreground capitalize">
                          {run.status}
                        </span>
                        {run.error_summary ? ` · ${run.error_summary}` : ""}
                      </span>
                      <LocalTimestamp
                        iso={run.started_at}
                        className="font-mono text-[11px] text-muted-foreground shrink-0"
                      />
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
