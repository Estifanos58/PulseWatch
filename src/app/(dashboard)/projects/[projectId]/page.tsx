import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ChevronRight,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  Moon,
  Plus,
  Rocket,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { LocalTimestamp } from "@/components/shared/local-timestamp";
import { StatusIndicator } from "@/components/shared/status-indicator";
import {
  DeploymentStatusIndicator,
  formatDeploymentEnvironment,
  formatDeploymentProvider,
} from "@/features/deployments/components/deployment-status-badge";
import { IntegrationFormDialog } from "@/features/deployments/components/integration-form-dialog";
import { MaintenanceSection } from "@/features/maintenance/components/maintenance-section";
import { MonitorFormDialog } from "@/features/monitors/components/monitor-form-dialog";
import { MonitorControls } from "@/features/monitors/components/monitor-row-controls";
import { ProjectActionsBar } from "@/features/projects/components/project-actions-menu";
import {
  formatIncidentDuration,
  formatLatency,
  formatMonitorType,
  formatPercent,
} from "@/lib/formatting";
import { withSchemaSetupRedirect } from "@/server/db/schema-guard";
import { getProjectDetailById } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export default async function ProjectDetailPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const detail = await withSchemaSetupRedirect(() =>
    getProjectDetailById(projectId)
  );

  if (!detail) {
    notFound();
  }

  const {
    project,
    recentChecks,
    incidents,
    metrics24hByMonitor,
    deployments,
    deploymentIntegrations,
    maintenanceWindows,
  } = detail;

  return (
    <div className="space-y-8">
      {/* Unboxed Breadcrumb & Command Header */}
      <header className="border-b border-border pb-6 space-y-4">
        <nav
          aria-label="Breadcrumb"
          className="flex items-center gap-1.5 text-xs text-muted-foreground"
        >
          <Link
            href="/projects"
            className="hover:text-accent transition-colors"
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
              <StatusIndicator
                status={project.aggregated_status}
                sleepState={
                  (project.sleeping_monitor_count ?? 0) > 0 &&
                  project.sleeping_monitor_count === project.active_monitor_count
                    ? "sleeping"
                    : "none"
                }
                size="md"
              />
              {(project.sleeping_monitor_count ?? 0) > 0 &&
              project.sleeping_monitor_count !==
                project.active_monitor_count ? (
                <Link
                  href="/scheduling"
                  className="text-xs font-mono font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  {project.sleeping_monitor_count} sleeping
                </Link>
              ) : null}
              {(project.warming_up_monitor_count ?? 0) > 0 ? (
                <Link
                  href="/scheduling"
                  className="text-xs font-mono font-medium text-sky-600 dark:text-sky-400 hover:underline"
                >
                  {project.warming_up_monitor_count} warming up
                </Link>
              ) : null}
              {(project.active_maintenance_count ?? 0) > 0 ? (
                <span className="text-xs font-mono font-semibold text-amber-600 dark:text-amber-400">
                  In Maintenance
                </span>
              ) : null}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="font-mono text-foreground/90">{project.slug}</span>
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
            {project.tags && project.tags.length > 0 ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] font-mono text-muted-foreground">
                {project.tags.map((tag) => (
                  <span key={tag}>#{tag}</span>
                ))}
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button asChild type="button" variant="outline" size="sm">
              <Link href="/scheduling">
                <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sleep Schedules</span>
              </Link>
            </Button>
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
      </header>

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
                  <tr className="border-b border-border bg-card-elevated/60 text-muted-foreground">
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
                        className="hover:bg-muted/45 transition-colors"
                      >
                        <td className="px-5 py-4">
                          <Link
                            href={`/projects/${project.id}/monitors/${monitor.id}`}
                            className="text-sm font-semibold text-foreground hover:text-accent transition-colors"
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
                            {monitor.in_maintenance ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-amber-600 dark:text-amber-400 font-medium">
                                  Maintenance active
                                </span>
                              </>
                            ) : null}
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
                            sleepState={monitor.sleep_state}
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

      {/* Deployment History & Provider Integrations */}
      <section className="console-panel rounded-xl overflow-hidden">
        <div className="border-b border-border bg-card-elevated/60 px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="font-display text-sm font-semibold text-foreground flex items-center gap-2">
              <Rocket
                className="h-4 w-4 text-muted-foreground"
                aria-hidden="true"
              />
              <span>Deployment History &amp; Provider Integrations</span>
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              {deploymentIntegrations.length === 0
                ? "Connect Vercel or Render projects to track deployments alongside availability."
                : deploymentIntegrations
                    .map(
                      (i) =>
                        `${formatDeploymentProvider(i.provider)}: ${i.display_label} (${i.provider_project_id})`
                    )
                    .join(" · ")}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <IntegrationFormDialog
              projects={[
                { id: project.id, name: project.name, slug: project.slug },
              ]}
              defaultProjectId={project.id}
              trigger={
                <Button type="button" variant="outline" size="sm">
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Connect Provider</span>
                </Button>
              }
            />
            <Link
              href="/deployments"
              className="text-xs font-medium text-accent hover:underline whitespace-nowrap"
            >
              All Deployments
            </Link>
          </div>
        </div>

        {deployments.length === 0 ? (
          <div className="p-6 text-xs text-muted-foreground">
            No deployment events recorded for {project.name} yet. Connect your
            Vercel frontend or Render backend service ID above to associate
            provider deployments with this project.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="px-5 py-2.5 font-medium">Service</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Env</th>
                  <th className="px-4 py-2.5 font-medium">Branch &amp; Commit</th>
                  <th className="px-4 py-2.5 font-medium text-right">Time</th>
                  <th className="px-5 py-2.5 font-medium text-right">Links</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {deployments.slice(0, 12).map((dep) => (
                  <tr
                    key={dep.id}
                    className="hover:bg-muted/45 transition-colors"
                  >
                    <td className="px-5 py-3">
                      <span className="font-medium text-foreground">
                        {formatDeploymentProvider(dep.provider)}
                      </span>
                      {dep.integration_label ? (
                        <span className="ml-1.5 text-muted-foreground">
                          · {dep.integration_label}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">
                      <DeploymentStatusIndicator status={dep.status} />
                    </td>
                    <td className="px-4 py-3 text-muted-foreground capitalize">
                      {formatDeploymentEnvironment(dep.environment)}
                    </td>
                    <td className="px-4 py-3 max-w-xs">
                      <div className="flex items-center gap-2 font-mono text-[11px] text-foreground">
                        {dep.branch ? (
                          <span className="inline-flex items-center gap-1 truncate max-w-[120px]">
                            <GitBranch className="h-3 w-3 text-muted-foreground" />
                            {dep.branch}
                          </span>
                        ) : null}
                        {dep.commit_sha ? (
                          <span className="inline-flex items-center gap-1 text-muted-foreground">
                            <GitCommitHorizontal className="h-3 w-3" />
                            {dep.commit_sha.slice(0, 7)}
                          </span>
                        ) : null}
                      </div>
                      {dep.commit_message ? (
                        <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                          {dep.commit_message}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-right text-muted-foreground whitespace-nowrap">
                      <LocalTimestamp
                        iso={dep.completed_at ?? dep.last_event_at}
                      />
                    </td>
                    <td className="px-5 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2.5">
                        {dep.deployment_url ? (
                          <a
                            href={dep.deployment_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-accent hover:underline inline-flex items-center gap-1 font-medium"
                          >
                            <span>App</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : null}
                        {dep.inspector_url ? (
                          <a
                            href={dep.inspector_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
                          >
                            <span>Logs</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Scheduled Maintenance Windows */}
      <MaintenanceSection
        projectId={project.id}
        monitors={project.monitors}
        windows={maintenanceWindows}
      />

      {/* Project Incidents & Recent Checks Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="console-panel rounded-xl overflow-hidden">
          <div className="border-b border-border bg-card-elevated/60 px-5 py-4 flex items-center justify-between">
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
                  className="block px-5 py-3.5 hover:bg-muted/45 transition-colors"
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
                  {inc.correlatedDeployments &&
                  inc.correlatedDeployments.length > 0 ? (
                    <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400 font-mono">
                      Near deploy:{" "}
                      {formatDeploymentProvider(
                        inc.correlatedDeployments[0].deployment.provider
                      )}{" "}
                      (
                      {inc.correlatedDeployments[0].minutesBeforeIncident}m
                      before onset)
                    </p>
                  ) : null}
                </Link>
              ))}
            </div>
          )}
        </section>

        <section className="console-panel rounded-xl overflow-hidden">
          <div className="border-b border-border bg-card-elevated/60 px-5 py-4 flex items-center justify-between">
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
                    className="flex items-center justify-between gap-3 px-5 py-3 text-xs hover:bg-muted/45 transition-colors"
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
