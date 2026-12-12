import crypto from "crypto";

const SENSITIVE_PATTERNS: Array<{ regex: RegExp; replacement: string }> = [
  // Authorization / Bearer / API keys
  {
    regex: /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi,
    replacement: "$1 [REDACTED]",
  },
  {
    regex: /\b(re|sk|pk|sb|ghp|rnd|eyJ)[A-Za-z0-9_\-.]{12,}/g,
    replacement: "[REDACTED_TOKEN]",
  },
  // URLs with embedded credentials or query strings
  {
    regex: /https?:\/\/[^\s"'<>]+/gi,
    replacement: ((): string => "[URL_REDACTED]")(),
  },
  // Cookie / Set-Cookie values
  {
    regex: /(cookie|authorization|x-api-key)\s*[:=]\s*[^\s,;]+/gi,
    replacement: "$1=[REDACTED]",
  },
];

/**
 * Redacts credentials, tokens, query parameters, and truncates long raw error messages
 * before persisting to monitor_checks, incidents, monitoring_runs, or server logs.
 */
export function sanitizeErrorMessage(
  input: unknown,
  maxLength: number = 240
): string {
  let raw = "";
  if (typeof input === "string") {
    raw = input;
  } else if (input instanceof Error) {
    raw = input.message || input.name;
  } else if (input !== null && input !== undefined) {
    raw = String(input);
  }

  // Strip stack traces or multi-line dumps
  let cleaned = raw.split(/\r?\n/)[0]?.trim() ?? "";

  for (const { regex, replacement } of SENSITIVE_PATTERNS) {
    cleaned = cleaned.replace(regex, replacement);
  }

  cleaned = cleaned.replace(/\s+/g, " ").trim();

  if (!cleaned) {
    return "Unexpected monitoring error";
  }

  if (cleaned.length > maxLength) {
    return `${cleaned.slice(0, maxLength - 3)}...`;
  }

  return cleaned;
}

/**
 * Constant-time secret comparison to prevent timing side-channel attacks on internal routes.
 */
export function timingSafeCompare(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) {
    // Compare against dummy buffer of same length to keep constant-time profile
    crypto.timingSafeEqual(a, a);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

/**
 * Structured server logger that attaches run/correlation context without leaking secrets.
 */
export function logStructured(
  level: "info" | "warn" | "error",
  event: string,
  meta: Record<string, unknown> = {}
): void {
  const safeMeta: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    const lower = key.toLowerCase();
    if (
      lower.includes("secret") ||
      lower.includes("token") ||
      lower.includes("key") ||
      lower.includes("password") ||
      lower.includes("cookie") ||
      lower.includes("authorization")
    ) {
      safeMeta[key] = "[REDACTED]";
    } else if (typeof value === "string") {
      safeMeta[key] = sanitizeErrorMessage(value, 300);
    } else {
      safeMeta[key] = value;
    }
  }

  const entry = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    ...safeMeta,
  });

  if (level === "error") {
    console.error(entry);
  } else if (level === "warn") {
    console.warn(entry);
  } else {
    console.info(entry);
  }
}
