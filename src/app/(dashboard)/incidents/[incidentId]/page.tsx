import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ArrowRight,
  ChevronRight,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  Rocket,
} from "lucide-react";
import { LocalTimestamp } from "@/components/shared/local-timestamp";
import {
  DeploymentStatusIndicator,
  formatDeploymentEnvironment,
  formatDeploymentProvider,
} from "@/features/deployments/components/deployment-status-badge";
import { formatIncidentDuration } from "@/lib/formatting";
import { withSchemaSetupRedirect } from "@/server/db/schema-guard";
import { getIncidentDetailById } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export default async function IncidentDetailPage({
  params,
}: {
  params: Promise<{ incidentId: string }>;
}) {
  const { incidentId } = await params;
  const incident = await withSchemaSetupRedirect(() =>
    getIncidentDetailById(incidentId)
  );

  if (!incident) {
    notFound();
  }

  const correlated = incident.correlatedDeployments ?? [];
  const recentDeploys = incident.recentProjectDeployments ?? [];

  return (
    <div className="space-y-8">
      <header className="border-b border-border pb-6 space-y-4">
        <nav
          aria-label="Breadcrumb"
          className="flex items-center gap-1.5 text-xs text-muted-foreground"
        >
          <Link
            href="/incidents"
            className="hover:text-accent transition-colors"
          >
            Incidents
          </Link>
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="text-foreground font-medium">
            {incident.project_name} / {incident.monitor_name}
          </span>
        </nav>

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground text-balance">
                {incident.project_name} — {incident.monitor_name}
              </h1>
              <span
                className={`text-sm font-semibold capitalize ${
                  incident.state === "open"
                    ? "text-rose-600 dark:text-rose-400"
                    : "text-emerald-600 dark:text-emerald-400"
                }`}
              >
                {incident.state}
              </span>
            </div>
            <p className="mt-2 text-xs text-muted-foreground font-mono tabular-nums">
              Reason: {incident.reason_code} · Duration:{" "}
              {formatIncidentDuration(
                incident.started_at,
                incident.resolved_at
              )}
            </p>
          </div>

          <Link
            href={`/projects/${incident.project_id}/monitors/${incident.monitor_id}`}
            className="group inline-flex items-center gap-1.5 text-xs font-medium text-accent hover:underline whitespace-nowrap shrink-0"
          >
            <span>Inspect Monitor Details</span>
            <ArrowRight
              className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </Link>
        </div>
      </header>

      {/* Unified 3-Stage Hairline Timeline Bar */}
      <div className="rounded-xl border border-border bg-card grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-border overflow-hidden">
        <div className="p-5">
          <p className="text-xs text-muted-foreground">
            01. Outage Started (First Failure)
          </p>
          <p className="mt-2 font-mono text-sm font-semibold tabular-nums text-foreground">
            <LocalTimestamp iso={incident.started_at} mode="full" />
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs text-muted-foreground">
            02. Confirmed (Threshold Reached)
          </p>
          <p className="mt-2 font-mono text-sm font-semibold tabular-nums text-foreground">
            <LocalTimestamp iso={incident.detected_at} mode="full" />
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs text-muted-foreground">03. Resolved At</p>
          <p className="mt-2 font-mono text-sm font-semibold tabular-nums text-foreground">
            {incident.resolved_at ? (
              <LocalTimestamp iso={incident.resolved_at} mode="full" />
            ) : (
              <span className="text-rose-600 dark:text-rose-400">
                Still open
              </span>
            )}
          </p>
        </div>
      </div>

      {/* Sanitized Diagnostic Summary */}
      <section className="console-panel rounded-xl p-6 space-y-2">
        <h2 className="font-display text-sm font-semibold text-foreground">
          Sanitized Diagnostic Summary
        </h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          {incident.summary}
        </p>
      </section>

      {/* Deployment & Incident Correlation */}
      <section className="console-panel rounded-xl overflow-hidden">
        <div className="border-b border-border bg-card-elevated/60 px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-semibold text-foreground flex items-center gap-2">
              <Rocket
                className="h-4 w-4 text-muted-foreground"
                aria-hidden="true"
              />
              <span>Deployment Correlation (60m Window)</span>
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Timing proximity between project deployments and outage onset —
              always verify provider logs before concluding root cause.
            </p>
          </div>
          <Link
            href="/deployments"
            className="text-xs font-medium text-accent hover:underline whitespace-nowrap"
          >
            View Deployment Timeline
          </Link>
        </div>

        {correlated.length > 0 ? (
          <div className="divide-y divide-border">
            {correlated.map((item) => (
              <div
                key={item.deployment.id}
                className="px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-foreground">
                      {formatDeploymentProvider(item.deployment.provider)}
                      {item.deployment.integration_label
                        ? ` · ${item.deployment.integration_label}`
                        : ""}
                    </span>
                    <DeploymentStatusIndicator status={item.deployment.status} />
                    <span className="text-muted-foreground capitalize">
                      {formatDeploymentEnvironment(item.deployment.environment)}
                    </span>
                    <span
                      className={
                        item.proximity === "high_proximity"
                          ? "font-mono text-[11px] font-semibold text-amber-600 dark:text-amber-400"
                          : "font-mono text-[11px] text-muted-foreground"
                      }
                    >
                      {item.minutesBeforeIncident}m before onset
                    </span>
                  </div>
                  <p className="text-muted-foreground">{item.note}</p>
                  <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-muted-foreground">
                    {item.deployment.branch ? (
                      <span className="inline-flex items-center gap-1">
                        <GitBranch className="h-3 w-3" />
                        {item.deployment.branch}
                      </span>
                    ) : null}
                    {item.deployment.commit_sha ? (
                      <span className="inline-flex items-center gap-1">
                        <GitCommitHorizontal className="h-3 w-3" />
                        {item.deployment.commit_sha.slice(0, 7)}
                      </span>
                    ) : null}
                    {item.deployment.commit_message ? (
                      <span className="truncate max-w-md">
                        {item.deployment.commit_message}
                      </span>
                    ) : null}
                  </div>
                </div>

                {item.deployment.inspector_url ? (
                  <a
                    href={item.deployment.inspector_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-accent hover:underline font-medium shrink-0"
                  >
                    <span>Provider Logs</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          <div className="p-5 space-y-2 text-xs text-muted-foreground">
            <p>
              No deployments were recorded for {incident.project_name} within 60
              minutes before this outage started.
            </p>
            {recentDeploys.length > 0 ? (
              <p className="font-mono text-[11px]">
                Most recent project deployment:{" "}
                {formatDeploymentProvider(recentDeploys[0].provider)} (
                {recentDeploys[0].status}) at{" "}
                <LocalTimestamp
                  iso={
                    recentDeploys[0].completed_at ??
                    recentDeploys[0].last_event_at
                  }
                  mode="full"
                />
                .
              </p>
            ) : null}
          </div>
        )}
      </section>

      {/* Notification Outbox Audit Log */}
      <section className="console-panel rounded-xl overflow-hidden">
        <div className="border-b border-border bg-card-elevated/60 px-5 py-4 flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold text-foreground">
            Notification Outbox History
          </h2>
          <span className="font-mono text-xs text-muted-foreground tabular-nums">
            {incident.notifications.length} event(s)
          </span>
        </div>

        {incident.notifications.length === 0 ? (
          <div className="p-6 text-xs text-muted-foreground">
            No notification events were queued for this incident (alerts may
            have been disabled, suppressed by an active maintenance window, or
            no alert email was configured).
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="px-5 py-2.5 font-medium">Event</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Recipient</th>
                  <th className="px-4 py-2.5 font-medium text-right">
                    Attempts
                  </th>
                  <th className="px-4 py-2.5 font-medium">
                    Provider ID / Error
                  </th>
                  <th className="px-5 py-2.5 font-medium text-right">Sent</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {incident.notifications.map((item) => (
                  <tr
                    key={item.id}
                    className="hover:bg-muted/45 transition-colors"
                  >
                    <td className="px-5 py-3 font-mono text-foreground whitespace-nowrap">
                      {item.event_type}
                    </td>
                    <td className="px-4 py-3 capitalize font-medium whitespace-nowrap">
                      <span
                        className={
                          item.delivery_status === "sent"
                            ? "text-emerald-600 dark:text-emerald-400"
                            : item.delivery_status === "failed"
                              ? "text-rose-600 dark:text-rose-400"
                              : "text-amber-600 dark:text-amber-400"
                        }
                      >
                        {item.delivery_status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {item.recipient}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-right text-foreground">
                      {item.attempt_count}
                    </td>
                    <td className="px-4 py-3 font-mono text-muted-foreground max-w-xs truncate">
                      {item.provider_message_id ?? item.last_error ?? "Queued"}
                    </td>
                    <td className="px-5 py-3 font-mono tabular-nums text-right text-muted-foreground whitespace-nowrap">
                      {item.sent_at ? (
                        <LocalTimestamp iso={item.sent_at} mode="full" />
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
