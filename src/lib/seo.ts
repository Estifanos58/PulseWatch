import type { Metadata } from "next";

export const SITE_NAME = "PulseWatch";
export const SITE_TITLE = "PulseWatch — Private Uptime & Deployment Monitoring";
export const SITE_DESCRIPTION =
  "Private single-owner uptime monitoring and deployment intelligence platform with 1-minute health checks, latency analytics, incident alerts, and service sleep scheduling.";

export const PRIVATE_NOINDEX_ROBOTS: Exclude<
  NonNullable<Metadata["robots"]>,
  string
> = {
  index: false,
  follow: false,
  nocache: true,
  googleBot: {
    index: false,
    follow: false,
    noimageindex: true,
  },
};

function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "[::1]" ||
    normalized === "0.0.0.0" ||
    normalized.endsWith(".local")
  );
}

function normalizeUrl(
  raw: string | undefined,
  options: { rejectLocalhost?: boolean } = {}
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.startsWith("your-") ||
    trimmed.startsWith("replace-with-") ||
    trimmed === "MY_APP_URL"
  ) {
    return null;
  }

  const withProtocol =
    trimmed.startsWith("http://") || trimmed.startsWith("https://")
      ? trimmed
      : `https://${trimmed}`;

  try {
    const parsed = new URL(withProtocol);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (options.rejectLocalhost && isLocalHostname(parsed.hostname)) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Resolves the configured non-localhost production origin for canonical metadata,
 * Open Graph URLs, and robots host/sitemap directives. Never uses preview
 * deployment URLs (`VERCEL_URL`) or localhost as a production canonical domain.
 */
export function resolveProductionSiteUrl(): string | null {
  return (
    normalizeUrl(process.env.APP_BASE_URL, { rejectLocalhost: true }) ??
    normalizeUrl(process.env.APP_URL, { rejectLocalhost: true }) ??
    normalizeUrl(process.env.VERCEL_PROJECT_PRODUCTION_URL, {
      rejectLocalhost: true,
    })
  );
}

export function resolveSiteUrl(): string {
  return resolveProductionSiteUrl() ?? "http://localhost:3000";
}

export function buildWebApplicationJsonLd(siteUrl: string | null) {
  return {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: SITE_NAME,
    ...(siteUrl ? { url: siteUrl } : {}),
    applicationCategory: "DeveloperApplication",
    operatingSystem: "All",
    description: SITE_DESCRIPTION,
  };
}
