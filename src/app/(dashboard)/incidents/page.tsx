import Link from "next/link";
import { LocalTimestamp } from "@/components/shared/local-timestamp";
import { formatIncidentDuration } from "@/lib/formatting";
import { listIncidentsWithContext } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export default async function IncidentsPage() {
  const incidents = await listIncidentsWithContext(100);
  const openCount = incidents.filter((i) => i.state === "open").length;
  const resolvedCount = incidents.filter((i) => i.state === "resolved").length;

  return (
    <div className="space-y-8">
      <div className="border-b border-border pb-5">
        <h1 className="font-display text-2xl font-bold tracking-tight text-foreground">
          Incidents
        </h1>
        <p className="mt-1 text-xs text-muted-foreground font-mono tabular-nums">
          {openCount} open · {resolvedCount} resolved
        </p>
      </div>

      {incidents.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card p-10 text-center">
          <h2 className="font-display text-base font-semibold text-foreground">
            No confirmed incidents
          </h2>
          <p className="mt-1.5 text-sm text-muted-foreground max-w-md mx-auto">
            Incidents are opened automatically when a monitor meets its
            consecutive-failure threshold and closed once recovery is confirmed.
          </p>
        </div>
      ) : (
        <div className="rounded-lg border border-border bg-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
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
                      className="hover:bg-muted/40 transition-colors"
                    >
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <span
                          className={`font-semibold capitalize ${
                            inc.state === "open"
                              ? "text-red-600 dark:text-red-400"
                              : "text-emerald-600 dark:text-emerald-400"
                          }`}
                        >
                          {inc.state}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <Link
                          href={`/incidents/${inc.id}`}
                          className="font-medium text-foreground hover:text-primary transition-colors"
                        >
                          {inc.project_name} / {inc.monitor_name}
                        </Link>
                        <p className="text-[11px] text-muted-foreground mt-0.5 truncate max-w-sm">
                          {inc.summary}
                        </p>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-muted-foreground whitespace-nowrap">
                        {inc.reason_code}
                      </td>
                      <td className="px-4 py-3.5 font-mono tabular-nums text-right text-foreground whitespace-nowrap">
                        {formatIncidentDuration(inc.started_at, inc.resolved_at)}
                      </td>
                      <td className="px-4 py-3.5 font-mono tabular-nums text-right text-muted-foreground whitespace-nowrap">
                        <LocalTimestamp iso={inc.detected_at} mode="full" />
                      </td>
                      <td className="px-5 py-3.5 font-mono tabular-nums text-right whitespace-nowrap">
                        <span className="text-foreground">
                          {sentCount}/{inc.notifications.length} sent
                        </span>
                        {failedCount > 0 ? (
                          <span className="ml-1.5 text-red-600 dark:text-red-400">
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
