"use client";

import { useEffect } from "react";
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
    <div className="rounded-lg border border-red-500/40 bg-card p-8 max-w-xl mx-auto my-12 space-y-4">
      <h2 className="font-display text-lg font-semibold text-foreground">
        Unable to load monitoring view
      </h2>
      <p className="text-sm text-muted-foreground leading-relaxed">
        An unexpected error occurred while reading live monitoring data. Verify
        that your Supabase project is reachable and all migrations have been
        applied.
      </p>
      <div className="pt-2">
        <Button type="button" onClick={reset} size="sm">
          Try Again
        </Button>
      </div>
    </div>
  );
}
