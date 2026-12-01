import type { Metadata } from "next";
import { DeploymentsWorkspace } from "@/features/deployments/components/deployments-workspace";
import { withSchemaSetupRedirect } from "@/server/db/schema-guard";
import { getDeploymentsOverview } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Deployments",
  description:
    "Monitor Vercel and Render release timelines, environment rollouts, and deployment success rates alongside service uptime.",
};

export default async function DeploymentsPage() {
  const data = await withSchemaSetupRedirect(() => getDeploymentsOverview());

  return <DeploymentsWorkspace data={data} />;
}
