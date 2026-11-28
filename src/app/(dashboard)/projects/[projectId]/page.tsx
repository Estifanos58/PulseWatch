import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LocalTimestamp } from "@/components/shared/local-timestamp";
import { StatusIndicator } from "@/components/shared/status-indicator";
import { MonitorFormDialog } from "@/features/monitors/components/monitor-form-dialog";
import { MonitorControls } from "@/features/monitors/components/monitor-row-controls";
import { ProjectActionsBar } from "@/features/projects/components/project-actions-menu";
import {
  formatIncidentDuration,
  formatLatency,
  formatMonitorType,
  formatPercent,
} from "@/lib/formatting";
import { getProjectDetailById } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export default async function ProjectDetailPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const detail = await getProjectDetailById(projectId);

  if (!detail) {
    notFound();
  }

  const { project, recentChecks, incidents, metrics24hByMonitor } = detail;

  return (
    <div className="space-y-8">
      {/* Breadcrumb & Command Header */}
      <section className="console-panel rounded-xl p-6 space-y-4">
        <nav
          aria-label="Breadcrumb"
          className="flex items-center gap-1.5 text-xs text-muted-foreground"
        >
          <Link
            href="/projects"
            className="hover:text-primary transition-colors"
          >
            Projects
          </Link>
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="text-foreground font-medium">{project.name}</span>
        </nav>

        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground text-balance">
                {project.name}
              </h1>
              <StatusIndicator status={project.aggregated_status} size="md" />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="font-mono text-foreground/90">{project.slug}</span>
              <span aria-hidden="true">·</span>
              <span>
                {project.is_public ? "Public Status Enabled" : "Private Only"}
              </span>
              {project.archived_at ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-600 dark:text-amber-400 font-medium">
                    Archived (excluded from scheduled checks)
                  </span>
                </>
              ) : null}
              {project.description ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{project.description}</span>
                </>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <MonitorFormDialog
              mode="create"
              projectId={project.id}
              trigger={
                <Button type="button" size="sm">
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Add Monitor</span>
                </Button>
              }
            />
            <ProjectActionsBar project={project} redirectAfterDelete />
          </div>
        </div>
      </section>

      {/* Monitors Table */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-lg font-semibold tracking-tight text-foreground">
            Configured Monitors ({project.monitors.length})
          </h2>
          <span className="text-xs text-muted-foreground">
            Each component is evaluated independently
          </span>
        </div>

        {project.monitors.length === 0 ? (
          <div className="console-panel rounded-xl border-dashed p-12 text-center">
            <h3 className="font-display text-lg font-semibold text-foreground">
              No monitors added to {project.name}
            </h3>
            <p className="mt-2 text-sm text-muted-foreground max-w-md mx-auto leading-relaxed">
              Add your frontend URL, backend API, or health-check endpoint to
              begin tracking availability and latency.
            </p>
            <div className="mt-6">
              <MonitorFormDialog
                mode="create"
                projectId={project.id}
                trigger={
                  <Button type="button">
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>Add First Monitor</span>
                  </Button>
                }
              />
            </div>
          </div>
        ) : (
          <div className="console-panel rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-card-elevated/40 text-muted-foreground">
                    <th className="px-5 py-3 font-medium">Component</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium text-right">
                      24h Uptime
                    </th>
                    <th className="px-4 py-3 font-medium text-right">
                      Latest Latency
                    </th>
                    <th className="px-4 py-3 font-medium text-right">
                      Last Checked
                    </th>
                    <th className="px-5 py-3 font-medium text-right">
                      Controls
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {project.monitors.map((monitor) => {
                    const m24h = metrics24hByMonitor[monitor.id];
                    return (
                      <tr
                        key={monitor.id}
                        className="hover:bg-primary/[0.04] transition-colors"
                      >
                        <td className="px-5 py-4">
                          <Link
                            href={`/projects/${project.id}/monitors/${monitor.id}`}
                            className="text-sm font-semibold text-foreground hover:text-primary transition-colors"
                          >
                            {monitor.name}
                          </Link>
                          <div className="mt-0.5 text-[11px] text-muted-foreground flex flex-wrap items-center gap-1.5">
                            <span>{formatMonitorType(monitor.type)}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-foreground/80">
                              {monitor.http_method}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono truncate max-w-[260px]">
                              {monitor.display_target}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {monitor.is_public ? "Public" : "Private"}
                            </span>
                            {!monitor.is_active ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-amber-600 dark:text-amber-400 font-medium">
                                  Paused
                                </span>
                              </>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-4 py-4">
                          <StatusIndicator
                            status={monitor.effective_status}
                            stale={monitor.is_stale}
                          />
                        </td>
                        <td className="px-4 py-4 font-mono tabular-nums text-right text-foreground">
                          {formatPercent(m24h?.availabilityPercent)}
                        </td>
                        <td className="px-4 py-4 font-mono tabular-nums text-right text-foreground">
                          {formatLatency(monitor.last_response_time_ms)}
                        </td>
                        <td className="px-4 py-4 font-mono tabular-nums text-right text-muted-foreground whitespace-nowrap">
                          <LocalTimestamp iso={monitor.last_checked_at} />
                        </td>
                        <td className="px-5 py-4 text-right">
                          <div className="inline-flex justify-end">
                            <MonitorControls monitor={monitor} />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Project Incidents & Recent Checks Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="console-panel rounded-xl overflow-hidden">
          <div className="border-b border-border bg-card-elevated/40 px-5 py-4 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-foreground">
              Recent Incidents
            </h2>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {incidents.length} total
            </span>
          </div>

          {incidents.length === 0 ? (
            <div className="p-6 text-xs text-muted-foreground">
              No confirmed incidents recorded for this project.
            </div>
          ) : (
            <div className="divide-y divide-border">
              {incidents.slice(0, 8).map((inc) => (
                <Link
                  key={inc.id}
                  href={`/incidents/${inc.id}`}
                  className="block px-5 py-3.5 hover:bg-primary/[0.04] transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground">
                      {inc.monitor_name}
                    </span>
                    <span
                      className={`text-xs font-medium capitalize font-mono tabular-nums ${
                        inc.state === "open"
                          ? "text-rose-600 dark:text-rose-400"
                          : "text-emerald-600 dark:text-emerald-400"
                      }`}
                    >
                      {inc.state} ·{" "}
                      {formatIncidentDuration(inc.started_at, inc.resolved_at)}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1 truncate">
                    <span className="font-mono">{inc.reason_code}</span> ·{" "}
                    {inc.summary}
                  </p>
                </Link>
              ))}
            </div>
          )}
        </section>

        <section className="console-panel rounded-xl overflow-hidden">
          <div className="border-b border-border bg-card-elevated/40 px-5 py-4 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-foreground">
              Latest Checks (24h)
            </h2>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {recentChecks.length} shown
            </span>
          </div>

          {recentChecks.length === 0 ? (
            <div className="p-6 text-xs text-muted-foreground">
              No checks recorded in the last 24 hours.
            </div>
          ) : (
            <div className="divide-y divide-border max-h-80 overflow-y-auto">
              {recentChecks.slice(0, 15).map((check) => {
                const outcomeColor =
                  check.outcome === "success"
                    ? "text-emerald-600 dark:text-emerald-400"
                    : check.outcome === "slow"
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-rose-600 dark:text-rose-400";
                return (
                  <div
                    key={check.id}
                    className="flex items-center justify-between gap-3 px-5 py-3 text-xs hover:bg-primary/[0.04] transition-colors"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-foreground">
                        {check.monitor_name}
                      </span>
                      <span className="mx-1.5 text-muted-foreground">·</span>
                      <span className={`capitalize font-medium ${outcomeColor}`}>
                        {check.outcome}
                      </span>
                      {check.http_status ? (
                        <span className="ml-1.5 font-mono text-muted-foreground">
                          HTTP {check.http_status}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-3 font-mono tabular-nums text-muted-foreground shrink-0">
                      <span className="text-foreground">
                        {formatLatency(check.response_time_ms)}
                      </span>
                      <LocalTimestamp iso={check.completed_at} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
