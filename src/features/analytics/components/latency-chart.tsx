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
  ts: number;
  label: string;
  fullTime: string;
  latencyMs: number | null;
  outcome: string;
  httpStatus: number | null;
}

export function LatencyChart({ checks, slowThresholdMs }: LatencyChartProps) {
  const data: ChartPoint[] = React.useMemo(() => {
    return [...checks]
      .sort((a, b) => Date.parse(a.completed_at) - Date.parse(b.completed_at))
      .map((c) => {
        const d = new Date(c.completed_at);
        return {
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

  if (data.length === 0) {
    return (
      <div className="flex h-60 items-center justify-center rounded-md border border-dashed border-border text-sm text-muted-foreground">
        No persisted check measurements in this timeframe yet.
      </div>
    );
  }

  return (
    <div className="h-64 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart
          data={data}
          margin={{ top: 10, right: 12, left: 0, bottom: 0 }}
        >
          <defs>
            <linearGradient id="pulsewatchLatency" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.28} />
              <stop offset="95%" stopColor="#3b82f6" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid
            strokeDasharray="3 3"
            stroke="var(--border)"
            vertical={false}
          />
          <XAxis
            dataKey="label"
            tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
            tickLine={false}
            axisLine={{ stroke: "var(--border)" }}
            minTickGap={36}
          />
          <YAxis
            tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
            tickLine={false}
            axisLine={false}
            width={52}
            tickFormatter={(v: number) => `${v}ms`}
          />
          <Tooltip
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const point = payload[0].payload as ChartPoint;
              return (
                <div className="rounded-md border border-border bg-background px-3 py-2 text-xs shadow-md">
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {point.fullTime}
                  </p>
                  <p className="mt-1 font-mono font-semibold tabular-nums text-foreground">
                    {formatLatency(point.latencyMs)}
                  </p>
                  <p className="mt-0.5 text-muted-foreground capitalize">
                    Outcome: {point.outcome}
                    {point.httpStatus ? ` · HTTP ${point.httpStatus}` : ""}
                  </p>
                </div>
              );
            }}
          />
          <ReferenceLine
            y={slowThresholdMs}
            stroke="#d97706"
            strokeDasharray="4 4"
            label={{
              value: `Slow (${slowThresholdMs}ms)`,
              position: "insideTopRight",
              fill: "#d97706",
              fontSize: 11,
            }}
          />
          <Area
            type="monotone"
            dataKey="latencyMs"
            stroke="#3b82f6"
            strokeWidth={2}
            fillOpacity={1}
            fill="url(#pulsewatchLatency)"
            connectNulls={false}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
