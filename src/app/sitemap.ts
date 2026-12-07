import type { MetadataRoute } from "next";

/**
 * PulseWatch is a private, single-owner monitoring dashboard with no public HTML pages.
 * Private dashboard routes, setup/auth routes, and API endpoints are intentionally
 * excluded from the sitemap.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  return [];
}
