import { redirect } from "next/navigation";
import { getOwnerSession } from "@/server/auth/owner";
import { getEnvReadiness } from "@/server/env";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const readiness = getEnvReadiness();
  if (!readiness.isReadyForDashboard) {
    redirect("/setup");
  }

  const owner = await getOwnerSession();
  if (owner) {
    redirect("/dashboard");
  }

  redirect("/login");
}
