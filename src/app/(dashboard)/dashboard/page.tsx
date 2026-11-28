import { OverviewWorkspace } from "@/features/dashboard/components/overview-workspace";
import { getDashboardSummary } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const summary = await getDashboardSummary({ includeArchived: false });
  return <OverviewWorkspace summary={summary} />;
}
