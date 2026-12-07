import type { MetadataRoute } from "next";
import { resolveProductionSiteUrl } from "@/lib/seo";

export default function robots(): MetadataRoute.Robots {
  const productionUrl = resolveProductionSiteUrl();

  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/api/public/"],
        disallow: [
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
        ],
      },
    ],
    ...(productionUrl
      ? {
          sitemap: `${productionUrl}/sitemap.xml`,
          host: productionUrl,
        }
      : {}),
  };
}
