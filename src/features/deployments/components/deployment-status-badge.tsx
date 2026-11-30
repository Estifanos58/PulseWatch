import type {
  DeploymentEnvironment,
  DeploymentProvider,
  DeploymentStatus,
} from "@/lib/constants/monitoring";
import { cn } from "@/lib/utils";

const STATUS_META: Record<
  DeploymentStatus,
  { label: string; dot: string; text: string }
> = {
  ready: {
    label: "Succeeded",
    dot: "bg-emerald-500",
    text: "text-emerald-600 dark:text-emerald-400",
  },
  building: {
    label: "Running",
    dot: "bg-sky-500 animate-pulse",
    text: "text-sky-600 dark:text-sky-400",
  },
  queued: {
    label: "Queued",
    dot: "bg-amber-500",
    text: "text-amber-600 dark:text-amber-400",
  },
  error: {
    label: "Failed",
    dot: "bg-rose-500",
    text: "text-rose-600 dark:text-rose-400",
  },
  canceled: {
    label: "Canceled",
    dot: "bg-slate-400",
    text: "text-muted-foreground",
  },
};

export function DeploymentStatusIndicator({
  status,
  className,
}: {
  status: DeploymentStatus;
  className?: string;
}) {
  const meta = STATUS_META[status];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap",
        meta.text,
        className
      )}
    >
      <span
        className={cn("h-2 w-2 rounded-full shrink-0", meta.dot)}
        aria-hidden="true"
      />
      <span>{meta.label}</span>
    </span>
  );
}

export function formatDeploymentProvider(provider: DeploymentProvider): string {
  return provider === "vercel" ? "Vercel" : "Render";
}

export function formatDeploymentEnvironment(
  env: DeploymentEnvironment
): string {
  switch (env) {
    case "production":
      return "Production";
    case "staging":
      return "Staging";
    case "preview":
      return "Preview";
  }
}
