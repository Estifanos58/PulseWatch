import type { Metadata } from "next";
import { OverviewWorkspace } from "@/features/dashboard/components/overview-workspace";
import { withSchemaSetupRedirect } from "@/server/db/schema-guard";
import { getDashboardSummary } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Operations Overview",
  description:
    "Track live uptime rollups, endpoint latency, open incidents, and scheduler health across all monitored web applications.",
};

export default async function DashboardPage() {
  const summary = await withSchemaSetupRedirect(() =>
    getDashboardSummary({ includeArchived: false })
  );
  return <OverviewWorkspace summary={summary} />;
}
