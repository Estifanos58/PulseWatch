import Link from "next/link";
import { ArrowRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LocalTimestamp } from "@/components/shared/local-timestamp";
import { StatusIndicator } from "@/components/shared/status-indicator";
import { ProjectActionsBar } from "@/features/projects/components/project-actions-menu";
import { ProjectFormDialog } from "@/features/projects/components/project-form-dialog";
import { getDashboardSummary } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export default async function ProjectsPage() {
  const summary = await getDashboardSummary({ includeArchived: true });
  const activeProjects = summary.projects.filter((p) => !p.archived_at);
  const archivedProjects = summary.projects.filter((p) => Boolean(p.archived_at));

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-border pb-5">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-foreground">
            Projects
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">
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
      </div>

      {activeProjects.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card p-10 text-center">
          <h2 className="font-display text-base font-semibold text-foreground">
            No active projects
          </h2>
          <p className="mt-1.5 text-sm text-muted-foreground max-w-md mx-auto">
            Create a project for each deployed web application and attach
            independent monitors for its frontend, backend API, and health
            endpoints.
          </p>
          <div className="mt-5">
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
        <div className="rounded-lg border border-border bg-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="px-5 py-3 font-medium">Project</th>
                  <th className="px-4 py-3 font-medium">Aggregated Status</th>
                  <th className="px-4 py-3 font-medium text-right">Monitors</th>
                  <th className="px-4 py-3 font-medium">Public API</th>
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
                    className="hover:bg-muted/40 transition-colors"
                  >
                    <td className="px-5 py-3.5">
                      <Link
                        href={`/projects/${project.id}`}
                        className="font-display text-sm font-semibold text-foreground hover:text-primary transition-colors"
                      >
                        {project.name}
                      </Link>
                      <div className="mt-0.5 text-[11px] text-muted-foreground flex items-center gap-1.5">
                        <span className="font-mono">{project.slug}</span>
                        {project.description ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate max-w-xs">
                              {project.description}
                            </span>
                          </>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <StatusIndicator status={project.aggregated_status} />
                    </td>
                    <td className="px-4 py-3.5 font-mono tabular-nums text-right text-foreground">
                      {project.active_monitor_count}/{project.monitors.length}
                    </td>
                    <td className="px-4 py-3.5 text-muted-foreground">
                      {project.is_public ? "Published" : "Private"}
                    </td>
                    <td className="px-4 py-3.5 font-mono tabular-nums text-right text-muted-foreground whitespace-nowrap">
                      <LocalTimestamp iso={project.last_checked_at} />
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <div className="inline-flex items-center gap-3 justify-end">
                        <ProjectActionsBar project={project} />
                        <Link
                          href={`/projects/${project.id}`}
                          className="text-primary hover:underline inline-flex items-center gap-1 font-medium whitespace-nowrap"
                        >
                          <span>Open</span>
                          <ArrowRight className="h-3.5 w-3.5" />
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
          <div className="rounded-lg border border-border bg-card divide-y divide-border">
            {archivedProjects.map((project) => (
              <div
                key={project.id}
                className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-5 py-3.5"
              >
                <div>
                  <Link
                    href={`/projects/${project.id}`}
                    className="text-sm font-medium text-muted-foreground hover:text-foreground"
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
