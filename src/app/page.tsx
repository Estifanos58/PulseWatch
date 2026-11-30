import { redirect } from "next/navigation";
import { getEnvReadiness } from "@/server/env";
import { checkDatabaseConnectivity } from "@/server/health/status";
import { isMissingSchemaError } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const readiness = getEnvReadiness();
  if (!readiness.isReadyForDashboard) {
    redirect("/setup");
  }

  const db = await checkDatabaseConnectivity();
  if (
    db.status === "error" &&
    isMissingSchemaError({ message: db.error ?? "" })
  ) {
    redirect("/setup?reason=migrations_pending");
  }

  redirect("/dashboard");
}
