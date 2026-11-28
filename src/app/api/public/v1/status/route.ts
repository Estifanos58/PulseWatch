import { NextResponse } from "next/server";
import { getEnvReadiness } from "@/server/env";
import { getPublicStatusPayload } from "@/server/repositories/pulsewatch-repository";
import { logStructured } from "@/server/security/sanitize";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PUBLIC_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Accept",
  "Cache-Control": "public, s-maxage=30, stale-while-revalidate=30",
};

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: PUBLIC_CORS_HEADERS,
  });
}

export async function GET() {
  const readiness = getEnvReadiness();
  if (!readiness.supabaseServiceConfigured) {
    return NextResponse.json(
      {
        version: "v1",
        error: "Public status service is not yet configured.",
      },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  }

  try {
    const payload = await getPublicStatusPayload();
    return NextResponse.json(payload, {
      status: 200,
      headers: PUBLIC_CORS_HEADERS,
    });
  } catch (err) {
    logStructured("error", "public_status_api_error", {
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      {
        version: "v1",
        error: "Unable to load status summary right now.",
      },
      {
        status: 500,
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  }
}
