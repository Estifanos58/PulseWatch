import {
  CheckCircle2,
  Clock,
  Loader2,
  MinusCircle,
  XCircle,
} from "lucide-react";
import type {
  DeploymentEnvironment,
  DeploymentProvider,
  DeploymentStatus,
} from "@/lib/constants/monitoring";
import { cn } from "@/lib/utils";

const STATUS_META: Record<
  DeploymentStatus,
  { label: string; text: string; icon: typeof CheckCircle2; spin?: boolean }
> = {
  ready: {
    label: "Succeeded",
    text: "text-emerald-600 dark:text-emerald-400",
    icon: CheckCircle2,
  },
  building: {
    label: "Running",
    text: "text-accent",
    icon: Loader2,
    spin: true,
  },
  queued: {
    label: "Queued",
    text: "text-amber-600 dark:text-amber-400",
    icon: Clock,
  },
  error: {
    label: "Failed",
    text: "text-rose-600 dark:text-rose-400",
    icon: XCircle,
  },
  canceled: {
    label: "Canceled",
    text: "text-muted-foreground",
    icon: MinusCircle,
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
  const Icon = meta.icon;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap",
        meta.text,
        className
      )}
    >
      <Icon
        className={cn("h-3.5 w-3.5 shrink-0", meta.spin && "animate-spin")}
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
