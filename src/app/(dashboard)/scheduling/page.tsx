import type { Metadata } from "next";
import { SchedulingWorkspace } from "@/features/scheduling/components/scheduling-workspace";
import { withSchemaSetupRedirect } from "@/server/db/schema-guard";
import { getSchedulingOverviewData } from "@/server/scheduling/repository";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Scheduled Service Sleep",
  description:
    "Manage coordinated idle sleep schedules for monitored frontend, backend, and API services to pause health checks and prevent false outage incidents.",
};

export default async function SchedulingPage() {
  const data = await withSchemaSetupRedirect(() =>
    getSchedulingOverviewData()
  );

  return <SchedulingWorkspace data={data} />;
}
