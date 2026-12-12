import type { Metadata } from "next";
import Link from "next/link";
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  Clock,
  Database,
  Radar,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { CopyButton } from "@/components/shared/copy-button";
import { ThemeToggle } from "@/components/shared/theme-toggle";
import { PRIVATE_NOINDEX_ROBOTS } from "@/lib/seo";
import { getEnvReadiness } from "@/server/env";
import { getOperationalHealthSummary } from "@/server/health/status";
import { isMissingSchemaError } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Environment & Infrastructure Setup",
  description:
    "Verify database connectivity, scheduled monitoring, and alert delivery readiness in the PulseWatch setup console.",
  robots: PRIVATE_NOINDEX_ROBOTS,
};

export default async function SetupPage() {
  const readiness = getEnvReadiness();
  const health = await getOperationalHealthSummary();
  const isSchemaMissing =
    health.database.status === "error" &&
    isMissingSchemaError({ message: health.database.error ?? "" });

  const envChecks = [
    {
      name: "NEXT_PUBLIC_SUPABASE_URL",
      scope: "Public",
      required: true,
      configured: !readiness.missingCoreVars.includes(
        "NEXT_PUBLIC_SUPABASE_URL"
      ),
      detail: null as string | null,
      purpose: "Supabase project URL for PostgreSQL API connections",
    },
    {
      name: "SUPABASE_SECRET_KEY",
      scope: "Server-only",
      required: true,
      configured: readiness.supabaseKeySource !== "none",
      detail:
        readiness.supabaseKeySource === "SUPABASE_SERVICE_ROLE_KEY"
          ? "Using deprecated SUPABASE_SERVICE_ROLE_KEY fallback"
          : null,
      purpose:
        "Canonical server-only Supabase secret key for monitoring engine & SQL RPCs",
    },
    {
      name: "APP_BASE_URL",
      scope: "Server-only",
      required: readiness.isProduction,
      configured: readiness.appBaseUrlValidForEnv,
      detail:
        readiness.appBaseUrlConfigured && !readiness.appBaseUrlValidForEnv
          ? "Must be a public HTTPS URL in production"
          : null,
      purpose:
        "Canonical deployment base URL used in alert email links and scheduler routing",
    },
    {
      name: "MONITOR_CRON_SECRET",
      scope: "Server-only",
      required: readiness.isProduction && readiness.schedulingEnabled,
      configured: readiness.cronSecretConfigured,
      detail: !readiness.schedulingEnabled
        ? "Scheduling disabled via ENABLE_SCHEDULED_MONITORING=false"
        : null,
      purpose:
        "High-entropy bearer token (>=16 chars) authenticating POST /api/internal/monitor/run",
    },
    {
      name: "ADMIN_ALERT_EMAIL",
      scope: "Server-only",
      required: false,
      configured: readiness.alertRecipientConfigured,
      detail:
        readiness.alertRecipientConfigured &&
        !process.env.ADMIN_ALERT_EMAIL?.trim()
          ? "Falling back to OWNER_EMAIL"
          : null,
      purpose:
        "Default recipient email address for outage and recovery notifications",
    },
    {
      name: "RESEND_API_KEY & ALERT_FROM_EMAIL",
      scope: "Server-only",
      required: false,
      configured: readiness.resendConfigured,
      detail: null,
      purpose: "Live outage, recovery, and test email delivery via Resend",
    },
    {
      name: "RENDER_API_KEY",
      scope: "Server-only",
      required: false,
      configured: readiness.renderApiConfigured,
      detail: null,
      purpose:
        "Optional server-only token for opt-in Render service suspend/resume scheduling",
    },
  ];

  const liveChecks = [
    {
      name: "PostgreSQL Connectivity",
      verified: health.database.status === "connected",
      statusLabel:
        health.database.status === "connected"
          ? `Connected (${health.database.latencyMs ?? 1} ms)`
          : isSchemaMissing
            ? "Migrations pending"
            : health.database.status === "unconfigured"
              ? "Not configured"
              : "Connection failed",
      detail: isSchemaMissing
        ? "Supabase is reachable, but the public.projects table was not found in the schema cache. Apply all seven SQL migrations in Step 03 inside your Supabase SQL Editor, then refresh this page."
        : (health.database.error ??
          "Live query against public.projects succeeded."),
    },
    {
      name: "Scheduled Monitoring Execution",
      verified: health.scheduler.status === "healthy",
      statusLabel:
        health.scheduler.status === "healthy"
          ? "Active & healthy"
          : health.scheduler.status === "never_run"
            ? "Never executed"
            : health.scheduler.status === "stale"
              ? `Stale (${health.scheduler.minutesSinceLastSuccess ?? "?"}m ago)`
              : health.scheduler.status === "failing"
                ? "Failing"
                : health.scheduler.status === "disabled"
                  ? "Disabled"
                  : "Not configured",
      detail: health.scheduler.lastSuccessfulRunAt
        ? `Last successful cron run completed at ${health.scheduler.lastSuccessfulRunAt}.`
        : "No completed pg_cron monitoring run recorded yet. Configuring env vars alone does not verify pg_cron delivery.",
    },
    {
      name: "Email Delivery Pipeline",
      verified: health.notifications.lastVerifiedTestEmailStatus === "sent",
      statusLabel:
        health.notifications.lastVerifiedTestEmailStatus === "sent"
          ? "Verified via test email"
          : health.notifications.emailProviderConfigured
            ? "Configured (unverified)"
            : "Not configured",
      detail: health.notifications.lastVerifiedTestEmailAt
        ? `Last test email (${health.notifications.lastVerifiedTestEmailStatus ?? "unknown"}) at ${health.notifications.lastVerifiedTestEmailAt}. Queue: ${health.notifications.pendingCount} pending, ${health.notifications.failedCount} failed, ${health.notifications.stuckSendingCount} stuck.`
        : `No live Resend test email verified yet. Send a test alert from Settings once connected. Queue: ${health.notifications.pendingCount} pending, ${health.notifications.failedCount} failed, ${health.notifications.stuckSendingCount} stuck.`,
    },
  ];

  const configuredEnvCount = envChecks.filter((c) => c.configured).length;
  const requiredEnvChecks = envChecks.filter((c) => c.required);
  const configuredRequiredCount = requiredEnvChecks.filter(
    (c) => c.configured
  ).length;
  const verifiedLiveCount = liveChecks.filter((c) => c.verified).length;
  const totalCheckpoints = envChecks.length + liveChecks.length;
  const completedCheckpoints = configuredEnvCount + verifiedLiveCount;
  const progressPercent = Math.round(
    (completedCheckpoints / totalCheckpoints) * 100
  );

  const migrations = [
    "202611280001_initial_schema.sql",
    "202611280002_rpc_and_rls.sql",
    "202611280003_hardening_rpc_analytics_rls.sql",
    "202611290004_deployments_maintenance_organization.sql",
    "202612060005_service_sleep_management.sql",
    "202612060006_generalize_sleep_scheduling.sql",
    "202612120007_render_api_sleep_management.sql",
  ];

  return (
    <div className="min-h-screen text-foreground flex flex-col">
      {/* Top Bar */}
      <header className="border-b border-border bg-card/75 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-6xl mx-auto h-14 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-6">
          <Link
            href="/"
            className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <Radar className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="font-display text-base font-bold tracking-tight text-foreground">
              PulseWatch
            </span>
          </Link>

          <div className="flex items-center gap-3 shrink-0">
            <ThemeToggle compact />
            {readiness.isReadyForDashboard &&
            health.database.status === "connected" ? (
              <Link
                href="/dashboard"
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
              >
                <span>Open Dashboard</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            ) : null}
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-8">
        {/* Hero Readiness Banner */}
        <section className="console-panel rounded-xl p-6 sm:p-8 space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-6">
            <div className="max-w-2xl">
              <p className="text-xs font-medium text-accent">
                Infrastructure Preflight Console
              </p>
              <h1 className="mt-2 font-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground text-balance">
                Environment &amp; Infrastructure Readiness
              </h1>
              <p className="mt-2 text-sm text-muted-foreground leading-relaxed">
                PulseWatch separates environment variable configuration from
                live service verification. Connect Supabase PostgreSQL, apply
                migrations, and verify scheduled execution below.
              </p>
            </div>

            <div className="grid grid-cols-3 gap-4 sm:gap-6 shrink-0 border-t lg:border-t-0 lg:border-l border-border pt-4 lg:pt-0 lg:pl-6">
              <div>
                <p className="text-xs text-muted-foreground">Required Vars</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-foreground">
                  {configuredRequiredCount}
                  <span className="text-sm text-muted-foreground">
                    /{requiredEnvChecks.length}
                  </span>
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Live Probes</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-foreground">
                  {verifiedLiveCount}
                  <span className="text-sm text-muted-foreground">
                    /{liveChecks.length}
                  </span>
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Readiness</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-accent">
                  {progressPercent}
                  <span className="text-sm text-muted-foreground ml-0.5">%</span>
                </p>
              </div>
            </div>
          </div>

          {/* Calibrated Readiness Progress Bar */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                {completedCheckpoints} of {totalCheckpoints} configuration and
                live checks verified
              </span>
              <span className="font-mono capitalize text-foreground">
                Health: {health.status}
              </span>
            </div>
            <div
              className="h-2 w-full rounded-full bg-muted overflow-hidden"
              role="progressbar"
              aria-valuenow={progressPercent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Infrastructure setup readiness"
            >
              <div
                className="h-full rounded-full bg-accent transition-all duration-300"
                style={{ width: `${Math.max(progressPercent, 3)}%` }}
              />
            </div>
          </div>

          {/* Action Banner */}
          {readiness.isReadyForDashboard &&
          health.database.status === "connected" ? (
            <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="flex items-center gap-3 text-sm text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="h-5 w-5 shrink-0" />
                <span>
                  Core credentials are configured and live PostgreSQL
                  connectivity is verified.
                </span>
              </div>
              <Link
                href="/dashboard"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground hover:opacity-90 whitespace-nowrap shrink-0"
              >
                <span>Open Dashboard</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>
          ) : readiness.isReadyForDashboard && isSchemaMissing ? (
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="flex items-start gap-3 text-sm text-amber-800 dark:text-amber-300">
                <CircleAlert className="h-5 w-5 shrink-0 mt-0.5" />
                <span>
                  Supabase credentials are configured, but the PulseWatch tables
                  have not been created yet ({" "}
                  <code className="font-mono text-xs">public.projects</code> not
                  found in schema cache). Run the seven SQL migrations in Step
                  03 inside your Supabase SQL Editor, then refresh to unlock the
                  dashboard.
                </span>
              </div>
              <Link
                href="/setup"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-4 py-2 text-xs font-medium text-foreground hover:bg-muted whitespace-nowrap shrink-0"
              >
                <span>Re-check Status</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>
          ) : readiness.isReadyForDashboard ? (
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="flex items-center gap-3 text-sm text-amber-800 dark:text-amber-300">
                <CircleAlert className="h-5 w-5 shrink-0" />
                <span>
                  Environment variables are configured, but live PostgreSQL
                  connectivity failed. Verify credentials and migrations before
                  opening the dashboard.
                </span>
              </div>
              <Link
                href="/setup"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-4 py-2 text-xs font-medium text-foreground hover:bg-muted whitespace-nowrap shrink-0"
              >
                <span>Re-check Status</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>
          ) : (
            <div className="rounded-lg border border-border bg-muted/40 p-4 flex items-start gap-3 text-xs text-muted-foreground">
              <Database
                className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <span>
                Add{" "}
                <code className="font-mono text-foreground">
                  NEXT_PUBLIC_SUPABASE_URL
                </code>{" "}
                and{" "}
                <code className="font-mono text-foreground">
                  SUPABASE_SECRET_KEY
                </code>{" "}
                to your server environment to unlock the live operations
                dashboard.
              </span>
            </div>
          )}
        </section>

        {/* Diagnostic Two-Column Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Column 1: Environment Variables */}
          <section className="lg:col-span-7 console-panel rounded-xl overflow-hidden">
            <div className="border-b border-border px-5 py-4 flex items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-semibold text-foreground">
                  01. Environment Variable Configuration
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Defined in <code className="font-mono">.env.example</code> and
                  injected on the server
                </p>
              </div>
              <span className="font-mono text-xs tabular-nums text-muted-foreground whitespace-nowrap shrink-0">
                {configuredEnvCount}/{envChecks.length} set
              </span>
            </div>

            <div className="divide-y divide-border">
              {envChecks.map((item) => (
                <div
                  key={item.name}
                  className="flex items-start justify-between gap-4 px-5 py-4 hover:bg-muted/30 transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="font-mono text-xs font-semibold text-foreground">
                        {item.name}
                      </code>
                      <span className="text-xs text-muted-foreground">
                        {item.scope} ·{" "}
                        {item.required ? "Required" : "Recommended"}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      {item.purpose}
                    </p>
                    {item.detail ? (
                      <p className="text-xs text-amber-600 dark:text-amber-400">
                        {item.detail}
                      </p>
                    ) : null}
                  </div>
                  <span
                    className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                      item.configured
                        ? "text-emerald-600 dark:text-emerald-400"
                        : item.required
                          ? "text-rose-600 dark:text-rose-400"
                          : "text-amber-600 dark:text-amber-400"
                    }`}
                  >
                    {item.configured ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Configured</span>
                      </>
                    ) : (
                      <>
                        <CircleAlert className="h-3.5 w-3.5" />
                        <span>Missing</span>
                      </>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </section>

          {/* Column 2: Live Probes & Provisioning */}
          <div className="lg:col-span-5 space-y-6">
            <section className="console-panel rounded-xl overflow-hidden">
              <div className="border-b border-border px-5 py-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Activity
                    className="h-4 w-4 text-muted-foreground shrink-0"
                    aria-hidden="true"
                  />
                  <h2 className="font-display text-base font-semibold text-foreground">
                    02. Live Integration Probes
                  </h2>
                </div>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  {verifiedLiveCount}/{liveChecks.length} live
                </span>
              </div>

              <div className="divide-y divide-border">
                {liveChecks.map((check) => (
                  <div
                    key={check.name}
                    className="px-5 py-4 space-y-1.5 hover:bg-muted/30 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-xs font-semibold text-foreground">
                        {check.name}
                      </p>
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                          check.verified
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-amber-600 dark:text-amber-400"
                        }`}
                      >
                        {check.verified ? (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        ) : (
                          <Clock className="h-3.5 w-3.5" />
                        )}
                        <span>{check.statusLabel}</span>
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed break-words">
                      {check.detail}
                    </p>
                  </div>
                ))}
              </div>
            </section>

            <section className="console-panel rounded-xl p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Terminal
                  className="h-4 w-4 text-muted-foreground shrink-0"
                  aria-hidden="true"
                />
                <h2 className="font-display text-base font-semibold text-foreground">
                  03. Database &amp; Scheduler Setup
                </h2>
              </div>

              <p className="text-xs text-muted-foreground leading-relaxed">
                Apply all seven PostgreSQL migrations in order inside your
                Supabase SQL Editor or CLI (migration 0007 refreshes PostgREST
                via{" "}
                <code className="font-mono text-foreground">
                  notify pgrst, &apos;reload schema&apos;
                </code>
                ):
              </p>

              <div className="divide-y divide-border rounded-lg border border-border bg-background/70">
                {migrations.map((file, idx) => (
                  <div
                    key={file}
                    className="flex items-center justify-between gap-2 px-3 py-2"
                  >
                    <span className="font-mono text-xs text-foreground truncate">
                      <span className="text-muted-foreground mr-2">
                        {idx + 1}.
                      </span>
                      {file}
                    </span>
                    <CopyButton value={file} label="Copy" />
                  </div>
                ))}
              </div>

              <div className="pt-1 space-y-2">
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Then store{" "}
                  <code className="font-mono text-foreground">
                    MONITOR_CRON_SECRET
                  </code>{" "}
                  in Supabase Vault and schedule the 1-minute{" "}
                  <code className="font-mono text-foreground">pg_cron</code> +{" "}
                  <code className="font-mono text-foreground">pg_net</code> job:
                </p>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background/70 px-3 py-2">
                  <code className="font-mono text-xs text-foreground truncate">
                    supabase/cron_setup.sql
                  </code>
                  <CopyButton value="supabase/cron_setup.sql" label="Copy" />
                </div>
              </div>
            </section>
          </div>
        </div>

        {/* Footer Diagnostic Links */}
        <footer className="border-t border-border pt-5 flex flex-wrap items-center justify-between gap-4 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-2">
            <ShieldCheck
              className="h-4 w-4 text-emerald-500 shrink-0"
              aria-hidden="true"
            />
            <span>
              Public Status API:{" "}
              <Link
                href="/api/public/v1/status"
                className="font-mono text-accent hover:underline"
              >
                /api/public/v1/status
              </Link>
            </span>
          </span>
          <div className="flex flex-wrap items-center gap-4 font-mono">
            <Link
              href="/api/health/live"
              className="hover:text-foreground transition-colors"
            >
              /api/health/live
            </Link>
            <Link
              href="/api/health/ready"
              className="hover:text-foreground transition-colors"
            >
              /api/health/ready
            </Link>
            <Link
              href="/api/health"
              className="hover:text-foreground transition-colors"
            >
              /api/health
            </Link>
          </div>
        </footer>
      </main>
    </div>
  );
}
