import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { LocalTimestamp } from "@/components/shared/local-timestamp";
import { formatIncidentDuration } from "@/lib/formatting";
import { getIncidentDetailById } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export default async function IncidentDetailPage({
  params,
}: {
  params: Promise<{ incidentId: string }>;
}) {
  const { incidentId } = await params;
  const incident = await getIncidentDetailById(incidentId);

  if (!incident) {
    notFound();
  }

  return (
    <div className="space-y-8">
      <div className="space-y-3 border-b border-border pb-5">
        <nav
          aria-label="Breadcrumb"
          className="flex items-center gap-1.5 text-xs text-muted-foreground"
        >
          <Link href="/incidents" className="hover:text-foreground">
            Incidents
          </Link>
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="text-foreground font-medium">
            {incident.project_name} / {incident.monitor_name}
          </span>
        </nav>

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <div className="flex items-center gap-3">
              <h1 className="font-display text-2xl font-bold tracking-tight text-foreground">
                {incident.project_name} — {incident.monitor_name}
              </h1>
              <span
                className={`text-sm font-semibold capitalize ${
                  incident.state === "open"
                    ? "text-red-600 dark:text-red-400"
                    : "text-emerald-600 dark:text-emerald-400"
                }`}
              >
                {incident.state}
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground font-mono">
              Reason: {incident.reason_code} · Duration:{" "}
              {formatIncidentDuration(incident.started_at, incident.resolved_at)}
            </p>
          </div>

          <Link
            href={`/projects/${incident.project_id}/monitors/${incident.monitor_id}`}
            className="text-xs font-medium text-primary hover:underline whitespace-nowrap shrink-0"
          >
            Inspect Monitor Details
          </Link>
        </div>
      </div>

      {/* Incident Timeline */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">
            Outage Started (First Failure)
          </p>
          <p className="mt-1.5 font-mono text-sm font-medium tabular-nums text-foreground">
            <LocalTimestamp iso={incident.started_at} mode="full" />
          </p>
        </div>

        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">
            Confirmed (Threshold Reached)
          </p>
          <p className="mt-1.5 font-mono text-sm font-medium tabular-nums text-foreground">
            <LocalTimestamp iso={incident.detected_at} mode="full" />
          </p>
        </div>

        <div className="rounded-lg border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">Resolved At</p>
          <p className="mt-1.5 font-mono text-sm font-medium tabular-nums text-foreground">
            {incident.resolved_at ? (
              <LocalTimestamp iso={incident.resolved_at} mode="full" />
            ) : (
              <span className="text-red-600 dark:text-red-400">
                Still open
              </span>
            )}
          </p>
        </div>
      </div>

      {/* Sanitized Diagnostic Summary */}
      <section className="rounded-lg border border-border bg-card p-5 space-y-2">
        <h2 className="font-display text-sm font-semibold text-foreground">
          Sanitized Diagnostic Summary
        </h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          {incident.summary}
        </p>
      </section>

      {/* Notification Outbox Audit Log */}
      <section className="rounded-lg border border-border bg-card overflow-hidden">
        <div className="border-b border-border px-5 py-3.5 flex items-center justify-between">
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
            have been disabled or no alert email was configured).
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
                  <th className="px-4 py-2.5 font-medium">Provider ID / Error</th>
                  <th className="px-5 py-2.5 font-medium text-right">Sent</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {incident.notifications.map((item) => (
                  <tr key={item.id}>
                    <td className="px-5 py-3 font-mono text-foreground whitespace-nowrap">
                      {item.event_type}
                    </td>
                    <td className="px-4 py-3 capitalize font-medium whitespace-nowrap">
                      <span
                        className={
                          item.delivery_status === "sent"
                            ? "text-emerald-600 dark:text-emerald-400"
                            : item.delivery_status === "failed"
                              ? "text-red-600 dark:text-red-400"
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
