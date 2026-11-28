import {
  AlertTriangle,
  CheckCircle2,
  HelpCircle,
  XCircle,
} from "lucide-react";
import type { MonitorStatus } from "@/lib/constants/monitoring";
import { formatStatusLabel } from "@/lib/formatting";
import { cn } from "@/lib/utils";

interface StatusIndicatorProps {
  status: MonitorStatus;
  stale?: boolean;
  size?: "sm" | "md" | "lg";
  className?: string;
}

const STATUS_STYLES: Record<
  MonitorStatus,
  {
    text: string;
    icon: typeof CheckCircle2;
  }
> = {
  operational: {
    text: "text-emerald-600 dark:text-emerald-400",
    icon: CheckCircle2,
  },
  degraded: {
    text: "text-amber-600 dark:text-amber-400",
    icon: AlertTriangle,
  },
  down: {
    text: "text-rose-600 dark:text-rose-400",
    icon: XCircle,
  },
  unknown: {
    text: "text-slate-500 dark:text-slate-400",
    icon: HelpCircle,
  },
};

/**
 * Accessible status indicator that ALWAYS pairs semantic color with an icon and explicit text label.
 */
export function StatusIndicator({
  status,
  stale = false,
  size = "sm",
  className,
}: StatusIndicatorProps) {
  const { text, icon: Icon } = STATUS_STYLES[status];
  const label = stale ? "Stale (Unknown)" : formatStatusLabel(status);

  const iconSize =
    size === "lg" ? "h-5 w-5" : size === "md" ? "h-4 w-4" : "h-3.5 w-3.5";
  const textSize =
    size === "lg"
      ? "text-base font-semibold"
      : size === "md"
        ? "text-sm font-medium"
        : "text-xs font-medium";

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap shrink-0",
        text,
        textSize,
        className
      )}
    >
      <Icon className={iconSize} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
