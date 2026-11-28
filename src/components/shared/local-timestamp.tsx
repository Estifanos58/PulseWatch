"use client";

import * as React from "react";
import {
  formatLocalTimestamp,
  formatRelativeTime,
  formatUtcTimestamp,
} from "@/lib/formatting";

interface LocalTimestampProps {
  iso: string | null | undefined;
  mode?: "relative" | "full" | "both";
  className?: string;
}

/**
 * Renders persisted UTC timestamps converted to the user's local timezone on the client
 * while exposing exact UTC in the title tooltip (MASTER_PLAN §10.3).
 */
const emptySubscribe = () => () => {};

export function LocalTimestamp({
  iso,
  mode = "relative",
  className,
}: LocalTimestampProps) {
  const mounted = React.useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );

  if (!iso) {
    return <span className={className}>Never</span>;
  }

  const utcLabel = formatUtcTimestamp(iso);

  if (!mounted) {
    return (
      <time dateTime={iso} title={utcLabel} className={className}>
        {utcLabel}
      </time>
    );
  }

  const relative = formatRelativeTime(iso);
  const local = formatLocalTimestamp(iso);

  const text =
    mode === "full"
      ? local
      : mode === "both"
        ? `${relative} (${local})`
        : relative;

  return (
    <time dateTime={iso} title={`${local} · ${utcLabel}`} className={className}>
      {text}
    </time>
  );
}
