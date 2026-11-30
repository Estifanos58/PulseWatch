"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Dashboard render error:", error.message);
  }, [error]);

  return (
    <div className="console-panel rounded-xl border-rose-500/35 p-8 max-w-xl mx-auto my-12 space-y-4">
      <div className="flex items-center gap-2.5 text-rose-600 dark:text-rose-400">
        <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden="true" />
        <h2 className="font-display text-lg font-semibold text-foreground">
          Unable to load monitoring view
        </h2>
      </div>
      <p className="text-sm text-muted-foreground leading-relaxed">
        An unexpected error occurred while reading live monitoring data. Verify
        that your Supabase project is reachable and all migrations have been
        applied.
      </p>
      <div className="pt-2 flex flex-wrap items-center gap-3">
        <Button type="button" onClick={reset} size="sm">
          Try Again
        </Button>
        <Link
          href="/setup"
          className="inline-flex items-center justify-center rounded-lg border border-border bg-card px-3.5 py-2 text-xs font-medium text-foreground hover:bg-muted transition-colors"
        >
          Open Setup &amp; Diagnostics
        </Link>
      </div>
    </div>
  );
}
