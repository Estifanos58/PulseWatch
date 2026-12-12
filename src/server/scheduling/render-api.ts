import type { RenderSuspendState } from "@/lib/constants/monitoring";
import { sanitizeErrorMessage } from "@/server/security/sanitize";
import type {
  DeploymentIntegrationRecord,
  MonitorRecord,
} from "@/types/database";

export const RENDER_API_BASE_URL = "https://api.render.com/v1";
const RENDER_API_TIMEOUT_MS = 10_000;
const RENDER_SERVICE_ID_PATTERN = /^srv-[a-z0-9-]+$/i;

export const NON_USER_RENDER_SUSPENDERS = new Set([
  "admin",
  "billing",
  "parent_service",
  "hipaa_enablement",
  "stuck_crashlooping",
]);

export const KNOWN_NON_RENDER_HOST_SUFFIXES = [
  ".vercel.app",
  ".vercel.com",
  ".netlify.app",
  ".netlify.com",
  ".pages.dev",
  ".workers.dev",
  ".github.io",
  ".gitlab.io",
  ".fly.dev",
  ".up.railway.app",
  ".railway.app",
  ".herokuapp.com",
  ".azurewebsites.net",
  ".appspot.com",
  ".cloudfront.net",
  ".amplifyapp.com",
  ".replit.app",
  ".glitch.me",
  ".deno.dev",
  ".koyeb.app",
];

function normalizeServiceHostname(targetUrl: string): string | null {
  try {
    const host = new URL(targetUrl).hostname.toLowerCase();
    return host ? host.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
}

export interface RenderRateLimitInfo {
  limit: number | null;
  remaining: number | null;
  resetAtMs: number | null;
  retryAfterMs: number | null;
}

export interface RenderServiceDetails {
  id: string;
  name: string | null;
  type: string | null;
  suspended: RenderSuspendState;
  suspenders: string[];
  plan: string | null;
}

export interface RenderApiCallResult {
  ok: boolean;
  httpStatus: number | null;
  accepted: boolean;
  retryable: boolean;
  rateLimited: boolean;
  retryAfterMs: number | null;
  service: RenderServiceDetails | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export function isValidRenderServiceId(serviceId: string | null | undefined): boolean {
  if (!serviceId) return false;
  const trimmed = serviceId.trim();
  return (
    trimmed.length >= 6 &&
    trimmed.length <= 128 &&
    RENDER_SERVICE_ID_PATTERN.test(trimmed)
  );
}

/**
 * Validates that a selected monitor set is strictly compatible with a Render
 * deployment integration in Render API mode so unrelated projects, third-party
 * frontends, or Vercel/Netlify/Railway sites are never mis-linked to Render suspend actions.
 */
export function validateRenderApiScheduleTargets(params: {
  projectId: string;
  integration: Pick<
    DeploymentIntegrationRecord,
    "id" | "project_id" | "provider" | "provider_project_id" | "display_label" | "is_active"
  >;
  selectedMonitors: Array<
    Pick<MonitorRecord, "id" | "project_id" | "name" | "type" | "target_url">
  >;
  otherActiveRenderApiSchedules?: Array<{
    id: string;
    project_id?: string;
    deployment_integration_id: string | null;
    provider_service_id?: string | null;
    monitor_ids: string[];
  }>;
  currentScheduleId?: string;
}): { ok: true } | { ok: false; error: string } {
  const { integration, selectedMonitors, projectId } = params;

  if (integration.provider !== "render") {
    return {
      ok: false,
      error:
        "Render API suspend/resume mode is only available for Render deployment integrations.",
    };
  }

  if (!integration.is_active) {
    return {
      ok: false,
      error: `Render integration "${integration.display_label}" is inactive. Reactivate it or choose Passive mode.`,
    };
  }

  if (integration.project_id !== projectId) {
    return {
      ok: false,
      error:
        "Selected Render deployment integration does not belong to the chosen project.",
    };
  }

  if (!isValidRenderServiceId(integration.provider_project_id)) {
    return {
      ok: false,
      error: `Render integration "${integration.display_label}" must have a valid Render Service ID starting with "srv-".`,
    };
  }

  if (selectedMonitors.length === 0) {
    return {
      ok: false,
      error: "Select at least one monitor belonging to this Render service.",
    };
  }

  const normalizedHosts = new Set<string>();

  for (const m of selectedMonitors) {
    if (m.project_id !== projectId) {
      return {
        ok: false,
        error: `Monitor "${m.name}" does not belong to the selected project.`,
      };
    }

    const hostname = normalizeServiceHostname(m.target_url);
    if (!hostname) {
      return {
        ok: false,
        error: `Monitor "${m.name}" does not have a valid URL hostname for Render API association.`,
      };
    }

    if (KNOWN_NON_RENDER_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
      return {
        ok: false,
        error: `Monitor "${m.name}" targets a non-Render host (${hostname}). Remove unrelated frontends or services before enabling Render API mode.`,
      };
    }

    if (m.type === "frontend" && !hostname.endsWith(".onrender.com")) {
      return {
        ok: false,
        error: `Frontend monitor "${m.name}" cannot be linked to a Render API suspend schedule unless hosted on *.onrender.com. Select only the backend or health monitor(s) running on "${integration.display_label}".`,
      };
    }

    normalizedHosts.add(hostname);
  }

  if (normalizedHosts.size > 1) {
    return {
      ok: false,
      error: `All monitors in a single Render API schedule must target the same service hostname (found: ${Array.from(normalizedHosts).join(", ")}). Create separate schedules for distinct services.`,
    };
  }

  if (params.otherActiveRenderApiSchedules) {
    const selectedSet = new Set(selectedMonitors.map((m) => m.id));
    for (const other of params.otherActiveRenderApiSchedules) {
      if (other.id === params.currentScheduleId) continue;

      if (
        other.provider_service_id &&
        other.provider_service_id === integration.provider_project_id &&
        ((other.project_id && other.project_id !== projectId) ||
          (other.deployment_integration_id &&
            other.deployment_integration_id !== integration.id))
      ) {
        return {
          ok: false,
          error:
            "This Render service is already bound to another active Render API sleep schedule. Keep only one active Render API schedule per Render service.",
        };
      }

      if (
        other.deployment_integration_id &&
        other.deployment_integration_id !== integration.id
      ) {
        const overlappingMonitor = other.monitor_ids.find((id) =>
          selectedSet.has(id)
        );
        if (overlappingMonitor) {
          return {
            ok: false,
            error:
              "One or more selected monitors are already managed by another Render service API schedule. Assign each monitor to its own Render service.",
          };
        }
      }
    }
  }

  return { ok: true };
}

function parseIntHeader(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseRenderRateLimitHeaders(
  headers: Pick<Headers, "get">,
  nowMs: number = Date.now()
): RenderRateLimitInfo {
  const limit = parseIntHeader(headers.get("Ratelimit-Limit"));
  const remaining = parseIntHeader(headers.get("Ratelimit-Remaining"));
  const resetEpochSec = parseIntHeader(headers.get("Ratelimit-Reset"));
  const retryAfterRaw = headers.get("Retry-After");

  let resetAtMs: number | null = null;
  if (resetEpochSec !== null && resetEpochSec > 0) {
    resetAtMs = resetEpochSec * 1000;
  }

  let retryAfterMs: number | null = null;
  if (retryAfterRaw) {
    const seconds = Number(retryAfterRaw.trim());
    if (Number.isFinite(seconds) && seconds >= 0) {
      retryAfterMs = Math.round(seconds * 1000);
    } else {
      const parsedDate = Date.parse(retryAfterRaw);
      if (!Number.isNaN(parsedDate)) {
        retryAfterMs = Math.max(0, parsedDate - nowMs);
      }
    }
  } else if (resetAtMs !== null) {
    retryAfterMs = Math.max(0, resetAtMs - nowMs);
  }

  return { limit, remaining, resetAtMs, retryAfterMs };
}

function parseServicePayload(raw: unknown): RenderServiceDetails | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id : null;
  if (!id) return null;

  const suspendedRaw = obj.suspended;
  const suspended: RenderSuspendState =
    suspendedRaw === "suspended" || suspendedRaw === "not_suspended"
      ? suspendedRaw
      : "unknown";

  const suspenders = Array.isArray(obj.suspenders)
    ? obj.suspenders.filter((s): s is string => typeof s === "string")
    : [];

  const serviceDetails =
    obj.serviceDetails && typeof obj.serviceDetails === "object"
      ? (obj.serviceDetails as Record<string, unknown>)
      : null;

  return {
    id,
    name: typeof obj.name === "string" ? obj.name : null,
    type: typeof obj.type === "string" ? obj.type : null,
    suspended,
    suspenders,
    plan:
      serviceDetails && typeof serviceDetails.plan === "string"
        ? serviceDetails.plan
        : null,
  };
}

function extractRenderErrorMessage(raw: unknown, fallback: string): string {
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.message === "string" && obj.message.trim()) {
      return sanitizeErrorMessage(obj.message, 220);
    }
    if (typeof obj.error === "string" && obj.error.trim()) {
      return sanitizeErrorMessage(obj.error, 220);
    }
  }
  if (typeof raw === "string" && raw.trim()) {
    return sanitizeErrorMessage(raw, 220);
  }
  return fallback;
}

export function getBlockingNonUserSuspenders(suspenders: string[]): string[] {
  return suspenders.filter((s) => NON_USER_RENDER_SUSPENDERS.has(s));
}

async function performRenderRequest(params: {
  method: "GET" | "POST";
  path: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}): Promise<RenderApiCallResult> {
  const fetchFn = params.fetchImpl ?? fetch;
  const url = `${RENDER_API_BASE_URL}${params.path}`;

  try {
    const response = await fetchFn(url, {
      method: params.method,
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        Accept: "application/json",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(RENDER_API_TIMEOUT_MS),
    });

    const rateInfo = parseRenderRateLimitHeaders(response.headers);
    let parsedBody: unknown = null;
    try {
      const text = await response.text();
      if (text) {
        try {
          parsedBody = JSON.parse(text);
        } catch {
          parsedBody = text;
        }
      }
    } catch {
      parsedBody = null;
    }

    if (response.status === 202) {
      return {
        ok: true,
        httpStatus: 202,
        accepted: true,
        retryable: false,
        rateLimited: false,
        retryAfterMs: null,
        service: parseServicePayload(parsedBody),
        errorCode: null,
        errorMessage: null,
      };
    }

    if (response.ok) {
      return {
        ok: true,
        httpStatus: response.status,
        accepted: response.status === 204,
        retryable: false,
        rateLimited: false,
        retryAfterMs: null,
        service: parseServicePayload(parsedBody),
        errorCode: null,
        errorMessage: null,
      };
    }

    if (response.status === 429) {
      return {
        ok: false,
        httpStatus: 429,
        accepted: false,
        retryable: true,
        rateLimited: true,
        retryAfterMs: Math.max(15_000, rateInfo.retryAfterMs ?? 60_000),
        service: null,
        errorCode: "render_rate_limited",
        errorMessage: extractRenderErrorMessage(
          parsedBody,
          "Render API rate limit exceeded; backing off until reset."
        ),
      };
    }

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        httpStatus: response.status,
        accepted: false,
        retryable: false,
        rateLimited: false,
        retryAfterMs: null,
        service: null,
        errorCode: "render_auth_failed",
        errorMessage:
          "Render API authentication failed. Verify RENDER_API_KEY permissions in server environment.",
      };
    }

    if (response.status === 404) {
      return {
        ok: false,
        httpStatus: 404,
        accepted: false,
        retryable: false,
        rateLimited: false,
        retryAfterMs: null,
        service: null,
        errorCode: "render_service_not_found",
        errorMessage:
          "Render service was not found or is inaccessible with this RENDER_API_KEY.",
      };
    }

    if (response.status >= 500) {
      return {
        ok: false,
        httpStatus: response.status,
        accepted: false,
        retryable: true,
        rateLimited: false,
        retryAfterMs: null,
        service: null,
        errorCode: "render_upstream_5xx",
        errorMessage: extractRenderErrorMessage(
          parsedBody,
          `Render API returned server error (${response.status}).`
        ),
      };
    }

    return {
      ok: false,
      httpStatus: response.status,
      accepted: false,
      retryable: false,
      rateLimited: false,
      retryAfterMs: null,
      service: null,
      errorCode: "render_rejected",
      errorMessage: extractRenderErrorMessage(
        parsedBody,
        `Render API rejected the request (${response.status}).`
      ),
    };
  } catch (err) {
    const isTimeout =
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError");
    return {
      ok: false,
      httpStatus: null,
      accepted: false,
      retryable: true,
      rateLimited: false,
      retryAfterMs: null,
      service: null,
      errorCode: isTimeout ? "render_timeout" : "render_network_error",
      errorMessage: isTimeout
        ? "Render API request timed out."
        : sanitizeErrorMessage(err),
    };
  }
}

export interface RenderApiClient {
  getService: (serviceId: string, apiKey: string) => Promise<RenderApiCallResult>;
  suspendService: (serviceId: string, apiKey: string) => Promise<RenderApiCallResult>;
  resumeService: (serviceId: string, apiKey: string) => Promise<RenderApiCallResult>;
}

export function createRenderApiClient(
  fetchImpl: typeof fetch = fetch
): RenderApiClient {
  return {
    async getService(serviceId, apiKey) {
      if (!isValidRenderServiceId(serviceId)) {
        return {
          ok: false,
          httpStatus: null,
          accepted: false,
          retryable: false,
          rateLimited: false,
          retryAfterMs: null,
          service: null,
          errorCode: "invalid_render_service_id",
          errorMessage: 'Invalid Render service ID format (expected "srv-...").',
        };
      }
      return performRenderRequest({
        method: "GET",
        path: `/services/${encodeURIComponent(serviceId.trim())}`,
        apiKey,
        fetchImpl,
      });
    },

    async suspendService(serviceId, apiKey) {
      if (!isValidRenderServiceId(serviceId)) {
        return {
          ok: false,
          httpStatus: null,
          accepted: false,
          retryable: false,
          rateLimited: false,
          retryAfterMs: null,
          service: null,
          errorCode: "invalid_render_service_id",
          errorMessage: 'Invalid Render service ID format (expected "srv-...").',
        };
      }
      return performRenderRequest({
        method: "POST",
        path: `/services/${encodeURIComponent(serviceId.trim())}/suspend`,
        apiKey,
        fetchImpl,
      });
    },

    async resumeService(serviceId, apiKey) {
      if (!isValidRenderServiceId(serviceId)) {
        return {
          ok: false,
          httpStatus: null,
          accepted: false,
          retryable: false,
          rateLimited: false,
          retryAfterMs: null,
          service: null,
          errorCode: "invalid_render_service_id",
          errorMessage: 'Invalid Render service ID format (expected "srv-...").',
        };
      }
      return performRenderRequest({
        method: "POST",
        path: `/services/${encodeURIComponent(serviceId.trim())}/resume`,
        apiKey,
        fetchImpl,
      });
    },
  };
}
