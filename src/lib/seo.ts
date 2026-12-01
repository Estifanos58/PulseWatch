export const SITE_NAME = "PulseWatch";
export const SITE_TITLE = "PulseWatch — Uptime & Availability Monitoring";
export const SITE_DESCRIPTION =
  "Monitor deployed web apps, APIs, and health endpoints in real time with latency analytics, incident alerts, and deployment tracking on PulseWatch.";

function normalizeUrl(raw: string | undefined): string | null {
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
    return parsed.origin;
  } catch {
    return null;
  }
}

export function resolveSiteUrl(): string {
  return (
    normalizeUrl(process.env.APP_BASE_URL) ??
    normalizeUrl(process.env.APP_URL) ??
    normalizeUrl(process.env.VERCEL_PROJECT_PRODUCTION_URL) ??
    normalizeUrl(process.env.VERCEL_URL) ??
    "http://localhost:3000"
  );
}

export function buildWebApplicationJsonLd(siteUrl: string) {
  return {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: SITE_NAME,
    url: siteUrl,
    applicationCategory: "DeveloperApplication",
    operatingSystem: "All",
    description: SITE_DESCRIPTION,
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
    },
  };
}
