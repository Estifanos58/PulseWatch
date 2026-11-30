import { DeploymentsWorkspace } from "@/features/deployments/components/deployments-workspace";
import { withSchemaSetupRedirect } from "@/server/db/schema-guard";
import { getDeploymentsOverview } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export default async function DeploymentsPage() {
  const data = await withSchemaSetupRedirect(() => getDeploymentsOverview());

  return <DeploymentsWorkspace data={data} />;
}
