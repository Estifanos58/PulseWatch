import type { Metadata, Viewport } from "next";
import { Toaster } from "sonner";
import { ThemeProvider } from "@/components/shared/theme-provider";
import {
  PRIVATE_NOINDEX_ROBOTS,
  SITE_DESCRIPTION,
  SITE_NAME,
  SITE_TITLE,
  buildWebApplicationJsonLd,
  resolveProductionSiteUrl,
  resolveSiteUrl,
} from "@/lib/seo";
import "./globals.css";

const productionSiteUrl = resolveProductionSiteUrl();
const metadataBaseUrl = resolveSiteUrl();

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fafafa" },
    { media: "(prefers-color-scheme: dark)", color: "#09090b" },
  ],
};

export const metadata: Metadata = {
  metadataBase: new URL(metadataBaseUrl),
  title: {
    default: SITE_TITLE,
    template: `%s | ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  keywords: [
    "uptime monitoring",
    "availability monitoring",
    "health check monitor",
    "latency analytics",
    "incident management",
    "deployment monitoring",
    "service sleep scheduling",
    "PulseWatch",
  ],
  authors: [{ name: SITE_NAME }],
  creator: SITE_NAME,
  publisher: SITE_NAME,
  category: "Developer Tools",
  ...(productionSiteUrl
    ? {
        alternates: {
          canonical: "/",
        },
      }
    : {}),
  openGraph: {
    type: "website",
    locale: "en_US",
    ...(productionSiteUrl ? { url: productionSiteUrl } : {}),
    siteName: SITE_NAME,
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
  robots: PRIVATE_NOINDEX_ROBOTS,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const jsonLd = buildWebApplicationJsonLd(productionSiteUrl);

  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link
          href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Outfit:wght@500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      </head>
      <body className="min-h-screen console-canvas text-foreground antialiased selection:bg-accent/25 selection:text-foreground">
        <ThemeProvider>
          {children}
          <Toaster
            position="bottom-right"
            richColors
            toastOptions={{
              className:
                "font-sans text-sm border border-border bg-card text-foreground shadow-xl",
            }}
          />
        </ThemeProvider>
      </body>
    </html>
  );
}
