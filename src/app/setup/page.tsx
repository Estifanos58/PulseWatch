import Link from "next/link";
import { CheckCircle2, CircleAlert, ShieldCheck, Terminal } from "lucide-react";
import { getEnvReadiness } from "@/server/env";

export const dynamic = "force-dynamic";

export default function SetupPage() {
  const readiness = getEnvReadiness();

  const envChecks = [
    {
      name: "NEXT_PUBLIC_SUPABASE_URL",
      scope: "Public",
      required: true,
      configured: !readiness.missingCoreVars.includes("NEXT_PUBLIC_SUPABASE_URL"),
      purpose: "Supabase project URL for authentication and API connections",
    },
    {
      name: "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
      scope: "Public",
      required: true,
      configured: !readiness.missingCoreVars.includes(
        "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"
      ),
      purpose: "Browser-safe publishable/anon key for Supabase Auth sessions",
    },
    {
      name: "SUPABASE_SERVICE_ROLE_KEY",
      scope: "Server-only",
      required: true,
      configured: !readiness.missingCoreVars.includes(
        "SUPABASE_SERVICE_ROLE_KEY"
      ),
      purpose: "Trusted server-side database access for monitoring & RPCs",
    },
    {
      name: "OWNER_EMAIL",
      scope: "Server-only",
      required: true,
      configured: !readiness.missingCoreVars.includes("OWNER_EMAIL"),
      purpose: "Single-owner email bound to server auth and PostgreSQL RLS",
    },
    {
      name: "MONITOR_CRON_SECRET",
      scope: "Server-only",
      required: false,
      configured: readiness.cronSecretConfigured,
      purpose: "High-entropy bearer token authenticating POST /api/internal/monitor/run",
    },
    {
      name: "RESEND_API_KEY & ALERT_FROM_EMAIL",
      scope: "Server-only",
      required: false,
      configured: readiness.resendConfigured,
      purpose: "Live outage, recovery, and test email delivery via Resend",
    },
  ];

  return (
    <div className="min-h-screen bg-background text-foreground px-4 py-12">
      <div className="max-w-3xl mx-auto space-y-8">
        <div className="flex items-center justify-between border-b border-border pb-6">
          <div>
            <p className="font-display text-lg font-bold tracking-tight text-foreground">
              PulseWatch
            </p>
            <h1 className="mt-2 font-display text-2xl font-bold tracking-tight text-foreground">
              Environment & Infrastructure Setup
            </h1>
            <p className="mt-1.5 text-sm text-muted-foreground">
              PulseWatch never displays fabricated monitoring metrics when
              infrastructure credentials are missing. Complete the steps below
              to connect Supabase PostgreSQL, Supabase Auth, and Resend.
            </p>
          </div>
        </div>

        {readiness.isReadyForDashboard ? (
          <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-4 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 text-sm text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="h-5 w-5 shrink-0" />
              <span>
                Core Supabase and single-owner environment variables are
                configured.
              </span>
            </div>
            <Link
              href="/login"
              className="rounded-md bg-primary px-4 py-2 text-xs font-medium text-primary-foreground hover:bg-primary/90 whitespace-nowrap shrink-0"
            >
              Continue to Sign In
            </Link>
          </div>
        ) : null}

        <section className="rounded-lg border border-border bg-card overflow-hidden">
          <div className="border-b border-border px-5 py-3.5 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-foreground">
              1. Environment Variable Readiness
            </h2>
            <span className="font-mono text-xs text-muted-foreground">
              See .env.example
            </span>
          </div>
          <div className="divide-y divide-border">
            {envChecks.map((item) => (
              <div
                key={item.name}
                className="flex items-start justify-between gap-4 px-5 py-3.5"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="font-mono text-xs font-semibold text-foreground">
                      {item.name}
                    </code>
                    <span className="text-[11px] text-muted-foreground">
                      {item.scope} · {item.required ? "Required" : "Recommended"}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    {item.purpose}
                  </p>
                </div>
                <span
                  className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                    item.configured
                      ? "text-emerald-600 dark:text-emerald-400"
                      : item.required
                        ? "text-red-600 dark:text-red-400"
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

        <section className="rounded-lg border border-border bg-card p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-muted-foreground" />
            <h2 className="font-display text-sm font-semibold text-foreground">
              2. Apply PostgreSQL Migrations & Configure One-Minute Scheduler
            </h2>
          </div>
          <ol className="list-decimal list-inside space-y-2.5 text-xs text-muted-foreground leading-relaxed">
            <li>
              Run{" "}
              <code className="font-mono text-foreground">
                supabase/migrations/202611280001_initial_schema.sql
              </code>{" "}
              followed by{" "}
              <code className="font-mono text-foreground">
                supabase/migrations/202611280002_rpc_and_rls.sql
              </code>{" "}
              in your Supabase SQL Editor (or via Supabase CLI).
            </li>
            <li>
              Create your single owner account in{" "}
              <strong className="text-foreground">Supabase Auth → Users</strong>{" "}
              matching <code className="font-mono text-foreground">OWNER_EMAIL</code>{" "}
              and disable public sign-ups in Supabase Auth settings.
            </li>
            <li>
              Store <code className="font-mono text-foreground">MONITOR_CRON_SECRET</code>{" "}
              and your deployed URL in Supabase Vault and schedule the 1-minute{" "}
              <code className="font-mono text-foreground">pg_cron</code> +{" "}
              <code className="font-mono text-foreground">pg_net</code> job using{" "}
              <code className="font-mono text-foreground">supabase/cron_setup.sql</code>.
            </li>
          </ol>
        </section>

        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-4 w-4 text-emerald-500" />
            <span>
              Public API contract:{" "}
              <Link
                href="/api/public/v1/status"
                className="font-mono text-primary hover:underline"
              >
                GET /api/public/v1/status
              </Link>
            </span>
          </span>
          <Link
            href="/api/health"
            className="font-mono hover:text-foreground hover:underline"
          >
            GET /api/health
          </Link>
        </div>
      </div>
    </div>
  );
}
