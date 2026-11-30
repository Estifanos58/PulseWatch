import { OverviewWorkspace } from "@/features/dashboard/components/overview-workspace";
import { withSchemaSetupRedirect } from "@/server/db/schema-guard";
import { getDashboardSummary } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const summary = await withSchemaSetupRedirect(() =>
    getDashboardSummary({ includeArchived: false })
  );
  return <OverviewWorkspace summary={summary} />;
}
