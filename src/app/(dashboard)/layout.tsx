import type { Metadata } from "next";
import { DashboardShell } from "@/components/layout/dashboard-shell";
import { PRIVATE_NOINDEX_ROBOTS } from "@/lib/seo";
import { requireOwnerPage } from "@/server/auth/owner";
import { withSchemaSetupRedirect } from "@/server/db/schema-guard";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import { assertQueryOk } from "@/server/repositories/pulsewatch-repository";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: PRIVATE_NOINDEX_ROBOTS,
};

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const owner = await requireOwnerPage();

  const openIncidentCount = await withSchemaSetupRedirect(async () => {
    const admin = createSupabaseServiceClient();
    const { count, error } = await admin
      .from("incidents")
      .select("id", { count: "exact", head: true })
      .eq("state", "open");

    assertQueryOk(error, "dashboard_layout:open_incident_count");
    return count ?? 0;
  });

  return (
    <DashboardShell
      ownerEmail={owner.email}
      openIncidentCount={openIncidentCount}
    >
      {children}
    </DashboardShell>
  );
}
