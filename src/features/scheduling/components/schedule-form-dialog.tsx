"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Plus, ServerCog } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  createSleepScheduleAction,
  updateSleepScheduleAction,
} from "@/features/scheduling/actions";
import {
  SLEEP_DURATION_PRESETS_HOURS,
  type SleepExecutionMode,
  type SleepRecurrenceType,
  type SleepScheduleMode,
} from "@/lib/constants/monitoring";
import { formatMonitorType } from "@/lib/formatting";
import type { SleepCoordinatorSettingsRecord } from "@/types/database";
import type {
  SchedulingOverviewData,
  SleepScheduleWithContext,
} from "@/types/domain";

const WEEKDAYS = [
  { value: 0, label: "Sun" },
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
];

const COMMON_TIMEZONES = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "Asia/Tokyo",
  "Asia/Singapore",
  "Africa/Nairobi",
  "Africa/Addis_Ababa",
  "Australia/Sydney",
];

const NON_RENDER_TARGET_SUFFIXES = [
  ".vercel.app",
  ".vercel.com",
  ".netlify.app",
  ".netlify.com",
  ".pages.dev",
  ".workers.dev",
  ".github.io",
  ".gitlab.io",
  ".fly.dev",
  ".up.railway.app",
  ".railway.app",
  ".herokuapp.com",
  ".azurewebsites.net",
  ".appspot.com",
  ".cloudfront.net",
  ".amplifyapp.com",
  ".replit.app",
  ".glitch.me",
  ".deno.dev",
  ".koyeb.app",
];

function isMonitorRenderApiCompatible(monitor: {
  type: string;
  display_target: string;
}): { compatible: boolean; reason: string | null } {
  const target = monitor.display_target.toLowerCase();
  if (NON_RENDER_TARGET_SUFFIXES.some((s) => target.includes(s))) {
    return {
      compatible: false,
      reason: "Hosted on a non-Render domain; keep on Passive mode.",
    };
  }
  if (monitor.type === "frontend" && !target.includes(".onrender.com")) {
    return {
      compatible: false,
      reason:
        "Frontend monitors outside *.onrender.com cannot be linked to Render suspend.",
    };
  }
  return { compatible: true, reason: null };
}

function minuteToTimeInput(minute: number | null | undefined): string {
  const m =
    minute === null || minute === undefined
      ? 23 * 60
      : ((Math.round(minute) % 1440) + 1440) % 1440;
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function timeInputToMinute(value: string): number {
  const [hStr, mStr] = value.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return Math.max(0, Math.min(1439, h * 60 + m));
}

function isoToLocalDatetimeInput(iso: string | null): string {
  const d = iso ? new Date(iso) : new Date(Date.now() + 60 * 60 * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface ScheduleFormDialogProps {
  mode: "create" | "edit";
  existing?: SleepScheduleWithContext;
  monitorsByProject: SchedulingOverviewData["monitorsByProject"];
  renderIntegrations: SchedulingOverviewData["renderIntegrations"];
  renderApiKeyConfigured: boolean;
  providerMigrationRequired?: boolean;
  coordinatorSettings: SleepCoordinatorSettingsRecord;
  trigger?: React.ReactNode;
}

export function ScheduleFormDialog({
  mode,
  existing,
  monitorsByProject,
  renderIntegrations,
  renderApiKeyConfigured,
  providerMigrationRequired = false,
  coordinatorSettings,
  trigger,
}: ScheduleFormDialogProps) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [isPending, setIsPending] = React.useState(false);

  const detectedBrowserTz = React.useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  }, []);

  const totalMonitorsCount = monitorsByProject.reduce(
    (sum, p) => sum + p.monitors.length,
    0
  );

  const defaultProject = existing?.project_id
    ? (monitorsByProject.find((p) => p.project_id === existing.project_id) ??
      monitorsByProject[0])
    : (monitorsByProject.find((p) => p.monitors.length > 0) ??
      monitorsByProject[0]);

  const [projectId, setProjectId] = React.useState(
    defaultProject?.project_id ?? ""
  );
  const [sleepMode, setSleepMode] = React.useState<SleepExecutionMode>(
    existing?.sleep_mode ?? "passive"
  );
  const [integrationId, setIntegrationId] = React.useState(
    existing?.deployment_integration_id ?? ""
  );
  const [name, setName] = React.useState(existing?.name ?? "");
  const [scheduleMode, setScheduleMode] = React.useState<SleepScheduleMode>(
    existing?.mode ?? "automatic"
  );
  const [recurrence, setRecurrence] = React.useState<SleepRecurrenceType>(
    existing?.recurrence ?? "daily"
  );
  const [durationHours, setDurationHours] = React.useState(
    existing ? String(Number((existing.duration_minutes / 60).toFixed(2))) : "6"
  );
  const [preferredTime, setPreferredTime] = React.useState(
    minuteToTimeInput(
      existing?.preferred_start_minute ??
        coordinatorSettings.quiet_hours_start_minute
    )
  );
  const [daysOfWeek, setDaysOfWeek] = React.useState<number[]>(
    existing?.days_of_week?.length ? existing.days_of_week : [1, 2, 3, 4, 5]
  );
  const [dayOfMonth, setDayOfMonth] = React.useState(
    String(existing?.day_of_month ?? 1)
  );
  const [oneTimeLocal, setOneTimeLocal] = React.useState(
    isoToLocalDatetimeInput(existing?.one_time_start_at ?? null)
  );
  const [timezone, setTimezone] = React.useState(
    existing?.timezone ??
      (coordinatorSettings.default_timezone || detectedBrowserTz)
  );
  const [warmupGrace, setWarmupGrace] = React.useState(
    String(
      existing?.warmup_grace_seconds ??
        coordinatorSettings.default_warmup_grace_seconds
    )
  );
  const [selectedMonitorIds, setSelectedMonitorIds] = React.useState<string[]>(
    existing?.monitor_ids ?? []
  );
  const [isEnabled, setIsEnabled] = React.useState(
    existing?.is_enabled ?? true
  );
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  const selectedProject = monitorsByProject.find(
    (p) => p.project_id === projectId
  );

  const projectMonitors = React.useMemo(
    () => selectedProject?.monitors ?? [],
    [selectedProject]
  );

  const projectRenderIntegrations = React.useMemo(
    () =>
      renderIntegrations.filter(
        (i) => i.project_id === projectId && i.is_active
      ),
    [renderIntegrations, projectId]
  );

  const isLockedDuringActiveRenderSleep =
    mode === "edit" &&
    existing?.sleep_mode === "render_api" &&
    (existing.lifecycle_state === "sleeping" ||
      existing.lifecycle_state === "suspending" ||
      existing.lifecycle_state === "resuming");

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      const nextProj = defaultProject;
      const nextProjId = nextProj?.project_id ?? "";
      const nextMonitors = nextProj?.monitors ?? [];
      const nextRenderList = renderIntegrations.filter(
        (i) => i.project_id === nextProjId && i.is_active
      );

      setProjectId(nextProjId);
      setSleepMode(existing?.sleep_mode ?? "passive");
      setIntegrationId(
        existing?.deployment_integration_id ?? nextRenderList[0]?.id ?? ""
      );
      setName(
        existing?.name ??
          (nextProj ? `${nextProj.project_name} Nightly Sleep` : "")
      );
      setScheduleMode(existing?.mode ?? "automatic");
      setRecurrence(existing?.recurrence ?? "daily");
      setDurationHours(
        existing
          ? String(Number((existing.duration_minutes / 60).toFixed(2)))
          : "6"
      );
      setPreferredTime(
        minuteToTimeInput(
          existing?.preferred_start_minute ??
            coordinatorSettings.quiet_hours_start_minute
        )
      );
      setDaysOfWeek(
        existing?.days_of_week?.length ? existing.days_of_week : [1, 2, 3, 4, 5]
      );
      setDayOfMonth(String(existing?.day_of_month ?? 1));
      setOneTimeLocal(
        isoToLocalDatetimeInput(existing?.one_time_start_at ?? null)
      );
      setTimezone(
        existing?.timezone ??
          (coordinatorSettings.default_timezone || detectedBrowserTz)
      );
      setWarmupGrace(
        String(
          existing?.warmup_grace_seconds ??
            coordinatorSettings.default_warmup_grace_seconds
        )
      );
      setSelectedMonitorIds(
        existing?.monitor_ids ?? nextMonitors.map((m) => m.id)
      );
      setIsEnabled(existing?.is_enabled ?? true);
      setErrorMessage(null);
    }
    setOpen(nextOpen);
  };

  const handleProjectChange = (nextProjectId: string) => {
    setProjectId(nextProjectId);
    const nextProj = monitorsByProject.find(
      (p) => p.project_id === nextProjectId
    );
    const nextRenderList = renderIntegrations.filter(
      (i) => i.project_id === nextProjectId && i.is_active
    );
    setIntegrationId(nextRenderList[0]?.id ?? "");

    if (nextProj) {
      if (sleepMode === "render_api") {
        setSelectedMonitorIds(
          nextProj.monitors
            .filter((m) => isMonitorRenderApiCompatible(m).compatible)
            .map((m) => m.id)
        );
      } else {
        setSelectedMonitorIds(nextProj.monitors.map((m) => m.id));
      }
      if (mode === "create") {
        setName(`${nextProj.project_name} Nightly Sleep`);
      }
    }
  };

  const handleSleepModeChange = (nextMode: SleepExecutionMode) => {
    setSleepMode(nextMode);
    setErrorMessage(null);
    if (nextMode === "render_api") {
      if (!integrationId && projectRenderIntegrations[0]) {
        setIntegrationId(projectRenderIntegrations[0].id);
      }
      // Drop incompatible non-Render or frontend monitors automatically when opting into Render API mode
      setSelectedMonitorIds((prev) =>
        prev.filter((id) => {
          const mon = projectMonitors.find((m) => m.id === id);
          return mon ? isMonitorRenderApiCompatible(mon).compatible : false;
        })
      );
    }
  };

  const toggleDayOfWeek = (day: number) => {
    setDaysOfWeek((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort()
    );
  };

  const toggleMonitor = (monitorId: string) => {
    setSelectedMonitorIds((prev) =>
      prev.includes(monitorId)
        ? prev.filter((id) => id !== monitorId)
        : [...prev, monitorId]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!projectId) {
      setErrorMessage("Select a PulseWatch project to schedule.");
      return;
    }

    if (sleepMode === "render_api") {
      if (providerMigrationRequired) {
        setErrorMessage(
          "Apply Supabase migration 0007 (202612120007_render_api_sleep_management.sql) and reload schema cache before creating a Render API schedule, or choose Passive mode."
        );
        return;
      }
      if (!renderApiKeyConfigured) {
        setErrorMessage(
          "Configure RENDER_API_KEY in server environment variables or select Passive sleep mode."
        );
        return;
      }
      if (!integrationId) {
        setErrorMessage(
          "Select an active Render service integration for Render API mode."
        );
        return;
      }
    }

    const parsedHours = Number(durationHours);
    if (!Number.isFinite(parsedHours) || parsedHours < 0.5 || parsedHours > 24) {
      setErrorMessage("Sleep duration must be between 0.5 and 24 hours.");
      return;
    }

    if (selectedMonitorIds.length === 0) {
      setErrorMessage(
        "Select at least one monitor from this project to pause during sleep windows."
      );
      return;
    }

    let oneTimeIso: string | null = null;
    if (recurrence === "one_time") {
      const parsedDate = new Date(oneTimeLocal);
      if (Number.isNaN(parsedDate.getTime())) {
        setErrorMessage(
          "Enter a valid date and time for the one-time sleep window."
        );
        return;
      }
      oneTimeIso = parsedDate.toISOString();
    }

    const payload = {
      project_id: projectId,
      sleep_mode: sleepMode,
      deployment_integration_id:
        sleepMode === "render_api" ? integrationId || null : null,
      name: name.trim(),
      mode: recurrence === "one_time" ? "custom" : scheduleMode,
      recurrence,
      timezone: timezone.trim(),
      duration_minutes: Math.round(parsedHours * 60),
      preferred_start_minute:
        scheduleMode === "custom" && recurrence !== "one_time"
          ? timeInputToMinute(preferredTime)
          : null,
      days_of_week: recurrence === "weekly" ? daysOfWeek : [],
      day_of_month: recurrence === "monthly" ? Number(dayOfMonth) : null,
      one_time_start_at: oneTimeIso,
      warmup_grace_seconds: Number(warmupGrace),
      monitor_ids: selectedMonitorIds,
      is_enabled: isEnabled,
    };

    setIsPending(true);
    const res =
      mode === "create"
        ? await createSleepScheduleAction(payload)
        : await updateSleepScheduleAction(existing!.id, payload);
    setIsPending(false);

    if (!res.ok) {
      setErrorMessage(res.error ?? "Failed to save sleep schedule.");
      return;
    }

    toast.success(
      mode === "create"
        ? `Sleep schedule "${payload.name}" created.`
        : `Sleep schedule "${payload.name}" updated.`
    );
    setOpen(false);
    router.refresh();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button type="button" size="sm">
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Add Sleep Schedule</span>
          </Button>
        )}
      </DialogTrigger>

      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {mode === "create"
              ? "Schedule Service Sleep Window"
              : "Edit Service Sleep Schedule"}
          </DialogTitle>
          <DialogDescription>
            Choose Passive mode to pause health checks cleanly for any hosting
            provider, or opt in to Render API mode to explicitly suspend and
            resume a connected Render service.
          </DialogDescription>
        </DialogHeader>

        {monitorsByProject.length === 0 || totalMonitorsCount === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-6 text-center space-y-3">
            <p className="text-sm font-medium text-foreground">
              {monitorsByProject.length === 0
                ? "No projects configured yet"
                : "No monitors registered yet"}
            </p>
            <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
              Create a PulseWatch project and register at least one frontend,
              backend, or health monitor first, then assign sleep windows here.
            </p>
            <div>
              <Button asChild size="sm" variant="outline">
                <Link href="/projects" onClick={() => setOpen(false)}>
                  Go to Projects
                </Link>
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {errorMessage ? (
              <div
                role="alert"
                className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-400"
              >
                {errorMessage}
              </div>
            ) : null}

            {isLockedDuringActiveRenderSleep ? (
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300">
                This schedule is currently{" "}
                <span className="font-semibold">
                  {existing?.lifecycle_state}
                </span>{" "}
                on Render. Trigger Emergency Resume before switching its
                project, Render integration, or sleep mode.
              </div>
            ) : null}

            {/* Sleep Mode Selector */}
            <div className="space-y-2">
              <Label>Sleep Execution Mode</Label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={isLockedDuringActiveRenderSleep}
                  onClick={() => handleSleepModeChange("passive")}
                  className={`rounded-lg border px-3.5 py-2.5 text-left transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                    sleepMode === "passive"
                      ? "border-primary bg-primary/8"
                      : "border-border bg-card hover:bg-muted/40"
                  }`}
                >
                  <p className="text-xs font-semibold text-foreground">
                    Passive (Check Pause Only)
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground leading-relaxed">
                    Works on any platform (Render, Vercel, Railway, Fly.io).
                    Stops checks so idle spin-down occurs naturally.
                  </p>
                </button>

                <button
                  type="button"
                  disabled={isLockedDuringActiveRenderSleep}
                  onClick={() => handleSleepModeChange("render_api")}
                  className={`rounded-lg border px-3.5 py-2.5 text-left transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                    sleepMode === "render_api"
                      ? "border-primary bg-primary/8"
                      : "border-border bg-card hover:bg-muted/40"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                      <ServerCog className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Render API (Real Suspend)</span>
                    </p>
                    <span
                      className={`text-[10px] font-mono ${
                        renderApiKeyConfigured
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-amber-600 dark:text-amber-400"
                      }`}
                    >
                      {renderApiKeyConfigured ? "KEY SET" : "NO KEY"}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-muted-foreground leading-relaxed">
                    Explicitly calls Render suspend/resume APIs and verifies
                    state before warm-up.
                  </p>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="sleep-project">Project / Service</Label>
                <Select
                  value={projectId}
                  onValueChange={handleProjectChange}
                  disabled={isLockedDuringActiveRenderSleep}
                >
                  <SelectTrigger id="sleep-project">
                    <SelectValue placeholder="Select project" />
                  </SelectTrigger>
                  <SelectContent>
                    {monitorsByProject.map((proj) => (
                      <SelectItem key={proj.project_id} value={proj.project_id}>
                        {proj.project_name} ({proj.environment} ·{" "}
                        {proj.monitors.length})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="sleep-name">Schedule Name</Label>
                <Input
                  id="sleep-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Core API Nightly Sleep"
                  required
                />
              </div>
            </div>

            {/* Render Service Selector when Render API Mode is enabled */}
            {sleepMode === "render_api" ? (
              <div className="rounded-lg border border-border bg-muted/25 p-3.5 space-y-2.5">
                {providerMigrationRequired ? (
                  <div className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-300">
                    <AlertTriangle
                      className="h-4 w-4 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <p className="leading-relaxed">
                      Migration{" "}
                      <code className="font-mono">
                        202612120007_render_api_sleep_management.sql
                      </code>{" "}
                      must be applied in Supabase SQL Editor (and schema cache
                      reloaded) before Render API mode can be saved. Passive
                      schedules can still be created immediately.
                    </p>
                  </div>
                ) : null}

                {!renderApiKeyConfigured ? (
                  <div className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-300">
                    <AlertTriangle
                      className="h-4 w-4 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <p className="leading-relaxed">
                      <code className="font-mono">RENDER_API_KEY</code> is not
                      configured on the server. Add it to your environment
                      variables (see{" "}
                      <Link
                        href="/setup"
                        onClick={() => setOpen(false)}
                        className="underline font-medium"
                      >
                        /setup
                      </Link>
                      ) or switch to Passive mode.
                    </p>
                  </div>
                ) : null}

                <div className="space-y-1.5">
                  <Label htmlFor="sleep-render-integration">
                    Connected Render Service Integration
                  </Label>
                  {projectRenderIntegrations.length === 0 ? (
                    <p className="text-xs text-amber-700 dark:text-amber-300 leading-relaxed">
                      No active Render integration is linked to{" "}
                      {selectedProject?.project_name ?? "this project"}.{" "}
                      <Link
                        href="/deployments"
                        onClick={() => setOpen(false)}
                        className="underline font-medium"
                      >
                        Connect a Render integration in Deployments
                      </Link>{" "}
                      first, or use Passive mode.
                    </p>
                  ) : (
                    <Select
                      value={integrationId}
                      onValueChange={setIntegrationId}
                      disabled={isLockedDuringActiveRenderSleep}
                    >
                      <SelectTrigger id="sleep-render-integration">
                        <SelectValue placeholder="Select Render service" />
                      </SelectTrigger>
                      <SelectContent>
                        {projectRenderIntegrations.map((ri) => (
                          <SelectItem key={ri.id} value={ri.id}>
                            {ri.display_label} ({ri.default_environment})
                            {ri.provider_project_name
                              ? ` · ${ri.provider_project_name}`
                              : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                    Only select monitors directly served by this Render service.
                    Non-Render frontends (such as Vercel sites) are blocked from
                    Render API suspension. Render Free services also sleep
                    automatically after 15m idle; API suspend enforces immediate
                    stop regardless of traffic.
                  </p>
                </div>
              </div>
            ) : null}

            {/* Target Monitors */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label>Monitors to Pause</Label>
                <div className="flex items-center gap-3 text-[11px]">
                  {projectMonitors.length > 0 ? (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedMonitorIds(
                            sleepMode === "render_api"
                              ? projectMonitors
                                  .filter(
                                    (m) =>
                                      isMonitorRenderApiCompatible(m).compatible
                                  )
                                  .map((m) => m.id)
                              : projectMonitors.map((m) => m.id)
                          )
                        }
                        className="text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                      >
                        Select compatible
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedMonitorIds([])}
                        className="text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                      >
                        Clear
                      </button>
                    </>
                  ) : null}
                  <span className="font-mono text-muted-foreground tabular-nums">
                    {selectedMonitorIds.length}/{projectMonitors.length} selected
                  </span>
                </div>
              </div>
              {projectMonitors.length === 0 ? (
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  No monitors exist on {selectedProject?.project_name}.{" "}
                  <Link
                    href={`/projects/${projectId}`}
                    onClick={() => setOpen(false)}
                    className="underline font-medium"
                  >
                    Add a monitor on the project page
                  </Link>{" "}
                  first.
                </p>
              ) : (
                <div className="rounded-lg border border-border divide-y divide-border max-h-44 overflow-y-auto bg-background/50">
                  {projectMonitors.map((m) => {
                    const checked = selectedMonitorIds.includes(m.id);
                    const compat =
                      sleepMode === "render_api"
                        ? isMonitorRenderApiCompatible(m)
                        : { compatible: true, reason: null };

                    return (
                      <label
                        key={m.id}
                        className={`flex items-center justify-between gap-3 px-3 py-2.5 text-xs ${
                          compat.compatible
                            ? "hover:bg-muted/40 cursor-pointer"
                            : "opacity-60 cursor-not-allowed bg-muted/20"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={!compat.compatible && !checked}
                            onChange={() => toggleMonitor(m.id)}
                            className="h-3.5 w-3.5 accent-primary rounded shrink-0"
                          />
                          <div className="min-w-0">
                            <p className="font-medium text-foreground truncate">
                              {m.name}
                              {!m.is_active ? (
                                <span className="ml-1.5 text-[10px] font-mono text-muted-foreground">
                                  (paused)
                                </span>
                              ) : null}
                            </p>
                            <p className="text-[11px] text-muted-foreground font-mono truncate">
                              {m.display_target}
                            </p>
                            {!compat.compatible && compat.reason ? (
                              <p className="text-[10px] text-amber-600 dark:text-amber-400">
                                {compat.reason}
                              </p>
                            ) : null}
                          </div>
                        </div>
                        <span className="text-[11px] text-muted-foreground shrink-0 font-mono">
                          {formatMonitorType(m.type)}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Recurrence & Scheduling Mode */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="sleep-recurrence">Recurrence</Label>
                <Select
                  value={recurrence}
                  onValueChange={(v) => setRecurrence(v as SleepRecurrenceType)}
                >
                  <SelectTrigger id="sleep-recurrence">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="daily">Daily</SelectItem>
                    <SelectItem value="weekly">Weekly</SelectItem>
                    <SelectItem value="monthly">Monthly</SelectItem>
                    <SelectItem value="one_time">One-time</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {recurrence !== "one_time" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="sleep-mode">Slot Assignment</Label>
                  <Select
                    value={scheduleMode}
                    onValueChange={(v) => setScheduleMode(v as SleepScheduleMode)}
                  >
                    <SelectTrigger id="sleep-mode">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="automatic">
                        Automatic (Staggered in Quiet Hours)
                      </SelectItem>
                      <SelectItem value="custom">
                        Custom (Preferred Start Time)
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="sleep-onetime-start">
                    One-time Sleep Start (Local)
                  </Label>
                  <Input
                    id="sleep-onetime-start"
                    type="datetime-local"
                    value={oneTimeLocal}
                    onChange={(e) => setOneTimeLocal(e.target.value)}
                    className="font-mono text-xs"
                    required
                  />
                </div>
              )}
            </div>

            {/* Conditional Recurrence Fields */}
            {recurrence === "weekly" ? (
              <div className="space-y-1.5">
                <Label>Days of Week</Label>
                <div className="flex flex-wrap gap-1.5">
                  {WEEKDAYS.map((day) => {
                    const active = daysOfWeek.includes(day.value);
                    return (
                      <button
                        key={day.value}
                        type="button"
                        onClick={() => toggleDayOfWeek(day.value)}
                        className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                          active
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-card text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {day.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {recurrence === "monthly" ? (
              <div className="space-y-1.5">
                <Label htmlFor="sleep-dom">Day of Month (1–31)</Label>
                <Input
                  id="sleep-dom"
                  type="number"
                  min={1}
                  max={31}
                  value={dayOfMonth}
                  onChange={(e) => setDayOfMonth(e.target.value)}
                  className="font-mono w-32"
                  required
                />
                <p className="text-[11px] text-muted-foreground">
                  Months with fewer days automatically clamp to the last day of
                  that month.
                </p>
              </div>
            ) : null}

            {/* Custom Start Time + Timezone */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {recurrence !== "one_time" && scheduleMode === "custom" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="sleep-start-time">Preferred Start Time</Label>
                  <Input
                    id="sleep-start-time"
                    type="time"
                    value={preferredTime}
                    onChange={(e) => setPreferredTime(e.target.value)}
                    className="font-mono"
                    required
                  />
                </div>
              ) : recurrence !== "one_time" ? (
                <div className="rounded-lg border border-border bg-muted/30 px-3.5 py-2.5 text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">
                    Automatic Coordinator Slot
                  </p>
                  <p className="mt-0.5 leading-relaxed">
                    Coordinator automatically picks an available nighttime slot
                    inside your quiet hours to stay within the{" "}
                    <span className="font-mono text-foreground">
                      {coordinatorSettings.max_concurrent_sleeping}
                    </span>
                    -service concurrency limit.
                  </p>
                </div>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="sleep-timezone">Timezone (IANA)</Label>
                <Input
                  id="sleep-timezone"
                  list="schedule-iana-timezones"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  placeholder="UTC"
                  className="font-mono text-xs"
                  required
                />
                <datalist id="schedule-iana-timezones">
                  {Array.from(
                    new Set([...COMMON_TIMEZONES, detectedBrowserTz])
                  ).map((tz) => (
                    <option key={tz} value={tz} />
                  ))}
                </datalist>
              </div>
            </div>

            {/* Duration Presets & Custom Hours + Warm-up Grace */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="sleep-duration">Sleep Duration (hours)</Label>
                <div className="flex flex-wrap gap-1.5">
                  {SLEEP_DURATION_PRESETS_HOURS.map((hrs) => {
                    const active = Number(durationHours) === hrs;
                    return (
                      <button
                        key={hrs}
                        type="button"
                        onClick={() => setDurationHours(String(hrs))}
                        className={`rounded-md border px-2.5 py-1 text-xs font-mono transition-colors cursor-pointer ${
                          active
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-card text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {hrs}h
                      </button>
                    );
                  })}
                </div>
                <Input
                  id="sleep-duration"
                  type="number"
                  min={0.5}
                  max={24}
                  step={0.5}
                  value={durationHours}
                  onChange={(e) => setDurationHours(e.target.value)}
                  className="font-mono"
                  required
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="sleep-warmup">
                  Warm-up Grace Period (seconds)
                </Label>
                <div className="flex flex-wrap gap-1.5">
                  {[60, 120, 180, 300, 600].map((sec) => {
                    const active = Number(warmupGrace) === sec;
                    return (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => setWarmupGrace(String(sec))}
                        className={`rounded-md border px-2.5 py-1 text-xs font-mono transition-colors cursor-pointer ${
                          active
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-card text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {sec >= 60 ? `${sec / 60}m` : `${sec}s`}
                      </button>
                    );
                  })}
                </div>
                <Input
                  id="sleep-warmup"
                  type="number"
                  min={30}
                  max={1800}
                  step={15}
                  value={warmupGrace}
                  onChange={(e) => setWarmupGrace(e.target.value)}
                  className="font-mono"
                  required
                />
              </div>
            </div>

            <div className="flex items-center justify-between rounded-lg border border-border px-3.5 py-2.5">
              <div>
                <p className="text-xs font-medium text-foreground">
                  Schedule Active
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Turn off to keep monitoring active while keeping this
                  configuration saved.
                </p>
              </div>
              <Switch
                checked={isEnabled}
                onCheckedChange={setIsEnabled}
                aria-label="Enable sleep schedule"
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen(false)}
                disabled={isPending}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  isPending ||
                  projectMonitors.length === 0 ||
                  (sleepMode === "render_api" &&
                    (providerMigrationRequired ||
                      !renderApiKeyConfigured ||
                      projectRenderIntegrations.length === 0))
                }
              >
                {isPending
                  ? "Saving..."
                  : mode === "create"
                    ? "Create Sleep Schedule"
                    : "Save Changes"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
