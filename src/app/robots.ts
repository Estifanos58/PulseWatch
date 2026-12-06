import type { MetadataRoute } from "next";
import { resolveSiteUrl } from "@/lib/seo";

export default function robots(): MetadataRoute.Robots {
  const siteUrl = resolveSiteUrl();

  return {
    rules: [
      {
        userAgent: "*",
        allow: [
          "/",
          "/dashboard",
          "/projects",
          "/deployments",
          "/scheduling",
          "/incidents",
          "/settings",
          "/setup",
        ],
        disallow: ["/api/internal/", "/api/health/"],
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
    host: siteUrl,
  };
}
