import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Liveness probe: confirms the Next.js Node.js runtime process is alive and
 * capable of serving HTTP requests without touching external dependencies.
 */
export async function GET() {
  return NextResponse.json(
    {
      service: "pulsewatch",
      status: "alive",
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}
