import http from "http";
import https from "https";
import type { LookupFunction } from "net";
import { performance } from "perf_hooks";
import {
  MONITORING_DEFAULTS,
  type CheckOutcome,
  type HttpMethod,
} from "@/lib/constants/monitoring";
import { classifyCheckOutcome } from "@/server/monitoring/state-machine";
import {
  UnsafeUrlError,
  resolveAndValidateTarget,
  type DnsLookupFn,
  type ResolvedSafeTarget,
} from "@/server/monitoring/url-safety";
import { sanitizeErrorMessage } from "@/server/security/sanitize";

export interface CheckExecutionConfig {
  targetUrl: string;
  httpMethod: HttpMethod;
  expectedStatusCodes: number[] | null;
  expectedBodyText: string | null;
  timeoutMs: number;
  slowThresholdMs: number;
}

export interface CheckExecutionResult {
  startedAt: string;
  completedAt: string;
  outcome: CheckOutcome;
  httpStatus: number | null;
  responseTimeMs: number | null;
  errorCode: string | null;
  errorSummary: string | null;
  redirectCount: number;
}

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

export function isExpectedHttpStatus(
  status: number,
  expectedCodes: number[] | null
): boolean {
  if (!expectedCodes || expectedCodes.length === 0) {
    return status >= 200 && status <= 299;
  }
  return expectedCodes.includes(status);
}

interface RawHopResponse {
  statusCode: number;
  locationHeader: string | null;
  bodyText: string;
}

function createTimeoutError(timeoutMs: number): NodeJS.ErrnoException {
  const err = new Error(`Request timed out after ${timeoutMs} ms`) as NodeJS.ErrnoException;
  err.code = "ETIMEDOUT";
  return err;
}

/**
 * Races an async operation (such as DNS lookup) against the remaining wall-clock
 * check deadline so a hanging resolver cannot exceed the configured timeout.
 */
function raceWithDeadline<T>(
  promise: Promise<T>,
  remainingMs: number,
  totalTimeoutMs: number
): Promise<T> {
  if (remainingMs <= 0) {
    return Promise.reject(createTimeoutError(totalTimeoutMs));
  }
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(createTimeoutError(totalTimeoutMs));
    }, remainingMs);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Executes a single HTTP/HTTPS hop pinned directly to the already-validated IP
 * address via a custom `lookup` callback so Node.js NEVER performs a second DNS
 * lookup at socket-connect time (preventing DNS rebinding attacks).
 *
 * Uses a hard wall-clock deadline timer (in addition to socket timeout) so
 * slow-drip response bodies and stalled TLS handshakes cannot bypass `timeoutMs`.
 */
function executePinnedHop(params: {
  target: ResolvedSafeTarget;
  method: HttpMethod;
  timeoutMs: number;
  readBody: boolean;
  maxBodyBytes: number;
}): Promise<RawHopResponse> {
  return new Promise((resolve, reject) => {
    if (params.timeoutMs <= 0) {
      reject(createTimeoutError(params.timeoutMs));
      return;
    }

    const isHttps = params.target.url.protocol === "https:";
    const transport = isHttps ? https : http;

    const pinnedLookup: LookupFunction = (_hostname, options, callback) => {
      if (typeof options === "object" && options !== null && options.all) {
        callback(null, [
          { address: params.target.address, family: params.target.family },
        ]);
        return;
      }
      callback(null, params.target.address, params.target.family);
    };

    const port = params.target.url.port
      ? Number(params.target.url.port)
      : isHttps
        ? 443
        : 80;

    const requestOptions: https.RequestOptions = {
      protocol: params.target.url.protocol,
      hostname: params.target.url.hostname,
      port,
      path: `${params.target.url.pathname}${params.target.url.search}`,
      method: params.method,
      lookup: pinnedLookup,
      timeout: params.timeoutMs,
      headers: {
        Host: params.target.url.host,
        "User-Agent": "PulseWatch-Monitor/1.0 (+https://pulsewatch.internal)",
        Accept: "*/*",
        "Cache-Control": "no-store, no-cache",
        Connection: "close",
      },
      ...(isHttps
        ? {
            servername: params.target.hostname,
            rejectUnauthorized: true,
          }
        : {}),
    };

    let settled = false;
    let activeRes: http.IncomingMessage | null = null;

    const cleanupTimer = () => {
      clearTimeout(wallClockTimer);
    };

    const finishSuccess = (result: RawHopResponse) => {
      if (settled) return;
      settled = true;
      cleanupTimer();
      resolve(result);
    };

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanupTimer();
      reject(err);
    };

    const req = transport.request(requestOptions, (res) => {
      activeRes = res;
      const statusCode = res.statusCode ?? 0;
      const rawLocation = res.headers.location;
      const locationHeader = Array.isArray(rawLocation)
        ? rawLocation[0] ?? null
        : rawLocation ?? null;

      if (
        REDIRECT_STATUS_CODES.has(statusCode) ||
        !params.readBody ||
        params.method === "HEAD"
      ) {
        // Drain/destroy socket immediately without reading large payloads
        res.resume();
        res.destroy();
        finishSuccess({ statusCode, locationHeader, bodyText: "" });
        return;
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;

      res.on("data", (chunk: Buffer) => {
        if (settled) return;
        const remaining = params.maxBodyBytes - totalBytes;
        if (remaining > 0) {
          const slice =
            chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
          chunks.push(slice);
          totalBytes += slice.length;
        }
        if (totalBytes >= params.maxBodyBytes) {
          res.destroy();
          finishSuccess({
            statusCode,
            locationHeader,
            bodyText: Buffer.concat(chunks).toString("utf8"),
          });
        }
      });

      res.on("end", () => {
        finishSuccess({
          statusCode,
          locationHeader,
          bodyText: Buffer.concat(chunks).toString("utf8"),
        });
      });

      res.on("error", (err) => {
        if (!settled) {
          finishError(err);
        }
      });
    });

    const wallClockTimer = setTimeout(() => {
      const err = createTimeoutError(params.timeoutMs);
      if (activeRes && !activeRes.destroyed) {
        activeRes.destroy(err);
      }
      if (!req.destroyed) {
        req.destroy(err);
      }
      finishError(err);
    }, params.timeoutMs);

    req.setTimeout(params.timeoutMs, () => {
      const err = createTimeoutError(params.timeoutMs);
      if (activeRes && !activeRes.destroyed) {
        activeRes.destroy(err);
      }
      req.destroy(err);
      finishError(err);
    });

    req.on("error", (err) => {
      finishError(err);
    });

    req.end();
  });
}

function classifyNetworkError(err: unknown): {
  code: string;
  timedOut: boolean;
  summary: string;
} {
  if (err instanceof UnsafeUrlError) {
    return {
      code: err.code,
      timedOut: false,
      summary: sanitizeErrorMessage(err.message),
    };
  }

  const nodeErr = err as NodeJS.ErrnoException | undefined;
  const rawCode = nodeErr?.code ?? "";

  if (rawCode === "ETIMEDOUT" || rawCode === "ABORT_ERR") {
    return {
      code: "timeout",
      timedOut: true,
      summary: sanitizeErrorMessage(nodeErr?.message ?? "Request timed out"),
    };
  }

  if (rawCode === "ENOTFOUND" || rawCode === "EAI_AGAIN") {
    return {
      code: "dns_error",
      timedOut: false,
      summary: "DNS lookup failed for target host",
    };
  }

  if (
    rawCode.startsWith("ERR_TLS") ||
    rawCode.includes("CERT") ||
    rawCode === "DEPTH_ZERO_SELF_SIGNED_CERT" ||
    rawCode === "UNABLE_TO_VERIFY_LEAF_SIGNATURE"
  ) {
    return {
      code: "tls_error",
      timedOut: false,
      summary: `TLS certificate verification failed (${rawCode || "TLS_ERROR"})`,
    };
  }

  if (
    rawCode === "ECONNREFUSED" ||
    rawCode === "ECONNRESET" ||
    rawCode === "EHOSTUNREACH" ||
    rawCode === "ENETUNREACH" ||
    rawCode === "EPIPE"
  ) {
    return {
      code: "connection_error",
      timedOut: false,
      summary: `Connection failed (${rawCode})`,
    };
  }

  return {
    code: "network_error",
    timedOut: false,
    summary: sanitizeErrorMessage(nodeErr?.message ?? "Network check failed"),
  };
}

export interface ExecutorOptions {
  dnsLookupFn?: DnsLookupFn;
  hopExecutor?: typeof executePinnedHop;
  maxRedirects?: number;
}

/**
 * Executes a full HTTP availability check with connection-time SSRF defense,
 * hop-by-hop redirect revalidation, monotonic latency measurement, status-code
 * checks, and bounded plain-text response assertions.
 */
export async function executeMonitorCheck(
  config: CheckExecutionConfig,
  options: ExecutorOptions = {}
): Promise<CheckExecutionResult> {
  const startedDate = new Date();
  const startMono = performance.now();
  const deadlineMono = startMono + config.timeoutMs;
  const maxRedirects = options.maxRedirects ?? MONITORING_DEFAULTS.MAX_REDIRECT_HOPS;
  const runHop = options.hopExecutor ?? executePinnedHop;

  let currentUrl = config.targetUrl;
  let currentMethod: HttpMethod = config.httpMethod;
  let redirectCount = 0;

  try {
    while (true) {
      const remainingBeforeDns = Math.floor(deadlineMono - performance.now());
      if (remainingBeforeDns <= 0) {
        throw createTimeoutError(config.timeoutMs);
      }

      // Revalidate destination URL and pin resolved public IP before EVERY hop,
      // bounded by the remaining overall wall-clock check deadline.
      const safeTarget = await raceWithDeadline(
        resolveAndValidateTarget(currentUrl, options.dnsLookupFn),
        remainingBeforeDns,
        config.timeoutMs
      );

      const remainingBeforeHop = Math.floor(deadlineMono - performance.now());
      if (remainingBeforeHop <= 0) {
        throw createTimeoutError(config.timeoutMs);
      }

      const response = await raceWithDeadline(
        runHop({
          target: safeTarget,
          method: currentMethod,
          timeoutMs: remainingBeforeHop,
          readBody: Boolean(config.expectedBodyText),
          maxBodyBytes: MONITORING_DEFAULTS.MAX_RESPONSE_BODY_BYTES,
        }),
        remainingBeforeHop,
        config.timeoutMs
      );

      if (REDIRECT_STATUS_CODES.has(response.statusCode)) {
        if (!response.locationHeader) {
          const elapsed = Math.round(performance.now() - startMono);
          return {
            startedAt: startedDate.toISOString(),
            completedAt: new Date().toISOString(),
            outcome: "failure",
            httpStatus: response.statusCode,
            responseTimeMs: elapsed,
            errorCode: "redirect_error",
            errorSummary: `HTTP ${response.statusCode} redirect missing Location header`,
            redirectCount,
          };
        }

        if (redirectCount >= maxRedirects) {
          const elapsed = Math.round(performance.now() - startMono);
          return {
            startedAt: startedDate.toISOString(),
            completedAt: new Date().toISOString(),
            outcome: "failure",
            httpStatus: response.statusCode,
            responseTimeMs: elapsed,
            errorCode: "too_many_redirects",
            errorSummary: `Exceeded maximum of ${maxRedirects} redirects`,
            redirectCount,
          };
        }

        try {
          currentUrl = new URL(response.locationHeader, safeTarget.url).toString();
        } catch {
          const elapsed = Math.round(performance.now() - startMono);
          return {
            startedAt: startedDate.toISOString(),
            completedAt: new Date().toISOString(),
            outcome: "failure",
            httpStatus: response.statusCode,
            responseTimeMs: elapsed,
            errorCode: "redirect_error",
            errorSummary: "Invalid redirect Location URL",
            redirectCount,
          };
        }

        if (response.statusCode === 303 && currentMethod !== "HEAD") {
          currentMethod = "GET";
        }

        redirectCount += 1;
        continue;
      }

      const elapsedMs = Math.max(1, Math.round(performance.now() - startMono));
      const completedAt = new Date().toISOString();

      const statusValid = isExpectedHttpStatus(
        response.statusCode,
        config.expectedStatusCodes
      );

      if (!statusValid) {
        return {
          startedAt: startedDate.toISOString(),
          completedAt,
          outcome: "failure",
          httpStatus: response.statusCode,
          responseTimeMs: elapsedMs,
          errorCode: "http_status_mismatch",
          errorSummary: `Received unexpected HTTP status ${response.statusCode}`,
          redirectCount,
        };
      }

      if (
        config.expectedBodyText &&
        config.httpMethod === "GET" &&
        !response.bodyText.includes(config.expectedBodyText)
      ) {
        return {
          startedAt: startedDate.toISOString(),
          completedAt,
          outcome: "failure",
          httpStatus: response.statusCode,
          responseTimeMs: elapsedMs,
          errorCode: "content_mismatch",
          errorSummary: "Response body did not contain expected text",
          redirectCount,
        };
      }

      const outcome = classifyCheckOutcome({
        ok: true,
        timedOut: false,
        responseTimeMs: elapsedMs,
        slowThresholdMs: config.slowThresholdMs,
      });

      return {
        startedAt: startedDate.toISOString(),
        completedAt,
        outcome,
        httpStatus: response.statusCode,
        responseTimeMs: elapsedMs,
        errorCode: null,
        errorSummary: null,
        redirectCount,
      };
    }
  } catch (err) {
    const elapsedMs = Math.round(performance.now() - startMono);
    const classified = classifyNetworkError(err);
    const outcome = classifyCheckOutcome({
      ok: false,
      timedOut: classified.timedOut,
      responseTimeMs: elapsedMs,
      slowThresholdMs: config.slowThresholdMs,
    });

    return {
      startedAt: startedDate.toISOString(),
      completedAt: new Date().toISOString(),
      outcome,
      httpStatus: null,
      responseTimeMs: elapsedMs,
      errorCode: classified.code,
      errorSummary: classified.summary,
      redirectCount,
    };
  }
}
