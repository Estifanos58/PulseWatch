import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { CopyButton } from "@/components/shared/copy-button";
import { LocalTimestamp } from "@/components/shared/local-timestamp";
import { SettingsForm } from "@/features/notifications/components/settings-form";
import { formatDurationMs } from "@/lib/formatting";
import { requireOwnerPage } from "@/server/auth/owner";
import { getAppBaseUrl, getEnvReadiness } from "@/server/env";
import {
  getNotificationSettings,
  getRecentMonitoringRuns,
} from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const [owner, settings, recentRuns] = await Promise.all([
    requireOwnerPage(),
    getNotificationSettings(),
    getRecentMonitoringRuns(10),
  ]);

  const readiness = getEnvReadiness();
  let baseUrl = "https://your-pulsewatch-domain";
  let copyableEndpoint = "/api/public/v1/status";
  try {
    baseUrl = getAppBaseUrl();
    copyableEndpoint = `${baseUrl}/api/public/v1/status`;
  } catch {
    baseUrl = "https://your-pulsewatch-domain (set APP_BASE_URL)";
  }

  return (
    <div className="space-y-8">
      <section className="console-panel rounded-xl p-6">
        <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground text-balance">
          Settings &amp; Operations
        </h1>
        <p className="mt-1.5 text-xs text-muted-foreground">
          Alert preferences, Resend delivery verification, scheduler history,
          and public API reference.
        </p>
      </section>

      {/* Email Notifications & Test Email */}
      <SettingsForm
        settings={settings}
        resendConfigured={readiness.resendConfigured}
      />

      {/* Public Status API Reference */}
      <section className="console-panel rounded-xl p-6 space-y-4">
        <div>
          <h2 className="font-display text-base font-semibold text-foreground">
            Public Status API (v1)
          </h2>
          <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
            Read-only endpoint for your developer portfolio. Only explicitly
            published projects and components are included; monitor URLs,
            credentials, and raw diagnostics are never exposed.
          </p>
        </div>

        <div className="rounded-lg border border-border bg-background/80 px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <code className="font-mono text-xs text-foreground break-all">
            GET {baseUrl}/api/public/v1/status
          </code>
          <div className="flex items-center gap-2 shrink-0">
            <CopyButton value={copyableEndpoint} label="Copy URL" />
            <Link
              href="/api/public/v1/status"
              target="_blank"
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline whitespace-nowrap shrink-0"
            >
              <span>Inspect JSON</span>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </section>

      {/* Automated Scheduler History */}
      <section className="console-panel rounded-xl overflow-hidden">
        <div className="border-b border-border bg-card-elevated/40 px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-semibold text-foreground">
              Recent Monitoring Runs
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Endpoint:{" "}
              <code className="font-mono text-foreground">
                POST /api/internal/monitor/run
              </code>{" "}
              · Cron Secret:{" "}
              <span
                className={
                  readiness.cronSecretConfigured
                    ? "text-emerald-600 dark:text-emerald-400 font-medium"
                    : "text-amber-600 dark:text-amber-400 font-medium"
                }
              >
                {readiness.cronSecretConfigured
                  ? "Configured"
                  : "Not configured"}
              </span>
            </p>
          </div>
          <span className="text-xs text-muted-foreground font-mono">
            Setup script: supabase/cron_setup.sql
          </span>
        </div>

        {recentRuns.length === 0 ? (
          <div className="p-6 text-xs text-muted-foreground">
            No monitoring runs recorded yet. Configure Supabase Cron + pg_net
            using <code className="font-mono">supabase/cron_setup.sql</code> or
            trigger a manual check from any monitor page.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="px-5 py-2.5 font-medium">Started</th>
                  <th className="px-4 py-2.5 font-medium">Source</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium text-right">
                    Processed / Due
                  </th>
                  <th className="px-4 py-2.5 font-medium text-right">
                    Passed / Failed
                  </th>
                  <th className="px-5 py-2.5 font-medium text-right">
                    Duration
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {recentRuns.map((run) => {
                  const durationMs =
                    run.finished_at && run.started_at
                      ? Date.parse(run.finished_at) - Date.parse(run.started_at)
                      : null;
                  return (
                    <tr
                      key={run.id}
                      className="hover:bg-primary/[0.04] transition-colors"
                    >
                      <td className="px-5 py-3 font-mono tabular-nums text-foreground whitespace-nowrap">
                        <LocalTimestamp iso={run.started_at} mode="full" />
                      </td>
                      <td className="px-4 py-3 capitalize text-muted-foreground">
                        {run.trigger_source}
                      </td>
                      <td className="px-4 py-3 capitalize font-medium text-foreground">
                        {run.status}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-right text-foreground">
                        {run.monitors_processed}/{run.monitors_due}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-right text-muted-foreground">
                        {run.checks_succeeded} / {run.checks_failed}
                      </td>
                      <td className="px-5 py-3 font-mono tabular-nums text-right text-muted-foreground">
                        {durationMs !== null
                          ? formatDurationMs(durationMs)
                          : "Running"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Access Mode */}
      <section className="console-panel rounded-xl p-6 space-y-2">
        <h2 className="font-display text-sm font-semibold text-foreground">
          Direct Console Access
        </h2>
        <p className="text-xs text-muted-foreground leading-relaxed">
          Sign-in is disabled for this workspace ({owner.email}). Server-only
          database keys, email API keys, and the{" "}
          <code className="font-mono text-foreground">MONITOR_CRON_SECRET</code>{" "}
          bearer token remain strictly on the server.
        </p>
      </section>
    </div>
  );
}
