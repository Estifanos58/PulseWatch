import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, ChevronRight, Moon, Sunrise } from "lucide-react";
import { LocalTimestamp } from "@/components/shared/local-timestamp";
import { StatusIndicator } from "@/components/shared/status-indicator";
import { MonitorAnalyticsView } from "@/features/analytics/components/monitor-analytics-view";
import { MonitorControls } from "@/features/monitors/components/monitor-row-controls";
import {
  formatIncidentDuration,
  formatMonitorType,
} from "@/lib/formatting";
import { withSchemaSetupRedirect } from "@/server/db/schema-guard";
import { getMonitorDetailById } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export default async function MonitorDetailPage({
  params,
}: {
  params: Promise<{ projectId: string; monitorId: string }>;
}) {
  const { projectId, monitorId } = await params;
  const detail = await withSchemaSetupRedirect(() =>
    getMonitorDetailById(monitorId)
  );

  if (!detail || detail.project.id !== projectId) {
    notFound();
  }

  const { project, monitor, metricsByWindow, recentChecks, incidents } = detail;

  return (
    <div className="space-y-8">
      {/* Unboxed Breadcrumb & Telemetry Header */}
      <header className="border-b border-border pb-6 space-y-4">
        <nav
          aria-label="Breadcrumb"
          className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
        >
          <Link
            href="/projects"
            className="hover:text-accent transition-colors"
          >
            Projects
          </Link>
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          <Link
            href={`/projects/${project.id}`}
            className="hover:text-accent transition-colors"
          >
            {project.name}
          </Link>
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="text-foreground font-medium">{monitor.name}</span>
        </nav>

        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground text-balance">
                {monitor.name}
              </h1>
              <StatusIndicator
                status={monitor.effective_status}
                stale={monitor.is_stale}
                sleepState={monitor.sleep_state}
                size="md"
              />
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>{formatMonitorType(monitor.type)}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-foreground">
                {monitor.http_method} {monitor.display_target}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Last check:{" "}
                <LocalTimestamp
                  iso={monitor.last_checked_at}
                  className="font-mono tabular-nums text-foreground"
                />
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Last success:{" "}
                <LocalTimestamp
                  iso={monitor.last_succeeded_at}
                  className="font-mono tabular-nums text-foreground"
                />
              </span>
            </div>
          </div>

          <div className="shrink-0">
            <MonitorControls monitor={monitor} redirectAfterDelete />
          </div>
        </div>
      </header>

      {/* Active Scheduled Service Sleep, Provider Transition, or Warm-up Banner */}
      {monitor.sleep_state === "sleeping" ? (
        <div
          role="status"
          className="rounded-xl border border-indigo-500/35 bg-indigo-500/10 px-5 py-4 flex items-start justify-between gap-4 text-xs text-indigo-800 dark:text-indigo-200"
        >
          <div className="flex items-start gap-3">
            <Moon className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <p className="font-semibold">
                Scheduled Service Sleep Active (
                {monitor.sleep_schedule_name ?? "Sleep Window"})
              </p>
              <p className="mt-1 opacity-90 leading-relaxed">
                Health checks are intentionally paused until{" "}
                <LocalTimestamp
                  iso={monitor.sleep_resume_at}
                  mode="full"
                  className="font-mono font-medium"
                />{" "}
                so idle services can remain asleep without triggering false
                outage alerts.
              </p>
            </div>
          </div>
          <Link
            href="/scheduling"
            className="font-medium underline shrink-0 whitespace-nowrap"
          >
            Manage Schedule
          </Link>
        </div>
      ) : monitor.sleep_state === "suspending" ? (
        <div
          role="status"
          className="rounded-xl border border-indigo-500/35 bg-indigo-500/10 px-5 py-4 flex items-start justify-between gap-4 text-xs text-indigo-800 dark:text-indigo-200"
        >
          <div className="flex items-start gap-3">
            <Moon className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <p className="font-semibold">
                Suspending Service via Render API (
                {monitor.sleep_schedule_name ?? "Sleep Window"})
              </p>
              <p className="mt-1 opacity-90 leading-relaxed">
                Health checks are paused while PulseWatch verifies Render
                suspension completion.
              </p>
            </div>
          </div>
          <Link
            href="/scheduling"
            className="font-medium underline shrink-0 whitespace-nowrap"
          >
            Manage Schedule
          </Link>
        </div>
      ) : monitor.sleep_state === "resuming" ? (
        <div
          role="status"
          className="rounded-xl border border-sky-500/35 bg-sky-500/10 px-5 py-4 flex items-start justify-between gap-4 text-xs text-sky-800 dark:text-sky-200"
        >
          <div className="flex items-start gap-3">
            <Sunrise className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <p className="font-semibold">
                Resuming Service via Render API (
                {monitor.sleep_schedule_name ?? "Wake Transition"})
              </p>
              <p className="mt-1 opacity-90 leading-relaxed">
                Waiting for Render to confirm the service is active before
                starting the warm-up grace window and health checks.
              </p>
            </div>
          </div>
          <Link
            href="/scheduling"
            className="font-medium underline shrink-0 whitespace-nowrap"
          >
            Manage Schedule
          </Link>
        </div>
      ) : monitor.sleep_state === "warming_up" ? (
        <div
          role="status"
          className="rounded-xl border border-sky-500/35 bg-sky-500/10 px-5 py-4 flex items-start justify-between gap-4 text-xs text-sky-800 dark:text-sky-200"
        >
          <div className="flex items-start gap-3">
            <Sunrise className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <p className="font-semibold">
                Service Warming Up (
                {monitor.sleep_schedule_name ?? "Post-Sleep Recovery"})
              </p>
              <p className="mt-1 opacity-90 leading-relaxed">
                Checks have resumed; cold-start startup errors are suppressed
                until{" "}
                <LocalTimestamp
                  iso={monitor.warmup_until}
                  mode="full"
                  className="font-mono font-medium"
                />
                .
              </p>
            </div>
          </div>
          <Link
            href="/scheduling"
            className="font-medium underline shrink-0 whitespace-nowrap"
          >
            View Schedule
          </Link>
        </div>
      ) : null}

      {/* Explicit Stale Data Warning */}
      {monitor.is_stale &&
      monitor.is_active &&
      monitor.sleep_state !== "sleeping" &&
      monitor.sleep_state !== "suspending" &&
      monitor.sleep_state !== "resuming" ? (
        <div
          role="status"
          className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-5 py-4 flex items-start gap-3 text-xs text-amber-800 dark:text-amber-300"
        >
          <AlertTriangle
            className="h-4 w-4 shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <div>
            <p className="font-semibold">
              Monitoring data is stale — represented conservatively as Unknown
            </p>
            <p className="mt-1 text-amber-700/90 dark:text-amber-300/80 leading-relaxed">
              No completed check has been recorded within the freshness window (
              {monitor.stale_after_seconds}s = 3 × {monitor.interval_seconds}s
              interval). Verify your Supabase Cron job or run a manual check.
            </p>
          </div>
        </div>
      ) : null}

      {/* Unified 6-Column Hairline Configuration Bar */}
      <div className="rounded-xl border border-border bg-card grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y lg:divide-y-0 divide-x divide-border overflow-hidden">
        <div className="px-4 py-3.5">
          <p className="text-[11px] text-muted-foreground">Interval</p>
          <p className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-foreground">
            {monitor.interval_seconds}s
          </p>
        </div>
        <div className="px-4 py-3.5">
          <p className="text-[11px] text-muted-foreground">Timeout</p>
          <p className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-foreground">
            {monitor.timeout_ms} ms
          </p>
        </div>
        <div className="px-4 py-3.5">
          <p className="text-[11px] text-muted-foreground">Slow Threshold</p>
          <p className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-foreground">
            {monitor.slow_threshold_ms} ms
          </p>
        </div>
        <div className="px-4 py-3.5">
          <p className="text-[11px] text-muted-foreground">Expected HTTP</p>
          <p className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-foreground">
            {monitor.expected_status_codes?.length
              ? monitor.expected_status_codes.join(", ")
              : "Any 2xx"}
          </p>
        </div>
        <div className="px-4 py-3.5">
          <p className="text-[11px] text-muted-foreground">Down / Recovery</p>
          <p className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-foreground">
            {monitor.failure_threshold} fail / {monitor.recovery_threshold} ok
          </p>
        </div>
        <div className="px-4 py-3.5">
          <p className="text-[11px] text-muted-foreground">Current Streak</p>
          <p className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-foreground">
            {monitor.consecutive_failures > 0
              ? `${monitor.consecutive_failures} failed`
              : `${monitor.consecutive_successes} passed`}
          </p>
        </div>
      </div>

      {/* 24h / 7d / 30d Analytics + Chart + Check Ledger */}
      <MonitorAnalyticsView
        metricsByWindow={metricsByWindow}
        recentChecks={recentChecks}
        slowThresholdMs={monitor.slow_threshold_ms}
      />

      {/* Monitor Incident History */}
      <section className="console-panel rounded-xl overflow-hidden">
        <div className="border-b border-border bg-card-elevated/60 px-5 py-4 flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold text-foreground">
            Incident History
          </h2>
          <span className="font-mono text-xs text-muted-foreground tabular-nums">
            {incidents.length} recorded
          </span>
        </div>

        {incidents.length === 0 ? (
          <div className="p-6 text-xs text-muted-foreground">
            No confirmed incidents have occurred for this monitor.
          </div>
        ) : (
          <div className="divide-y divide-border">
            {incidents.map((inc) => (
              <Link
                key={inc.id}
                href={`/incidents/${inc.id}`}
                className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-5 py-4 hover:bg-muted/45 transition-colors"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs">
                    <span
                      className={`font-semibold capitalize ${
                        inc.state === "open"
                          ? "text-rose-600 dark:text-rose-400"
                          : "text-emerald-600 dark:text-emerald-400"
                      }`}
                    >
                      {inc.state}
                    </span>
                    <span className="text-muted-foreground">·</span>
                    <span className="font-mono text-foreground">
                      {inc.reason_code}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1 truncate">
                    {inc.summary}
                  </p>
                </div>
                <div className="text-xs font-mono tabular-nums text-muted-foreground shrink-0">
                  <span>
                    Duration:{" "}
                    {formatIncidentDuration(inc.started_at, inc.resolved_at)}
                  </span>
                  <span className="mx-2">·</span>
                  <LocalTimestamp iso={inc.detected_at} mode="full" />
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
