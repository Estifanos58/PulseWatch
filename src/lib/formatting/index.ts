import type { MonitorStatus, MonitorType } from "@/lib/constants/monitoring";

export function formatLatency(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  if (value === 100) return "100.00%";
  return `${value.toFixed(2)}%`;
}

export function formatDurationMs(durationMs: number): string {
  if (durationMs < 0) return "0s";
  const totalSeconds = Math.floor(durationMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

export function formatIncidentDuration(
  startedAt: string,
  resolvedAt: string | null,
  nowMs: number = Date.now()
): string {
  const start = Date.parse(startedAt);
  const end = resolvedAt ? Date.parse(resolvedAt) : nowMs;
  if (Number.isNaN(start) || Number.isNaN(end)) return "—";
  return formatDurationMs(Math.max(0, end - start));
}

export function formatRelativeTime(
  isoString: string | null | undefined,
  nowMs: number = Date.now()
): string {
  if (!isoString) return "Never";
  const ts = Date.parse(isoString);
  if (Number.isNaN(ts)) return "Unknown";
  const diffSec = Math.round((nowMs - ts) / 1000);

  if (diffSec < 0) return "Just now";
  if (diffSec < 10) return "Just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

export function formatUtcTimestamp(isoString: string | null | undefined): string {
  if (!isoString) return "—";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC");
}

export function formatLocalTimestamp(isoString: string | null | undefined): string {
  if (!isoString) return "—";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  }).format(date);
}

export function formatStatusLabel(status: MonitorStatus): string {
  switch (status) {
    case "operational":
      return "Operational";
    case "degraded":
      return "Degraded";
    case "down":
      return "Down";
    case "unknown":
      return "Unknown";
  }
}

export function formatMonitorType(type: MonitorType): string {
  switch (type) {
    case "frontend":
      return "Frontend";
    case "backend":
      return "Backend API";
    case "health":
      return "Health Check";
    case "custom":
      return "Custom Endpoint";
  }
}

/**
 * Produces a safe display target without query strings, credentials, or hash fragments.
 */
export function formatSafeDisplayTarget(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const pathname = parsed.pathname === "/" ? "" : parsed.pathname;
    const suffix = parsed.search ? " [query redacted]" : "";
    return `${parsed.protocol}//${parsed.host}${pathname}${suffix}`;
  } catch {
    return "Invalid URL";
  }
}
