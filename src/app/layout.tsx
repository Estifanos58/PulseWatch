import type { Metadata } from "next";
import { Toaster } from "sonner";
import { ThemeProvider } from "@/components/shared/theme-provider";
import "./globals.css";

export const metadata: Metadata = {
  title: "PulseWatch — Uptime & Availability Monitoring",
  description:
    "Private, single-owner uptime and availability monitoring platform built as a Next.js modular monolith with Supabase PostgreSQL, scheduled monitoring, Resend alerting, and a sanitized public status API.",
  openGraph: {
    title: "PulseWatch — Uptime & Availability Monitoring",
    description:
      "Private, single-owner uptime and availability monitoring platform built as a Next.js modular monolith with Supabase PostgreSQL, scheduled monitoring, Resend alerting, and a sanitized public status API.",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@500;600;700&family=Public+Sans:wght@400;500;600&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="min-h-screen bg-background text-foreground antialiased">
        <ThemeProvider>
          {children}
          <Toaster
            position="bottom-right"
            richColors
            toastOptions={{
              className: "font-sans text-sm",
            }}
          />
        </ThemeProvider>
      </body>
    </html>
  );
}
