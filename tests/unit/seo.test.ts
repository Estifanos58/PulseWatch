import { afterEach, describe, expect, it } from "vitest";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import {
  PRIVATE_NOINDEX_ROBOTS,
  SITE_DESCRIPTION,
  SITE_NAME,
  buildWebApplicationJsonLd,
  resolveProductionSiteUrl,
  resolveSiteUrl,
} from "@/lib/seo";

const ENV_KEYS = [
  "APP_BASE_URL",
  "APP_URL",
  "VERCEL_PROJECT_PRODUCTION_URL",
  "VERCEL_URL",
] as const;

const originalEnv = Object.fromEntries(
  ENV_KEYS.map((key) => [key, process.env[key]])
) as Record<(typeof ENV_KEYS)[number], string | undefined>;

function resetSeoEnv() {
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = originalEnv[key];
    }
  }
}

describe("SEO, Robots, Sitemap & Structured Data", () => {
  afterEach(() => {
    resetSeoEnv();
  });

  it("never uses localhost or preview VERCEL_URL as the production canonical domain", () => {
    process.env.APP_BASE_URL = "http://localhost:3000";
    delete process.env.APP_URL;
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    process.env.VERCEL_URL = "pulsewatch-preview-abc123.vercel.app";

    expect(resolveProductionSiteUrl()).toBeNull();
    expect(resolveSiteUrl()).toBe("http://localhost:3000");

    process.env.VERCEL_PROJECT_PRODUCTION_URL = "pulsewatch.example.com";
    expect(resolveProductionSiteUrl()).toBe("https://pulsewatch.example.com");

    process.env.APP_BASE_URL = "https://monitor.example.org/dashboard";
    expect(resolveProductionSiteUrl()).toBe("https://monitor.example.org");
    expect(resolveSiteUrl()).toBe("https://monitor.example.org");
  });

  it("omits unsupported pricing claims from WebApplication JSON-LD", () => {
    const jsonLd = buildWebApplicationJsonLd("https://monitor.example.org");

    expect(jsonLd).toEqual({
      "@context": "https://schema.org",
      "@type": "WebApplication",
      name: SITE_NAME,
      url: "https://monitor.example.org",
      applicationCategory: "DeveloperApplication",
      operatingSystem: "All",
      description: SITE_DESCRIPTION,
    });
    expect("offers" in jsonLd).toBe(false);

    const withoutUrl = buildWebApplicationJsonLd(null);
    expect("url" in withoutUrl).toBe(false);
  });

  it("marks private application pages as noindex and nofollow", () => {
    expect(PRIVATE_NOINDEX_ROBOTS.index).toBe(false);
    expect(PRIVATE_NOINDEX_ROBOTS.follow).toBe(false);
  });

  it("disallows private routes and internal/health APIs in robots.txt", () => {
    process.env.APP_BASE_URL = "https://monitor.example.org";
    const result = robots();
    const rules = Array.isArray(result.rules) ? result.rules[0] : result.rules;

    expect(rules?.disallow).toEqual(
      expect.arrayContaining([
        "/dashboard",
        "/projects",
        "/deployments",
        "/scheduling",
        "/incidents",
        "/settings",
        "/setup",
        "/login",
        "/api/internal/",
        "/api/health",
      ])
    );
    expect(rules?.allow).toEqual(["/api/public/"]);
    expect(result.host).toBe("https://monitor.example.org");
    expect(result.sitemap).toBe("https://monitor.example.org/sitemap.xml");
  });

  it("excludes all private routes and API endpoints from sitemap.xml", () => {
    expect(sitemap()).toEqual([]);
  });
});
