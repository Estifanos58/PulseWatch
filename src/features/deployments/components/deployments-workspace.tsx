"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import {
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  Pause,
  Play,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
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
import {
  deleteDeploymentIntegrationAction,
  toggleDeploymentIntegrationAction,
} from "@/features/deployments/actions";
import {
  DeploymentStatusIndicator,
  formatDeploymentEnvironment,
  formatDeploymentProvider,
} from "@/features/deployments/components/deployment-status-badge";
import { IntegrationFormDialog } from "@/features/deployments/components/integration-form-dialog";
import type {
  DeploymentEnvironment,
  DeploymentProvider,
  DeploymentStatus,
} from "@/lib/constants/monitoring";
import type { DeploymentsOverviewData } from "@/types/domain";

interface DeploymentsWorkspaceProps {
  data: DeploymentsOverviewData;
}

export function DeploymentsWorkspace({ data }: DeploymentsWorkspaceProps) {
  const router = useRouter();
  const [projectFilter, setProjectFilter] = React.useState<string>("all");
  const [providerFilter, setProviderFilter] = React.useState<
    "all" | DeploymentProvider
  >("all");
  const [statusFilter, setStatusFilter] = React.useState<
    "all" | DeploymentStatus
  >("all");
  const [envFilter, setEnvFilter] = React.useState<
    "all" | DeploymentEnvironment
  >("all");
  const [searchQuery, setSearchQuery] = React.useState("");
  const [busyId, setBusyId] = React.useState<string | null>(null);

  const filteredDeployments = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return data.deployments.filter((dep) => {
      if (projectFilter !== "all" && dep.project_id !== projectFilter) {
        return false;
      }
      if (providerFilter !== "all" && dep.provider !== providerFilter) {
        return false;
      }
      if (statusFilter !== "all" && dep.status !== statusFilter) {
        return false;
      }
      if (envFilter !== "all" && dep.environment !== envFilter) {
        return false;
      }
      if (!q) return true;
      return (
        dep.project_name.toLowerCase().includes(q) ||
        (dep.integration_label?.toLowerCase().includes(q) ?? false) ||
        (dep.branch?.toLowerCase().includes(q) ?? false) ||
        (dep.commit_sha?.toLowerCase().includes(q) ?? false) ||
        (dep.commit_message?.toLowerCase().includes(q) ?? false) ||
        dep.external_deployment_id.toLowerCase().includes(q)
      );
    });
  }, [
    data.deployments,
    projectFilter,
    providerFilter,
    statusFilter,
    envFilter,
    searchQuery,
  ]);

  const hasFilters =
    projectFilter !== "all" ||
    providerFilter !== "all" ||
    statusFilter !== "all" ||
    envFilter !== "all" ||
    searchQuery.trim().length > 0;

  const resetFilters = () => {
    setProjectFilter("all");
    setProviderFilter("all");
    setStatusFilter("all");
    setEnvFilter("all");
    setSearchQuery("");
  };

  const handleToggleIntegration = async (
    id: string,
    projectId: string,
    nextActive: boolean
  ) => {
    setBusyId(id);
    const res = await toggleDeploymentIntegrationAction(
      id,
      projectId,
      nextActive
    );
    setBusyId(null);
    if (!res.ok) {
      toast.error(res.error ?? "Failed to update integration.");
      return;
    }
    toast.success(nextActive ? "Integration resumed." : "Integration paused.");
    router.refresh();
  };

  const handleDeleteIntegration = async (
    id: string,
    projectId: string,
    label: string
  ) => {
    setBusyId(id);
    const res = await deleteDeploymentIntegrationAction(id, projectId);
    setBusyId(null);
    if (!res.ok) {
      toast.error(res.error ?? "Failed to remove integration.");
      return;
    }
    toast.success(`Disconnected "${label}".`);
    router.refresh();
  };

  const { stats } = data;

  return (
    <div className="space-y-8">
      {/* Unboxed Architectural Header */}
      <header className="border-b border-border pb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground text-balance">
            Deployments
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="font-mono tabular-nums text-foreground">
              {data.integrations.length} connected{" "}
              {data.integrations.length === 1 ? "integration" : "integrations"}
            </span>
          </div>
        </div>

        <IntegrationFormDialog
          projects={data.projects}
          trigger={
            <Button
              type="button"
              size="sm"
              disabled={data.projects.length === 0}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Connect Integration</span>
            </Button>
          }
        />
      </header>

      {/* Unified 5-Column Hairline-Divided KPI Band */}
      <section
        aria-label="Deployment summary metrics"
        className="rounded-xl border border-border bg-card grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-border overflow-hidden"
      >
        <div className="p-5 border-r lg:border-r-0 border-border">
          <p className="text-xs font-medium text-muted-foreground">
            Total Deployments
          </p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-foreground">
            <AnimatedNumber value={stats.total} />
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground">
            Across tracked projects
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-muted-foreground">
            Successful
          </p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
            <AnimatedNumber value={stats.successful} />
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground font-mono tabular-nums">
            {stats.successRatePercent !== null
              ? `${stats.successRatePercent}% success rate`
              : "No completed deploys"}
          </p>
        </div>

        <div className="p-5 border-r lg:border-r-0 border-border">
          <p className="text-xs font-medium text-muted-foreground">Failed</p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-rose-600 dark:text-rose-400">
            <AnimatedNumber value={stats.failed} />
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground font-mono tabular-nums">
            {stats.canceled} canceled
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-muted-foreground">
            Running Now
          </p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-accent">
            <AnimatedNumber value={stats.running} />
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground">
            Queued or building
          </p>
        </div>

        <div className="p-5 col-span-2 lg:col-span-1">
          <p className="text-xs font-medium text-muted-foreground">
            Latest Deployment
          </p>
          {stats.latestDeployment ? (
            <>
              <p className="mt-2 text-sm font-semibold text-foreground truncate">
                {stats.latestDeployment.project_name}
              </p>
              <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                <DeploymentStatusIndicator
                  status={stats.latestDeployment.status}
                />
                <span aria-hidden="true">·</span>
                <LocalTimestamp
                  iso={
                    stats.latestDeployment.completed_at ??
                    stats.latestDeployment.last_event_at
                  }
                  className="font-mono tabular-nums"
                />
              </div>
            </>
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">
              No deployments recorded yet
            </p>
          )}
        </div>
      </section>

      {/* Unified Provider & Environment Breakdowns (Zero Cards-Within-Cards) */}
      <section className="rounded-xl border border-border bg-card grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-border overflow-hidden">
        <div>
          <div className="px-5 py-3.5 border-b border-border bg-card-elevated/60">
            <h2 className="font-display text-sm font-semibold text-foreground">
              Provider Breakdown
            </h2>
          </div>
          <div className="grid grid-cols-2 divide-x divide-border">
            {(["vercel", "render"] as const).map((prov) => {
              const p = stats.byProvider[prov];
              return (
                <div key={prov} className="p-5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-foreground">
                      {formatDeploymentProvider(prov)}
                    </span>
                    <span className="font-mono text-lg font-semibold tabular-nums text-foreground">
                      {p.total}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] font-mono tabular-nums text-muted-foreground">
                    <span className="text-emerald-600 dark:text-emerald-400">
                      {p.successful} ok
                    </span>
                    {" · "}
                    <span
                      className={
                        p.failed > 0 ? "text-rose-600 dark:text-rose-400" : ""
                      }
                    >
                      {p.failed} failed
                    </span>
                    {p.running > 0 ? ` · ${p.running} active` : ""}
                  </p>
                </div>
              );
            })}
          </div>
        </div>

        <div>
          <div className="px-5 py-3.5 border-b border-border bg-card-elevated/60">
            <h2 className="font-display text-sm font-semibold text-foreground">
              Environment Breakdown
            </h2>
          </div>
          <div className="grid grid-cols-3 divide-x divide-border">
            {(["production", "staging", "preview"] as const).map((env) => {
              const e = stats.byEnvironment[env];
              return (
                <div key={env} className="p-5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-foreground">
                      {formatDeploymentEnvironment(env)}
                    </span>
                    <span className="font-mono text-lg font-semibold tabular-nums text-foreground">
                      {e.total}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] font-mono tabular-nums text-muted-foreground">
                    {e.successful} ok · {e.failed} err
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Filters & Deployment Activity Ledger */}
      <section className="space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-semibold tracking-tight text-foreground">
              Deployment Activity
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Normalized release timeline across tracked projects
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-52">
              <Search
                className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Branch, SHA, commit..."
                className="pl-8 pr-7 h-9 text-xs"
                aria-label="Search deployments"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 top-2.5 text-muted-foreground hover:text-foreground cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>

            <Select value={projectFilter} onValueChange={setProjectFilter}>
              <SelectTrigger className="w-[150px] h-9 text-xs">
                <SelectValue placeholder="Project" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Projects</SelectItem>
                {data.projects.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={providerFilter}
              onValueChange={(v) =>
                setProviderFilter(v as "all" | DeploymentProvider)
              }
            >
              <SelectTrigger className="w-[125px] h-9 text-xs">
                <SelectValue placeholder="Provider" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Providers</SelectItem>
                <SelectItem value="vercel">Vercel</SelectItem>
                <SelectItem value="render">Render</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={statusFilter}
              onValueChange={(v) =>
                setStatusFilter(v as "all" | DeploymentStatus)
              }
            >
              <SelectTrigger className="w-[125px] h-9 text-xs">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="ready">Succeeded</SelectItem>
                <SelectItem value="building">Running</SelectItem>
                <SelectItem value="queued">Queued</SelectItem>
                <SelectItem value="error">Failed</SelectItem>
                <SelectItem value="canceled">Canceled</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={envFilter}
              onValueChange={(v) =>
                setEnvFilter(v as "all" | DeploymentEnvironment)
              }
            >
              <SelectTrigger className="w-[135px] h-9 text-xs">
                <SelectValue placeholder="Environment" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Envs</SelectItem>
                <SelectItem value="production">Production</SelectItem>
                <SelectItem value="staging">Staging</SelectItem>
                <SelectItem value="preview">Preview</SelectItem>
              </SelectContent>
            </Select>

            {hasFilters ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={resetFilters}
                className="h-9 text-xs"
              >
                Reset
              </Button>
            ) : null}
          </div>
        </div>

        {filteredDeployments.length === 0 ? (
          <div className="console-panel rounded-xl border-dashed p-10 text-center space-y-2">
            <p className="font-display text-base font-semibold text-foreground">
              {data.deployments.length === 0
                ? "No deployments recorded yet"
                : "No deployments match the active filters"}
            </p>
            <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
              {data.deployments.length === 0
                ? "Connect a Vercel project or Render service below to organize deployment records by project."
                : "Adjust or clear the project, provider, status, or environment filters to see deployment activity."}
            </p>
          </div>
        ) : (
          <div className="console-panel rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-card-elevated/60 text-muted-foreground">
                    <th className="px-5 py-3 font-medium">
                      Project &amp; Service
                    </th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">Env</th>
                    <th className="px-4 py-3 font-medium">Source / Commit</th>
                    <th className="px-4 py-3 font-medium text-right">Updated</th>
                    <th className="px-5 py-3 font-medium text-right">Links</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  <AnimatePresence initial={false}>
                    {filteredDeployments.map((dep) => (
                      <motion.tr
                        key={dep.id}
                        initial={false}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.14, ease: CONSOLE_EASE }}
                        className="hover:bg-muted/45 transition-colors"
                      >
                        <td className="px-5 py-3.5">
                          <Link
                            href={`/projects/${dep.project_id}`}
                            className="font-semibold text-foreground hover:text-accent transition-colors"
                          >
                            {dep.project_name}
                          </Link>
                          <div className="mt-0.5 text-[11px] text-muted-foreground flex items-center gap-1.5">
                            <span className="font-medium text-foreground/85">
                              {formatDeploymentProvider(dep.provider)}
                            </span>
                            {dep.integration_label ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{dep.integration_label}</span>
                              </>
                            ) : null}
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">
                              {dep.external_deployment_id.slice(0, 16)}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-3.5">
                          <DeploymentStatusIndicator status={dep.status} />
                        </td>
                        <td className="px-4 py-3.5 text-muted-foreground capitalize whitespace-nowrap">
                          {formatDeploymentEnvironment(dep.environment)}
                        </td>
                        <td className="px-4 py-3.5 max-w-xs">
                          <div className="flex items-center gap-2 font-mono text-[11px] text-foreground">
                            {dep.branch ? (
                              <span className="inline-flex items-center gap-1 truncate max-w-[140px]">
                                <GitBranch
                                  className="h-3 w-3 text-muted-foreground shrink-0"
                                  aria-hidden="true"
                                />
                                {dep.branch}
                              </span>
                            ) : null}
                            {dep.commit_sha ? (
                              <span className="inline-flex items-center gap-1 text-muted-foreground">
                                <GitCommitHorizontal
                                  className="h-3 w-3 shrink-0"
                                  aria-hidden="true"
                                />
                                {dep.commit_sha.slice(0, 7)}
                              </span>
                            ) : null}
                          </div>
                          {dep.commit_message ? (
                            <p className="mt-0.5 text-[11px] text-muted-foreground truncate max-w-xs">
                              {dep.commit_message}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3.5 font-mono tabular-nums text-right text-muted-foreground whitespace-nowrap">
                          <LocalTimestamp
                            iso={dep.completed_at ?? dep.last_event_at}
                          />
                        </td>
                        <td className="px-5 py-3.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-3 justify-end">
                            {dep.deployment_url ? (
                              <a
                                href={dep.deployment_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-accent hover:underline font-medium"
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
                                className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
                              >
                                <span>Logs</span>
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            ) : null}
                          </div>
                        </td>
                      </motion.tr>
                    ))}
                  </AnimatePresence>
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Connected Provider Integrations */}
      <section className="console-panel rounded-xl overflow-hidden">
        <div className="border-b border-border bg-card-elevated/60 px-5 py-4 flex items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-sm font-semibold text-foreground">
              Connected Provider Integrations
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              One project can bind both a Vercel frontend and Render backend
            </p>
          </div>
          <span className="font-mono text-xs text-muted-foreground tabular-nums">
            {data.integrations.length}
          </span>
        </div>

        {data.integrations.length === 0 ? (
          <div className="p-6 text-xs text-muted-foreground">
            No Vercel or Render integrations registered yet. Click{" "}
            <span className="font-medium text-foreground">
              Connect Integration
            </span>{" "}
            to bind a provider project/service ID.
          </div>
        ) : (
          <div className="divide-y divide-border">
            {data.integrations.map((int) => (
              <div
                key={int.id}
                className="px-5 py-3.5 flex items-center justify-between gap-3 text-xs hover:bg-muted/35 transition-colors"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Link
                      href={`/projects/${int.project_id}`}
                      className="font-semibold text-foreground hover:text-accent transition-colors"
                    >
                      {int.project_name}
                    </Link>
                    <span aria-hidden="true" className="text-muted-foreground">
                      /
                    </span>
                    <span className="text-foreground/90">
                      {int.display_label}
                    </span>
                    {!int.is_active ? (
                      <span className="text-amber-600 dark:text-amber-400 font-medium">
                        (Paused)
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-[11px] font-mono text-muted-foreground truncate">
                    {formatDeploymentProvider(int.provider)} ·{" "}
                    {int.provider_project_id} · Default:{" "}
                    {int.default_environment}
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busyId === int.id}
                    onClick={() =>
                      handleToggleIntegration(
                        int.id,
                        int.project_id,
                        !int.is_active
                      )
                    }
                    aria-label={
                      int.is_active
                        ? "Pause integration"
                        : "Resume integration"
                    }
                  >
                    {int.is_active ? (
                      <Pause className="h-3.5 w-3.5" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busyId === int.id}
                    onClick={() =>
                      handleDeleteIntegration(
                        int.id,
                        int.project_id,
                        int.display_label
                      )
                    }
                    aria-label="Remove integration"
                    className="text-muted-foreground hover:text-rose-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
