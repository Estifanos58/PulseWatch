import { NextResponse } from "next/server";
import { getEnvReadiness } from "@/server/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const readiness = getEnvReadiness();
  return NextResponse.json(
    {
      service: "pulsewatch",
      timestamp: new Date().toISOString(),
      configured: {
        dashboard: readiness.isReadyForDashboard,
        scheduler: readiness.isReadyForCron,
        email: readiness.isReadyForEmail,
      },
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}
