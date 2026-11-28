import { redirect } from "next/navigation";
import { LoginForm } from "@/features/auth/components/login-form";
import { getOwnerSession } from "@/server/auth/owner";
import { getEnvReadiness } from "@/server/env";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const readiness = getEnvReadiness();
  if (!readiness.isReadyForDashboard) {
    redirect("/setup");
  }

  const owner = await getOwnerSession();
  if (owner) {
    redirect("/dashboard");
  }

  return <LoginForm />;
}
