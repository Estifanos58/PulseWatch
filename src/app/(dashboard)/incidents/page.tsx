import type { Metadata } from "next";
import Link from "next/link";
import { LocalTimestamp } from "@/components/shared/local-timestamp";
import { formatIncidentDuration } from "@/lib/formatting";
import { withSchemaSetupRedirect } from "@/server/db/schema-guard";
import { listIncidentsWithContext } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Incidents",
  description:
    "Inspect active outages, resolved incident durations, deployment correlations, and alert delivery history.",
};

export default async function IncidentsPage() {
  const incidents = await withSchemaSetupRedirect(() =>
    listIncidentsWithContext(100)
  );
  const openCount = incidents.filter((i) => i.state === "open").length;
  const resolvedCount = incidents.filter((i) => i.state === "resolved").length;

  return (
    <div className="space-y-8">
      <header className="border-b border-border pb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground text-balance">
            Incidents
          </h1>
          <p className="mt-1.5 text-xs text-muted-foreground">
            Confirmed outage timeline and automated email alert delivery audit
          </p>
        </div>
        <div className="flex items-center gap-6 shrink-0 border-t sm:border-t-0 sm:border-l border-border pt-3 sm:pt-0 sm:pl-6">
          <div>
            <p className="text-[11px] text-muted-foreground">Open</p>
            <p className="mt-0.5 font-mono text-xl font-semibold tabular-nums text-rose-600 dark:text-rose-400">
              {openCount}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-muted-foreground">Resolved</p>
            <p className="mt-0.5 font-mono text-xl font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
              {resolvedCount}
            </p>
          </div>
        </div>
      </header>

      {incidents.length === 0 ? (
        <div className="console-panel rounded-xl border-dashed p-12 text-center">
          <h2 className="font-display text-lg font-semibold text-foreground">
            No confirmed incidents
          </h2>
          <p className="mt-2 text-sm text-muted-foreground max-w-md mx-auto leading-relaxed">
            Incidents are opened automatically when a monitor meets its
            consecutive-failure threshold and closed once recovery is confirmed.
          </p>
        </div>
      ) : (
        <div className="console-panel rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-card-elevated/60 text-muted-foreground">
                  <th className="px-5 py-3 font-medium">State</th>
                  <th className="px-4 py-3 font-medium">Project / Component</th>
                  <th className="px-4 py-3 font-medium">Reason</th>
                  <th className="px-4 py-3 font-medium text-right">Duration</th>
                  <th className="px-4 py-3 font-medium text-right">Detected</th>
                  <th className="px-5 py-3 font-medium text-right">Alerts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {incidents.map((inc) => {
                  const sentCount = inc.notifications.filter(
                    (n) => n.delivery_status === "sent"
                  ).length;
                  const failedCount = inc.notifications.filter(
                    (n) => n.delivery_status === "failed"
                  ).length;

                  return (
                    <tr
                      key={inc.id}
                      className="hover:bg-muted/45 transition-colors"
                    >
                      <td className="px-5 py-4 whitespace-nowrap">
                        <span
                          className={`font-semibold capitalize ${
                            inc.state === "open"
                              ? "text-rose-600 dark:text-rose-400"
                              : "text-emerald-600 dark:text-emerald-400"
                          }`}
                        >
                          {inc.state}
                        </span>
                      </td>
                      <td className="px-4 py-4">
                        <Link
                          href={`/incidents/${inc.id}`}
                          className="font-semibold text-foreground hover:text-accent transition-colors"
                        >
                          {inc.project_name} / {inc.monitor_name}
                        </Link>
                        <p className="text-[11px] text-muted-foreground mt-0.5 truncate max-w-sm">
                          {inc.summary}
                        </p>
                      </td>
                      <td className="px-4 py-4 font-mono text-muted-foreground whitespace-nowrap">
                        {inc.reason_code}
                      </td>
                      <td className="px-4 py-4 font-mono tabular-nums text-right text-foreground whitespace-nowrap">
                        {formatIncidentDuration(
                          inc.started_at,
                          inc.resolved_at
                        )}
                      </td>
                      <td className="px-4 py-4 font-mono tabular-nums text-right text-muted-foreground whitespace-nowrap">
                        <LocalTimestamp iso={inc.detected_at} mode="full" />
                      </td>
                      <td className="px-5 py-4 font-mono tabular-nums text-right whitespace-nowrap">
                        <span className="text-foreground">
                          {sentCount}/{inc.notifications.length} sent
                        </span>
                        {failedCount > 0 ? (
                          <span className="ml-1.5 text-rose-600 dark:text-rose-400">
                            ({failedCount} failed)
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
