"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  CalendarClock,
  Clock,
  Info,
  Moon,
  Pause,
  Pencil,
  Play,
  Plus,
  SkipForward,
  SlidersHorizontal,
  Sunrise,
  Trash2,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  AnimatedNumber,
  CONSOLE_EASE,
} from "@/components/shared/console-motion";
import { LocalTimestamp } from "@/components/shared/local-timestamp";
import {
  deleteSleepScheduleAction,
  emergencyResumeSleepScheduleAction,
  skipNextSleepOccurrenceAction,
  toggleSleepScheduleEnabledAction,
  toggleSleepSchedulePausedAction,
} from "@/features/scheduling/actions";
import { CoordinatorSettingsDialog } from "@/features/scheduling/components/coordinator-settings-dialog";
import { ScheduleFormDialog } from "@/features/scheduling/components/schedule-form-dialog";
import { formatMonitorType } from "@/lib/formatting";
import type {
  SchedulingOverviewData,
  SleepScheduleWithContext,
} from "@/types/domain";

const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function formatMinuteLabel(minute: number | null): string {
  if (minute === null || minute === undefined) return "Pending slot";
  const m = ((Math.round(minute) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(m / 60)).padStart(2, "0");
  const mm = String(m % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

function formatDurationLabel(minutes: number): string {
  const hours = minutes / 60;
  return Number.isInteger(hours)
    ? `${hours}h`
    : `${Number(hours.toFixed(1))}h`;
}

function formatRecurrenceSummary(s: SleepScheduleWithContext): string {
  const dur = formatDurationLabel(s.duration_minutes);
  if (s.recurrence === "one_time") {
    return `One-time · ${dur}`;
  }
  const slotTime =
    s.mode === "automatic"
      ? `Auto ${formatMinuteLabel(s.assigned_start_minute)}`
      : formatMinuteLabel(s.preferred_start_minute);
  if (s.recurrence === "daily") {
    return `Daily at ${slotTime} · ${dur}`;
  }
  if (s.recurrence === "weekly") {
    const days = (s.days_of_week ?? [])
      .map((d) => WEEKDAY_NAMES[d] ?? String(d))
      .join(", ");
    return `Weekly (${days || "—"}) at ${slotTime} · ${dur}`;
  }
  return `Monthly (Day ${s.day_of_month ?? 1}) at ${slotTime} · ${dur}`;
}

function ScheduleLifecycleBadge({
  schedule,
}: {
  schedule: SleepScheduleWithContext;
}) {
  if (!schedule.is_enabled) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground whitespace-nowrap">
        <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/50" />
        <span>Disabled</span>
      </span>
    );
  }
  if (schedule.is_paused) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-600 dark:text-amber-400 whitespace-nowrap">
        <Pause className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Paused</span>
      </span>
    );
  }
  if (schedule.lifecycle_state === "sleeping") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 dark:text-indigo-400 whitespace-nowrap">
        <Moon className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Scheduled Sleep</span>
      </span>
    );
  }
  if (schedule.lifecycle_state === "warming_up") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-600 dark:text-sky-400 whitespace-nowrap">
        <Sunrise className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Warming Up</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
      <span>Monitoring Active</span>
    </span>
  );
}

interface SchedulingWorkspaceProps {
  data: SchedulingOverviewData;
}

export function SchedulingWorkspace({ data }: SchedulingWorkspaceProps) {
  const router = useRouter();
  const [busyScheduleId, setBusyScheduleId] = React.useState<string | null>(
    null
  );
  const [referenceNowMs] = React.useState<number>(() => Date.now());

  const {
    coordinatorSettings,
    schedules,
    previewOccurrences,
    conflictWarnings,
    recentOccurrences,
    lifecycleEvents,
    monitorsByProject,
    stats,
    migrationRequired,
  } = data;

  const schedulableProjectsCount = monitorsByProject.filter(
    (p) => p.monitors.length > 0
  ).length;
  const totalMonitorsCount = monitorsByProject.reduce(
    (sum, p) => sum + p.monitors.length,
    0
  );

  const scheduleConflictWarnings = schedules.filter((s) =>
    Boolean(s.conflict_warning)
  );

  // Build 7-day UTC/local day buckets for compact timeline visualization
  const timelineDays = React.useMemo(() => {
    const startMs = referenceNowMs;
    const dayMs = 24 * 60 * 60 * 1000;
    return Array.from({ length: 7 }, (_, idx) => {
      const bucketStartMs = startMs + idx * dayMs;
      const bucketEndMs = bucketStartMs + dayMs;
      const dateObj = new Date(bucketStartMs);
      const label = dateObj.toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
      });

      const segments = previewOccurrences
        .map((occ) => {
          const s = Date.parse(occ.starts_at);
          const e = Date.parse(occ.ends_at);
          const cs = Math.max(bucketStartMs, s);
          const ce = Math.min(bucketEndMs, e);
          if (ce <= cs) return null;
          const leftPct = ((cs - bucketStartMs) / dayMs) * 100;
          const widthPct = Math.max(2, ((ce - cs) / dayMs) * 100);
          return {
            ...occ,
            leftPct,
            widthPct,
          };
        })
        .filter((seg): seg is NonNullable<typeof seg> => seg !== null);

      return {
        idx,
        label,
        segments,
      };
    });
  }, [previewOccurrences, referenceNowMs]);

  const runScheduleAction = async (
    scheduleId: string,
    fn: () => Promise<{ ok: boolean; error?: string }>,
    successMsg: string
  ) => {
    setBusyScheduleId(scheduleId);
    const res = await fn();
    setBusyScheduleId(null);
    if (!res.ok) {
      toast.error(res.error ?? "Scheduling operation failed.");
      return;
    }
    toast.success(successMsg);
    router.refresh();
  };

  return (
    <div className="space-y-8">
      {/* Unboxed Architectural Header */}
      <header className="border-b border-border pb-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground text-balance">
              Scheduled Service Sleep
            </h1>
            <p className="mt-2 text-xs text-muted-foreground leading-relaxed max-w-2xl">
              Pause health checks for idle frontend, backend, and health-check
              services during quiet hours so auto-sleeping platforms can enter
              standby naturally without triggering false outage incidents.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <CoordinatorSettingsDialog
              settings={coordinatorSettings}
              trigger={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={migrationRequired}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Coordinator Settings</span>
                </Button>
              }
            />
            <ScheduleFormDialog
              mode="create"
              monitorsByProject={monitorsByProject}
              coordinatorSettings={coordinatorSettings}
              trigger={
                <Button type="button" size="sm" disabled={migrationRequired}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Add Sleep Schedule</span>
                </Button>
              }
            />
          </div>
        </div>
      </header>

      {/* Pending Migration Alert */}
      {migrationRequired ? (
        <div
          role="alert"
          className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-5 flex items-start gap-3 text-xs text-amber-800 dark:text-amber-300"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-semibold">
              Database sleep scheduling migrations are pending
            </p>
            <p className="leading-relaxed">
              Apply{" "}
              <code className="font-mono text-foreground">
                supabase/migrations/202612060005_service_sleep_management.sql
              </code>{" "}
              and{" "}
              <code className="font-mono text-foreground">
                supabase/migrations/202612060006_generalize_sleep_scheduling.sql
              </code>{" "}
              in your Supabase SQL Editor, then refresh this page to enable
              durable service sleep scheduling. Check{" "}
              <Link href="/setup" className="underline font-medium">
                /setup
              </Link>{" "}
              for the full migration list.
            </p>
          </div>
        </div>
      ) : null}

      {/* Important Operational & Provider Caveat */}
      <div className="rounded-xl border border-border bg-card px-5 py-4 flex items-start gap-3 text-xs text-muted-foreground">
        <Info className="h-4 w-4 shrink-0 mt-0.5 text-accent" aria-hidden="true" />
        <div className="space-y-1 leading-relaxed">
          <p className="font-medium text-foreground">
            Passive Health-Check Pause Only (Provider-Independent)
          </p>
          <p>
            PulseWatch never calls hosting-provider suspend or resume APIs and
            never requires provider OAuth tokens or API keys. Works across any
            hosting platform (Render, Fly.io, Railway, Cloud Run, Vercel, or
            custom servers): during a sleep window, PulseWatch stops sending
            health checks so native idle-sleep can operate naturally;{" "}
            <strong className="font-medium text-foreground">
              actual host suspension is not guaranteed if external application
              traffic continues.
            </strong>{" "}
            Unlike{" "}
            <Link href="/projects" className="text-accent hover:underline">
              Maintenance Windows
            </Link>{" "}
            (which keep checks running and suppress emails), sleep windows stop
            monitoring traffic altogether and are excluded from coverage
            denominators.
          </p>
        </div>
      </div>

      {/* Unified 4-Column Hairline-Divided Coordinator KPI Band */}
      <section
        aria-label="Service sleep summary"
        className="rounded-xl border border-border bg-card grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-border overflow-hidden"
      >
        <div className="p-5 border-r lg:border-r-0 border-border">
          <p className="text-xs font-medium text-muted-foreground">
            Active Schedules
          </p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-foreground">
            <AnimatedNumber value={stats.enabledSchedules} />
            <span className="text-sm font-normal text-muted-foreground ml-1">
              /{stats.totalSchedules}
            </span>
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {schedulableProjectsCount} project(s) · {totalMonitorsCount} monitor(s) available
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-muted-foreground">
            Sleeping / Warming Now
          </p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-indigo-600 dark:text-indigo-400">
            <AnimatedNumber value={stats.sleepingNow} />
            <span className="text-sm font-normal text-sky-600 dark:text-sky-400 ml-2">
              +{stats.warmingUpNow} warm-up
            </span>
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground">
            Driven durably by 1-minute pg_cron
          </p>
        </div>

        <div className="p-5 border-r lg:border-r-0 border-border">
          <p className="text-xs font-medium text-muted-foreground">
            Global Coordinator Cap
          </p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-foreground">
            <AnimatedNumber value={coordinatorSettings.max_concurrent_sleeping} />
            <span className="text-sm font-normal text-muted-foreground ml-1.5">
              max concurrent
            </span>
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground font-mono tabular-nums">
            Quiet {formatMinuteLabel(coordinatorSettings.quiet_hours_start_minute)}–
            {formatMinuteLabel(coordinatorSettings.quiet_hours_end_minute)} (
            {coordinatorSettings.default_timezone})
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-muted-foreground">
            Checks Suppressed (7d)
          </p>
          <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
            <AnimatedNumber value={stats.suppressedChecks7d} />
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {stats.conflictsCount > 0
              ? `${stats.conflictsCount} overlap conflict(s) detected`
              : "No concurrency overlaps in next 7 days"}
          </p>
        </div>
      </section>

      {/* Scheduling Conflict Warnings */}
      {conflictWarnings.length > 0 || scheduleConflictWarnings.length > 0 ? (
        <section
          role="alert"
          aria-labelledby="conflicts-heading"
          className="console-panel rounded-xl border-amber-500/40 overflow-hidden"
        >
          <div className="border-b border-border bg-card-elevated/60 px-5 py-3.5 flex items-center justify-between gap-2">
            <h2
              id="conflicts-heading"
              className="font-display text-xs font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-400 flex items-center gap-2"
            >
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                Scheduling Conflict Warnings (
                {conflictWarnings.length + scheduleConflictWarnings.length})
              </span>
            </h2>
            <span className="text-[11px] text-muted-foreground">
              Concurrency ceiling: {coordinatorSettings.max_concurrent_sleeping}{" "}
              service(s)
            </span>
          </div>
          <div className="divide-y divide-border px-5">
            {scheduleConflictWarnings.map((s) => (
              <div key={`slot-${s.id}`} className="py-3 text-xs">
                <span className="font-semibold text-foreground">{s.name}:</span>{" "}
                <span className="text-amber-700 dark:text-amber-300">
                  {s.conflict_warning}
                </span>
              </div>
            ))}
            {conflictWarnings.slice(0, 8).map((warn, idx) => (
              <div
                key={`${warn.overlap_start}-${idx}`}
                className="py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs"
              >
                <span className="text-amber-700 dark:text-amber-300">
                  {warn.message}
                </span>
                <span className="font-mono text-[11px] text-muted-foreground shrink-0">
                  <LocalTimestamp iso={warn.overlap_start} mode="full" /> –{" "}
                  <LocalTimestamp iso={warn.overlap_end} />
                </span>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* Configured Sleep Schedules */}
      <section aria-labelledby="schedules-heading" className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2
              id="schedules-heading"
              className="font-display text-lg font-semibold tracking-tight text-foreground"
            >
              Service Sleep Schedules
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Select any PulseWatch project and specific frontend, backend, or
              health monitors to pause during quiet hours
            </p>
          </div>
        </div>

        {schedules.length === 0 ? (
          <div className="console-panel rounded-xl border-dashed p-12 text-center space-y-3">
            <Moon
              className="h-7 w-7 mx-auto text-muted-foreground/70"
              aria-hidden="true"
            />
            <h3 className="font-display text-base font-semibold text-foreground">
              No service sleep schedules configured
            </h3>
            <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
              {totalMonitorsCount === 0
                ? "Create a PulseWatch project and add monitors first, then assign quiet-hour sleep windows here."
                : "Create your first sleep schedule to automatically pause checks on idle services across any hosting provider without false outage alerts."}
            </p>
            <div className="pt-2">
              {totalMonitorsCount === 0 ? (
                <Button asChild size="sm" variant="outline">
                  <Link href="/projects">Go to Projects</Link>
                </Button>
              ) : (
                <ScheduleFormDialog
                  mode="create"
                  monitorsByProject={monitorsByProject}
                  coordinatorSettings={coordinatorSettings}
                />
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <AnimatePresence initial={false}>
              {schedules.map((schedule) => {
                const isBusy = busyScheduleId === schedule.id;
                return (
                  <motion.div
                    key={schedule.id}
                    initial={false}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.16, ease: CONSOLE_EASE }}
                    className="console-panel rounded-xl overflow-hidden"
                  >
                    <div className="px-5 py-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 border-b border-border bg-card-elevated/60">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-3">
                          <h3 className="font-display text-base font-semibold text-foreground">
                            {schedule.name}
                          </h3>
                          <ScheduleLifecycleBadge schedule={schedule} />
                          <span className="text-[11px] font-mono text-muted-foreground uppercase">
                            {schedule.mode}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <Link
                            href={`/projects/${schedule.project_id}`}
                            className="font-medium text-foreground hover:text-accent transition-colors"
                          >
                            {schedule.project_name}
                          </Link>
                          <span className="font-mono text-[11px] uppercase">
                            ({schedule.project_environment})
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-foreground/90">
                            {formatRecurrenceSummary(schedule)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{schedule.timezone}</span>
                        </div>
                      </div>

                      {/* Schedule Action Controls */}
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {schedule.lifecycle_state === "sleeping" ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={isBusy}
                            onClick={() =>
                              runScheduleAction(
                                schedule.id,
                                () =>
                                  emergencyResumeSleepScheduleAction(
                                    schedule.id
                                  ),
                                `Emergency Resume triggered for "${schedule.name}".`
                              )
                            }
                          >
                            <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Emergency Resume</span>
                          </Button>
                        ) : null}

                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isBusy || !schedule.is_enabled}
                          onClick={() =>
                            runScheduleAction(
                              schedule.id,
                              () =>
                                toggleSleepSchedulePausedAction(
                                  schedule.id,
                                  !schedule.is_paused
                                ),
                              schedule.is_paused
                                ? `Resumed "${schedule.name}".`
                                : `Paused "${schedule.name}".`
                            )
                          }
                        >
                          {schedule.is_paused ? (
                            <>
                              <Play className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Resume Schedule</span>
                            </>
                          ) : (
                            <>
                              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Pause</span>
                            </>
                          )}
                        </Button>

                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={
                            isBusy ||
                            !schedule.is_enabled ||
                            schedule.is_paused ||
                            !schedule.next_sleep_at
                          }
                          onClick={() =>
                            runScheduleAction(
                              schedule.id,
                              () => skipNextSleepOccurrenceAction(schedule.id),
                              `Skipped next sleep window for "${schedule.name}".`
                            )
                          }
                        >
                          <SkipForward
                            className="h-3.5 w-3.5"
                            aria-hidden="true"
                          />
                          <span>Skip Next</span>
                        </Button>

                        <ScheduleFormDialog
                          mode="edit"
                          existing={schedule}
                          monitorsByProject={monitorsByProject}
                          coordinatorSettings={coordinatorSettings}
                          trigger={
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isBusy}
                            >
                              <Pencil
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              <span>Edit</span>
                            </Button>
                          }
                        />

                        <div className="flex items-center gap-1.5 pl-1">
                          <Switch
                            checked={schedule.is_enabled}
                            disabled={isBusy}
                            onCheckedChange={(checked) =>
                              runScheduleAction(
                                schedule.id,
                                () =>
                                  toggleSleepScheduleEnabledAction(
                                    schedule.id,
                                    checked
                                  ),
                                checked
                                  ? `Enabled "${schedule.name}".`
                                  : `Disabled "${schedule.name}".`
                              )
                            }
                            aria-label={`Toggle ${schedule.name} active`}
                          />
                        </div>

                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isBusy}
                              aria-label={`Delete ${schedule.name}`}
                            >
                              <Trash2
                                className="h-3.5 w-3.5 text-rose-500"
                                aria-hidden="true"
                              />
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>
                                Delete Sleep Schedule?
                              </AlertDialogTitle>
                              <AlertDialogDescription>
                                Deleting &ldquo;{schedule.name}&rdquo; stops
                                scheduled sleep windows for its monitors. If
                                currently sleeping, monitoring checks will
                                resume immediately.
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Cancel</AlertDialogCancel>
                              <AlertDialogAction
                                onClick={() =>
                                  runScheduleAction(
                                    schedule.id,
                                    () => deleteSleepScheduleAction(schedule.id),
                                    `Deleted schedule "${schedule.name}".`
                                  )
                                }
                              >
                                Delete Schedule
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      </div>
                    </div>

                    {/* Schedule Telemetry & Associated Monitors Strip */}
                    <div className="px-5 py-3.5 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                      <div>
                        <p className="text-[11px] text-muted-foreground">
                          Target Monitors ({schedule.monitors.length})
                        </p>
                        <div className="mt-1.5 space-y-1">
                          {schedule.monitors.map((m) => (
                            <div
                              key={m.id}
                              className="flex flex-wrap items-center gap-1.5 text-xs"
                            >
                              <Link
                                href={`/projects/${schedule.project_id}/monitors/${m.id}`}
                                className="font-medium text-foreground hover:text-accent transition-colors"
                              >
                                {m.name}
                              </Link>
                              <span className="text-[11px] font-mono text-muted-foreground">
                                [{formatMonitorType(m.type)}]
                              </span>
                              <span className="text-[11px] font-mono text-muted-foreground truncate max-w-[220px]">
                                {m.display_target}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div>
                        <p className="text-[11px] text-muted-foreground">
                          {schedule.lifecycle_state === "sleeping"
                            ? "Resumes Monitoring At"
                            : schedule.lifecycle_state === "warming_up"
                              ? "Warm-up Grace Ends At"
                              : "Next Scheduled Sleep"}
                        </p>
                        <p className="mt-1 font-mono tabular-nums text-foreground">
                          {schedule.lifecycle_state === "sleeping" ? (
                            <LocalTimestamp
                              iso={schedule.next_resume_at}
                              mode="full"
                            />
                          ) : schedule.lifecycle_state === "warming_up" ? (
                            <LocalTimestamp
                              iso={schedule.warmup_until}
                              mode="full"
                            />
                          ) : schedule.next_sleep_at ? (
                            <LocalTimestamp
                              iso={schedule.next_sleep_at}
                              mode="full"
                            />
                          ) : (
                            "—"
                          )}
                        </p>
                      </div>

                      <div>
                        <p className="text-[11px] text-muted-foreground">
                          Warm-up Grace · Next Sleep After Resume
                        </p>
                        <p className="mt-1 font-mono tabular-nums text-foreground">
                          {schedule.warmup_grace_seconds}s grace
                          {schedule.next_sleep_at &&
                          schedule.lifecycle_state !== "active" ? (
                            <>
                              {" · "}
                              <LocalTimestamp iso={schedule.next_sleep_at} />
                            </>
                          ) : null}
                        </p>
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        )}
      </section>

      {/* 7-Day Visual Preview & Chronological Upcoming Occurrences */}
      <section className="console-panel rounded-xl overflow-hidden">
        <div className="border-b border-border bg-card-elevated/60 px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-semibold text-foreground flex items-center gap-2">
              <CalendarClock
                className="h-4 w-4 text-muted-foreground"
                aria-hidden="true"
              />
              <span>Upcoming 7-Day Schedule Preview</span>
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Projected non-canceled windows coordinated across your scheduled
              services
            </p>
          </div>
          <span className="font-mono text-xs text-muted-foreground tabular-nums">
            {previewOccurrences.length} window(s) next 7d
          </span>
        </div>

        {/* 7-Day Strip Timeline */}
        <div className="px-5 py-4 border-b border-border space-y-2.5">
          {timelineDays.map((day) => (
            <div
              key={day.idx}
              className="grid grid-cols-12 items-center gap-3 text-xs"
            >
              <span className="col-span-4 sm:col-span-2 font-mono text-[11px] text-muted-foreground whitespace-nowrap">
                {day.label}
              </span>
              <div className="col-span-8 sm:col-span-10 relative h-5 rounded bg-muted/60 overflow-hidden">
                {day.segments.map((seg) => (
                  <div
                    key={`${seg.schedule_id}-${seg.starts_at}-${day.idx}`}
                    title={`${seg.schedule_name} (${formatDurationLabel(seg.duration_minutes)})`}
                    style={{
                      left: `${seg.leftPct}%`,
                      width: `${seg.widthPct}%`,
                    }}
                    className={`absolute top-0.5 bottom-0.5 rounded-sm ${
                      seg.has_conflict
                        ? "bg-amber-500/80"
                        : seg.mode === "automatic"
                          ? "bg-indigo-500/80"
                          : "bg-sky-500/80"
                    }`}
                  />
                ))}
              </div>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-4 pt-1 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-indigo-500/80" />
              Automatic quiet slot
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-sky-500/80" />
              Custom schedule
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-amber-500/80" />
              Concurrency overlap warning
            </span>
          </div>
        </div>

        {previewOccurrences.length === 0 ? (
          <div className="p-6 text-xs text-muted-foreground">
            No upcoming sleep windows in the next 7 days.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-80 overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="px-5 py-2.5 font-medium">Service Schedule</th>
                  <th className="px-4 py-2.5 font-medium">Mode</th>
                  <th className="px-4 py-2.5 font-medium">Starts</th>
                  <th className="px-4 py-2.5 font-medium">Resumes</th>
                  <th className="px-4 py-2.5 font-medium text-right">
                    Duration
                  </th>
                  <th className="px-5 py-2.5 font-medium text-right">
                    Coordinator
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {previewOccurrences.slice(0, 35).map((occ) => (
                  <tr
                    key={`${occ.schedule_id}-${occ.starts_at}`}
                    className="hover:bg-muted/45 transition-colors"
                  >
                    <td className="px-5 py-2.5 font-medium text-foreground">
                      <span>{occ.schedule_name}</span>
                      <span className="block text-[11px] text-muted-foreground font-normal">
                        {occ.project_name} · {occ.monitor_count} monitor
                        {occ.monitor_count === 1 ? "" : "s"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono uppercase text-[11px] text-muted-foreground">
                      {occ.mode}
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap">
                      <LocalTimestamp iso={occ.starts_at} mode="full" />
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap">
                      <LocalTimestamp iso={occ.ends_at} mode="full" />
                    </td>
                    <td className="px-4 py-2.5 font-mono tabular-nums text-right">
                      {formatDurationLabel(occ.duration_minutes)}
                    </td>
                    <td className="px-5 py-2.5 text-right whitespace-nowrap">
                      {occ.has_conflict ? (
                        <span className="text-amber-600 dark:text-amber-400 font-medium">
                          Overlap Warning
                        </span>
                      ) : (
                        <span className="text-emerald-600 dark:text-emerald-400">
                          Coordinated
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Two-Column Execution Occurrences & Lifecycle Audit Log */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="console-panel rounded-xl overflow-hidden">
          <div className="border-b border-border bg-card-elevated/60 px-5 py-4 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-foreground flex items-center gap-2">
              <Moon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <span>Executed &amp; Skipped Sleep Windows</span>
            </h2>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {recentOccurrences.length} recorded
            </span>
          </div>

          {recentOccurrences.length === 0 ? (
            <div className="p-6 text-xs text-muted-foreground">
              No historical sleep windows executed yet.
            </div>
          ) : (
            <div className="divide-y divide-border max-h-96 overflow-y-auto">
              {recentOccurrences.map((occ) => (
                <div key={occ.id} className="px-5 py-3 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">
                      {occ.schedule_name}{" "}
                      <span className="font-normal text-muted-foreground">
                        ({occ.project_name})
                      </span>
                    </span>
                    <span className="font-mono capitalize text-muted-foreground">
                      {occ.status.replace("_", " ")} ·{" "}
                      {occ.checks_suppressed_count} checks paused
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-muted-foreground tabular-nums">
                    <span>
                      <LocalTimestamp iso={occ.scheduled_start_at} mode="full" />{" "}
                      → <LocalTimestamp iso={occ.scheduled_end_at} />
                    </span>
                  </div>
                  {occ.resolution_reason ? (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400">
                      {occ.resolution_reason}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="console-panel rounded-xl overflow-hidden">
          <div className="border-b border-border bg-card-elevated/60 px-5 py-4 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-foreground flex items-center gap-2">
              <Clock
                className="h-4 w-4 text-muted-foreground"
                aria-hidden="true"
              />
              <span>Lifecycle History</span>
            </h2>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {lifecycleEvents.length} events
            </span>
          </div>

          {lifecycleEvents.length === 0 ? (
            <div className="p-6 text-xs text-muted-foreground">
              Lifecycle transitions, pauses, skips, and emergency resumes will
              appear here.
            </div>
          ) : (
            <div className="divide-y divide-border max-h-96 overflow-y-auto">
              {lifecycleEvents.map((ev) => {
                const actorType =
                  typeof ev.details?.actor_type === "string"
                    ? ev.details.actor_type
                    : "system";
                return (
                  <div key={ev.id} className="px-5 py-3 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] uppercase text-accent">
                        {ev.event_type.replace(/_/g, " ")} · {ev.project_name} (
                        {actorType})
                      </span>
                      <LocalTimestamp
                        iso={ev.occurred_at}
                        mode="full"
                        className="font-mono text-[11px] text-muted-foreground tabular-nums shrink-0"
                      />
                    </div>
                    <p className="text-foreground/90 leading-relaxed">
                      {ev.summary}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
