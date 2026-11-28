import { redirect } from "next/navigation";
import { getEnvReadiness } from "@/server/env";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const readiness = getEnvReadiness();
  if (!readiness.isReadyForDashboard) {
    redirect("/setup");
  }

  redirect("/dashboard");
}
