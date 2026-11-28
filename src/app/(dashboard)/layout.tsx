import { DashboardShell } from "@/components/layout/dashboard-shell";
import { requireOwnerPage } from "@/server/auth/owner";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import { assertQueryOk } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const owner = await requireOwnerPage();

  const admin = createSupabaseServiceClient();
  const { count, error } = await admin
    .from("incidents")
    .select("id", { count: "exact", head: true })
    .eq("state", "open");

  assertQueryOk(error, "dashboard_layout:open_incident_count");

  return (
    <DashboardShell
      ownerEmail={owner.email}
      openIncidentCount={count ?? 0}
    >
      {children}
    </DashboardShell>
  );
}
