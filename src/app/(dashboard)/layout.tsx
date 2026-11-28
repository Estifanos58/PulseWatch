import { DashboardShell } from "@/components/layout/dashboard-shell";
import { requireOwnerPage } from "@/server/auth/owner";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const owner = await requireOwnerPage();

  const admin = createSupabaseServiceClient();
  const { count } = await admin
    .from("incidents")
    .select("id", { count: "exact", head: true })
    .eq("state", "open");

  return (
    <DashboardShell
      ownerEmail={owner.email}
      openIncidentCount={count ?? 0}
    >
      {children}
    </DashboardShell>
  );
}
