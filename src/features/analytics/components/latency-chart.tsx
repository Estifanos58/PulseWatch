"use client";

import * as React from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatLatency, formatLocalTimestamp } from "@/lib/formatting";
import type { MonitorCheckRecord } from "@/types/database";

interface LatencyChartProps {
  checks: MonitorCheckRecord[];
  slowThresholdMs: number;
}

interface ChartPoint {
  id: string;
  ts: number;
  label: string;
  fullTime: string;
  latencyMs: number | null;
  outcome: string;
  httpStatus: number | null;
}

export function LatencyChart({ checks, slowThresholdMs }: LatencyChartProps) {
  const [hoveredRibbonPoint, setHoveredRibbonPoint] =
    React.useState<ChartPoint | null>(null);

  const data: ChartPoint[] = React.useMemo(() => {
    return [...checks]
      .sort((a, b) => Date.parse(a.completed_at) - Date.parse(b.completed_at))
      .map((c) => {
        const d = new Date(c.completed_at);
        return {
          id: c.id,
          ts: d.getTime(),
          label: d.toLocaleTimeString(undefined, {
            hour: "2-digit",
            minute: "2-digit",
          }),
          fullTime: formatLocalTimestamp(c.completed_at),
          latencyMs: c.response_time_ms,
          outcome: c.outcome,
          httpStatus: c.http_status,
        };
      });
  }, [checks]);

  const ribbonPoints = React.useMemo(() => data.slice(-48), [data]);

  if (data.length === 0) {
    return (
      <div className="flex h-64 items-center justify-center rounded-lg border border-dashed border-border bg-background/40 text-sm text-muted-foreground">
        No persisted check measurements in this timeframe yet.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="h-72 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={data}
            margin={{ top: 12, right: 12, left: 0, bottom: 0 }}
          >
            <defs>
              <linearGradient
                id="pulsewatchCyanStroke"
                x1="0"
                y1="0"
                x2="1"
                y2="0"
              >
                <stop offset="0%" stopColor="#38bdf8" />
                <stop offset="55%" stopColor="#06b6d4" />
                <stop offset="100%" stopColor="#22d3ee" />
              </linearGradient>
              <linearGradient
                id="pulsewatchLatencyFill"
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0%" stopColor="#38bdf8" stopOpacity={0.34} />
                <stop offset="55%" stopColor="#06b6d4" stopOpacity={0.1} />
                <stop offset="100%" stopColor="#06b6d4" stopOpacity={0.01} />
              </linearGradient>
              <filter
                id="pulsewatchTelemetryGlow"
                x="-10%"
                y="-20%"
                width="120%"
                height="150%"
              >
                <feGaussianBlur stdDeviation="3" result="coloredBlur" />
                <feMerge>
                  <feMergeNode in="coloredBlur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>
            <CartesianGrid
              strokeDasharray="3 5"
              stroke="var(--border)"
              vertical={false}
            />
            <XAxis
              dataKey="label"
              tick={{
                fontSize: 11,
                fill: "var(--muted-foreground)",
                fontFamily: "var(--font-mono)",
              }}
              tickLine={false}
              axisLine={{ stroke: "var(--border)" }}
              minTickGap={40}
            />
            <YAxis
              tick={{
                fontSize: 11,
                fill: "var(--muted-foreground)",
                fontFamily: "var(--font-mono)",
              }}
              tickLine={false}
              axisLine={false}
              width={56}
              tickFormatter={(v: number) => `${v}ms`}
            />
            <Tooltip
              cursor={{
                stroke: "#38bdf8",
                strokeWidth: 1,
                strokeDasharray: "3 3",
              }}
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const point = payload[0].payload as ChartPoint;
                const outcomeTextClass =
                  point.outcome === "success"
                    ? "text-emerald-600 dark:text-emerald-400"
                    : point.outcome === "slow"
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-rose-600 dark:text-rose-400";
                return (
                  <div className="rounded-lg border border-primary/35 bg-card/95 backdrop-blur-md px-3.5 py-2.5 text-xs shadow-xl">
                    <p className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      {point.fullTime}
                    </p>
                    <p className="mt-1 font-mono text-base font-semibold tabular-nums text-foreground">
                      {formatLatency(point.latencyMs)}
                    </p>
                    <p className="mt-1 flex items-center gap-1.5 text-[11px]">
                      <span className={`font-medium capitalize ${outcomeTextClass}`}>
                        {point.outcome}
                      </span>
                      {point.httpStatus ? (
                        <>
                          <span className="text-muted-foreground" aria-hidden="true">
                            ·
                          </span>
                          <span className="font-mono tabular-nums text-muted-foreground">
                            HTTP {point.httpStatus}
                          </span>
                        </>
                      ) : null}
                    </p>
                  </div>
                );
              }}
            />
            <ReferenceLine
              y={slowThresholdMs}
              stroke="#f59e0b"
              strokeDasharray="4 4"
              strokeOpacity={0.85}
              label={{
                value: `Slow threshold (${slowThresholdMs}ms)`,
                position: "insideTopRight",
                fill: "#f59e0b",
                fontSize: 11,
                fontFamily: "var(--font-mono)",
              }}
            />
            <Area
              type="monotone"
              dataKey="latencyMs"
              stroke="url(#pulsewatchCyanStroke)"
              strokeWidth={2.25}
              filter="url(#pulsewatchTelemetryGlow)"
              fillOpacity={1}
              fill="url(#pulsewatchLatencyFill)"
              connectNulls={false}
              isAnimationActive={false}
              activeDot={{
                r: 4.5,
                fill: "#38bdf8",
                stroke: "var(--background)",
                strokeWidth: 2,
              }}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>

      {/* Real Persisted Check-Outcome Telemetry Ribbon */}
      <div className="border-t border-border pt-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground">
            Recent persisted check outcomes (latest {ribbonPoints.length})
          </span>
          <span className="font-mono tabular-nums text-muted-foreground min-h-[1rem]">
            {hoveredRibbonPoint ? (
              <span className="text-foreground">
                {hoveredRibbonPoint.fullTime} ·{" "}
                <span className="capitalize">{hoveredRibbonPoint.outcome}</span>{" "}
                · {formatLatency(hoveredRibbonPoint.latencyMs)}
                {hoveredRibbonPoint.httpStatus
                  ? ` · HTTP ${hoveredRibbonPoint.httpStatus}`
                  : ""}
              </span>
            ) : (
              "Hover any segment for exact check telemetry"
            )}
          </span>
        </div>

        <div
          className="flex items-end gap-1 h-7"
          onMouseLeave={() => setHoveredRibbonPoint(null)}
          role="list"
          aria-label="Recent check outcomes timeline"
        >
          {ribbonPoints.map((pt) => {
            const barClass =
              pt.outcome === "success"
                ? "bg-emerald-500/80 hover:bg-emerald-400"
                : pt.outcome === "slow"
                  ? "bg-amber-500/85 hover:bg-amber-400"
                  : "bg-rose-500/85 hover:bg-rose-400";
            return (
              <button
                key={pt.id}
                type="button"
                role="listitem"
                onMouseEnter={() => setHoveredRibbonPoint(pt)}
                onFocus={() => setHoveredRibbonPoint(pt)}
                aria-label={`${pt.fullTime}: ${pt.outcome}, ${formatLatency(pt.latencyMs)}`}
                className={`flex-1 min-w-[4px] h-full rounded-[2px] transition-transform duration-150 hover:scale-y-110 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary cursor-pointer ${barClass}`}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
