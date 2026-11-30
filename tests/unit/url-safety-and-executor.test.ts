import { describe, expect, it } from "vitest";
import {
  doesResponseBodyMatchExpected,
  executeMonitorCheck,
} from "@/server/monitoring/check-executor";
import {
  UnsafeUrlError,
  isBlockedIpAddress,
  parseAndValidateUrlSyntax,
  resolveAndValidateTarget,
} from "@/server/monitoring/url-safety";

describe("URL Safety & Connection-Time SSRF Protection (MASTER_PLAN §7.3)", () => {
  it("blocks private, loopback, link-local, metadata, multicast, and IPv4-mapped IPv6 addresses", () => {
    const blockedIps = [
      "127.0.0.1",
      "127.255.255.254",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.5",
      "fe80::1",
      "fc00::1",
      "fd12:3456:789a::1",
      "ff02::1",
      "64:ff9b::169.254.169.254",
    ];

    for (const ip of blockedIps) {
      expect(isBlockedIpAddress(ip), `Expected ${ip} to be blocked`).toBe(true);
    }

    const publicIps = ["1.1.1.1", "8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"];
    for (const ip of publicIps) {
      expect(isBlockedIpAddress(ip), `Expected ${ip} to be allowed`).toBe(false);
    }
  });

  it("rejects unsafe schemes, embedded credentials, localhost, and internal hostnames", () => {
    const invalidUrls = [
      "ftp://example.com/file",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "https://user:secret@example.com/health",
      "http://localhost:3000/api/health",
      "http://sub.localhost/test",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://127.0.0.1:8080",
      "http://[::1]:3000",
      "http://2130706433", // decimal integer 127.0.0.1 normalized by URL parser
      "http://0x7f000001", // hex 127.0.0.1 normalized by URL parser
      "http://intranet/status",
    ];

    for (const url of invalidUrls) {
      expect(
        () => parseAndValidateUrlSyntax(url),
        `Expected ${url} to throw UnsafeUrlError`
      ).toThrow(UnsafeUrlError);
    }

    expect(() =>
      parseAndValidateUrlSyntax("https://api.example.com/health")
    ).not.toThrow();
  });

  it("rejects hostnames that resolve to ANY private or metadata IP (DNS rebinding guard)", async () => {
    await expect(
      resolveAndValidateTarget("https://rebind.example.com/health", async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "169.254.169.254", family: 4 },
      ])
    ).rejects.toThrow(UnsafeUrlError);

    const safe = await resolveAndValidateTarget(
      "https://api.example.com/health",
      async () => [{ address: "93.184.216.34", family: 4 }]
    );
    expect(safe.address).toBe("93.184.216.34");
    expect(safe.family).toBe(4);
  });

  it("executes HTTP checks with status validation, body assertion, timeout, and redirect SSRF revalidation", async () => {
    const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];

    // 1. Successful 200 with body match
    const okResult = await executeMonitorCheck(
      {
        targetUrl: "https://api.example.com/health",
        httpMethod: "GET",
        expectedStatusCodes: [200],
        expectedBodyText: '"status":"ok"',
        timeoutMs: 5000,
        slowThresholdMs: 2000,
      },
      {
        dnsLookupFn: publicDns,
        hopExecutor: async () => ({
          statusCode: 200,
          locationHeader: null,
          bodyText: '{"status":"ok"}',
        }),
      }
    );
    expect(okResult.outcome).toBe("success");
    expect(okResult.httpStatus).toBe(200);
    expect(okResult.errorCode).toBeNull();

    // 2. HTTP 503 failure
    const httpErr = await executeMonitorCheck(
      {
        targetUrl: "https://api.example.com/health",
        httpMethod: "GET",
        expectedStatusCodes: null,
        expectedBodyText: null,
        timeoutMs: 5000,
        slowThresholdMs: 2000,
      },
      {
        dnsLookupFn: publicDns,
        hopExecutor: async () => ({
          statusCode: 503,
          locationHeader: null,
          bodyText: "",
        }),
      }
    );
    expect(httpErr.outcome).toBe("failure");
    expect(httpErr.httpStatus).toBe(503);
    expect(httpErr.errorCode).toBe("http_status_mismatch");

    // 3. Content mismatch failure
    const contentErr = await executeMonitorCheck(
      {
        targetUrl: "https://api.example.com/health",
        httpMethod: "GET",
        expectedStatusCodes: [200],
        expectedBodyText: "READY",
        timeoutMs: 5000,
        slowThresholdMs: 2000,
      },
      {
        dnsLookupFn: publicDns,
        hopExecutor: async () => ({
          statusCode: 200,
          locationHeader: null,
          bodyText: "MAINTENANCE",
        }),
      }
    );
    expect(contentErr.outcome).toBe("failure");
    expect(contentErr.errorCode).toBe("content_mismatch");

    // 4. Timeout classification
    const timeoutResult = await executeMonitorCheck(
      {
        targetUrl: "https://api.example.com/slow",
        httpMethod: "GET",
        expectedStatusCodes: null,
        expectedBodyText: null,
        timeoutMs: 1000,
        slowThresholdMs: 500,
      },
      {
        dnsLookupFn: publicDns,
        hopExecutor: async () => {
          const err = new Error("Request timed out after 1000 ms");
          (err as NodeJS.ErrnoException).code = "ETIMEDOUT";
          throw err;
        },
      }
    );
    expect(timeoutResult.outcome).toBe("timeout");
    expect(timeoutResult.errorCode).toBe("timeout");

    // 5. Redirect to AWS/GCP metadata IP MUST be blocked on hop revalidation
    const ssrfRedirect = await executeMonitorCheck(
      {
        targetUrl: "https://api.example.com/redirect",
        httpMethod: "GET",
        expectedStatusCodes: null,
        expectedBodyText: null,
        timeoutMs: 5000,
        slowThresholdMs: 2000,
      },
      {
        dnsLookupFn: publicDns,
        hopExecutor: async () => ({
          statusCode: 302,
          locationHeader: "http://169.254.169.254/latest/meta-data/",
          bodyText: "",
        }),
      }
    );
    expect(ssrfRedirect.outcome).toBe("failure");
    expect(ssrfRedirect.errorCode).toBe("blocked_ip");

    // 6. Excessive redirect loop blocked
    const redirectLoop = await executeMonitorCheck(
      {
        targetUrl: "https://api.example.com/loop",
        httpMethod: "GET",
        expectedStatusCodes: null,
        expectedBodyText: null,
        timeoutMs: 5000,
        slowThresholdMs: 2000,
      },
      {
        dnsLookupFn: publicDns,
        maxRedirects: 2,
        hopExecutor: async () => ({
          statusCode: 302,
          locationHeader: "https://api.example.com/loop",
          bodyText: "",
        }),
      }
    );
    expect(redirectLoop.outcome).toBe("failure");
    expect(redirectLoop.errorCode).toBe("too_many_redirects");
  });

  it("matches JSON health responses with dynamic timestamps while still failing degraded/down JSON values", async () => {
    const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
    const expectedJson =
      '{"status":"UP","checks":{"mongodb":"UP","storage":"UP"},"timestamp":"2026-11-30T17:03:25.617462154Z"}';

    // Exact JSON with updated timestamp + pretty whitespace -> succeeds
    const healthyCheck = await executeMonitorCheck(
      {
        targetUrl: "https://api.example.com/health",
        httpMethod: "GET",
        expectedStatusCodes: [200],
        expectedBodyText: expectedJson,
        timeoutMs: 5000,
        slowThresholdMs: 2000,
      },
      {
        dnsLookupFn: publicDns,
        hopExecutor: async () => ({
          statusCode: 200,
          locationHeader: null,
          bodyText: JSON.stringify(
            {
              timestamp: "2026-11-30T17:15:00.999999999Z",
              checks: { storage: "UP", mongodb: "UP" },
              status: "UP",
            },
            null,
            2
          ),
        }),
      }
    );
    expect(healthyCheck.outcome).toBe("success");
    expect(healthyCheck.errorCode).toBeNull();

    // Accidental outer quotes around expected JSON -> still works
    expect(
      doesResponseBodyMatchExpected(
        '{"status":"UP","checks":{"mongodb":"UP","storage":"UP"},"timestamp":"2026-11-30T17:20:00Z"}',
        `"${expectedJson}"`
      )
    ).toBe(true);

    // Nested dependency unhealthy -> MUST fail content_mismatch
    const unhealthyDep = await executeMonitorCheck(
      {
        targetUrl: "https://api.example.com/health",
        httpMethod: "GET",
        expectedStatusCodes: [200],
        expectedBodyText: expectedJson,
        timeoutMs: 5000,
        slowThresholdMs: 2000,
      },
      {
        dnsLookupFn: publicDns,
        hopExecutor: async () => ({
          statusCode: 200,
          locationHeader: null,
          bodyText:
            '{"status":"DOWN","checks":{"mongodb":"DOWN","storage":"UP"},"timestamp":"2026-11-30T17:15:00Z"}',
        }),
      }
    );
    expect(unhealthyDep.outcome).toBe("failure");
    expect(unhealthyDep.errorCode).toBe("content_mismatch");
  });
});
