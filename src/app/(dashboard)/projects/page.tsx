import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LocalTimestamp } from "@/components/shared/local-timestamp";
import { StatusIndicator } from "@/components/shared/status-indicator";
import {
  DeploymentStatusIndicator,
  formatDeploymentProvider,
} from "@/features/deployments/components/deployment-status-badge";
import { ProjectActionsBar } from "@/features/projects/components/project-actions-menu";
import { ProjectFormDialog } from "@/features/projects/components/project-form-dialog";
import { withSchemaSetupRedirect } from "@/server/db/schema-guard";
import { getDashboardSummary } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Projects",
  description:
    "Manage monitored projects, component health endpoints, deployment bindings, and public status visibility.",
};

export default async function ProjectsPage() {
  const summary = await withSchemaSetupRedirect(() =>
    getDashboardSummary({ includeArchived: true })
  );
  const activeProjects = summary.projects.filter((p) => !p.archived_at);
  const archivedProjects = summary.projects.filter((p) =>
    Boolean(p.archived_at)
  );

  return (
    <div className="space-y-8">
      <header className="border-b border-border pb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground text-balance">
            Projects
          </h1>
          <p className="mt-1.5 text-xs text-muted-foreground font-mono tabular-nums">
            {activeProjects.length} active · {archivedProjects.length} archived
          </p>
        </div>

        <ProjectFormDialog
          mode="create"
          trigger={
            <Button type="button" size="sm">
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Add Project</span>
            </Button>
          }
        />
      </header>

      {activeProjects.length === 0 ? (
        <div className="console-panel rounded-xl border-dashed p-12 text-center">
          <h2 className="font-display text-lg font-semibold text-foreground">
            No active projects
          </h2>
          <p className="mt-2 text-sm text-muted-foreground max-w-md mx-auto leading-relaxed">
            Create a project for each deployed web application and attach
            independent monitors for its frontend, backend API, and health
            endpoints.
          </p>
          <div className="mt-6">
            <ProjectFormDialog
              mode="create"
              trigger={
                <Button type="button">
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Create Project</span>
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
                  <th className="px-5 py-3 font-medium">Project</th>
                  <th className="px-4 py-3 font-medium">Environment</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Latest Deploy</th>
                  <th className="px-4 py-3 font-medium text-right">Monitors</th>
                  <th className="px-4 py-3 font-medium text-right">
                    Last Checked
                  </th>
                  <th className="px-5 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {activeProjects.map((project) => (
                  <tr
                    key={project.id}
                    className="hover:bg-muted/45 transition-colors"
                  >
                    <td className="px-5 py-4">
                      <Link
                        href={`/projects/${project.id}`}
                        className="font-display text-sm font-semibold text-foreground hover:text-accent transition-colors"
                      >
                        {project.name}
                      </Link>
                      <div className="mt-0.5 text-[11px] text-muted-foreground flex flex-wrap items-center gap-1.5">
                        <span className="font-mono">{project.slug}</span>
                        {project.category ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{project.category}</span>
                          </>
                        ) : null}
                        {project.tags && project.tags.length > 0 ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">
                              {project.tags.slice(0, 3).map((t) => `#${t}`).join(" ")}
                            </span>
                          </>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-4 py-4 capitalize text-muted-foreground whitespace-nowrap">
                      {project.environment ?? "production"}
                    </td>
                    <td className="px-4 py-4">
                      <StatusIndicator status={project.aggregated_status} />
                    </td>
                    <td className="px-4 py-4 whitespace-nowrap">
                      {project.latest_deployment ? (
                        <div className="flex items-center gap-1.5">
                          <DeploymentStatusIndicator
                            status={project.latest_deployment.status}
                          />
                          <span className="text-[11px] text-muted-foreground">
                            ({formatDeploymentProvider(project.latest_deployment.provider)})
                          </span>
                        </div>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="px-4 py-4 font-mono tabular-nums text-right text-foreground">
                      {project.active_monitor_count}/{project.monitors.length}
                    </td>
                    <td className="px-4 py-4 font-mono tabular-nums text-right text-muted-foreground whitespace-nowrap">
                      <LocalTimestamp iso={project.last_checked_at} />
                    </td>
                    <td className="px-5 py-4 text-right">
                      <div className="inline-flex items-center gap-3 justify-end">
                        <ProjectActionsBar project={project} />
                        <Link
                          href={`/projects/${project.id}`}
                          className="group text-accent hover:underline inline-flex items-center gap-1 font-medium whitespace-nowrap"
                        >
                          <span>Open</span>
                          <ArrowRight className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {archivedProjects.length > 0 ? (
        <section className="space-y-3">
          <h2 className="font-display text-sm font-semibold text-muted-foreground">
            Archived Projects ({archivedProjects.length})
          </h2>
          <div className="console-panel rounded-xl overflow-hidden divide-y divide-border">
            {archivedProjects.map((project) => (
              <div
                key={project.id}
                className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-5 py-4 hover:bg-muted/30 transition-colors"
              >
                <div>
                  <Link
                    href={`/projects/${project.id}`}
                    className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
                  >
                    {project.name}
                  </Link>
                  <p className="text-xs text-muted-foreground font-mono mt-0.5">
                    {project.slug} · Archived{" "}
                    <LocalTimestamp iso={project.archived_at} />
                  </p>
                </div>
                <ProjectActionsBar project={project} />
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
