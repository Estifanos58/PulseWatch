"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { SlidersHorizontal } from "lucide-react";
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
import { upsertCoordinatorSettingsAction } from "@/features/scheduling/actions";
import type { SleepCoordinatorSettingsRecord } from "@/types/database";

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

function minuteToTimeInput(minute: number): string {
  const m = ((Math.round(minute) % 1440) + 1440) % 1440;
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

interface CoordinatorSettingsDialogProps {
  settings: SleepCoordinatorSettingsRecord;
  trigger?: React.ReactNode;
}

export function CoordinatorSettingsDialog({
  settings,
  trigger,
}: CoordinatorSettingsDialogProps) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [isPending, setIsPending] = React.useState(false);
  const [maxConcurrent, setMaxConcurrent] = React.useState(
    String(settings.max_concurrent_sleeping)
  );
  const [quietStart, setQuietStart] = React.useState(
    minuteToTimeInput(settings.quiet_hours_start_minute)
  );
  const [quietEnd, setQuietEnd] = React.useState(
    minuteToTimeInput(settings.quiet_hours_end_minute)
  );
  const [defaultTimezone, setDefaultTimezone] = React.useState(
    settings.default_timezone
  );
  const [warmupGrace, setWarmupGrace] = React.useState(
    String(settings.default_warmup_grace_seconds)
  );
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setMaxConcurrent(String(settings.max_concurrent_sleeping));
      setQuietStart(minuteToTimeInput(settings.quiet_hours_start_minute));
      setQuietEnd(minuteToTimeInput(settings.quiet_hours_end_minute));
      setDefaultTimezone(settings.default_timezone);
      setWarmupGrace(String(settings.default_warmup_grace_seconds));
      setErrorMessage(null);
    }
    setOpen(nextOpen);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsPending(true);
    setErrorMessage(null);

    const res = await upsertCoordinatorSettingsAction({
      max_concurrent_sleeping: Number(maxConcurrent),
      quiet_hours_start_minute: timeInputToMinute(quietStart),
      quiet_hours_end_minute: timeInputToMinute(quietEnd),
      default_timezone: defaultTimezone.trim(),
      default_warmup_grace_seconds: Number(warmupGrace),
    });

    setIsPending(false);

    if (!res.ok) {
      setErrorMessage(res.error ?? "Failed to update coordinator settings.");
      return;
    }

    toast.success("Sleep coordinator settings updated and automatic slots recalculated.");
    setOpen(false);
    router.refresh();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button type="button" variant="outline" size="sm">
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Coordinator Settings</span>
          </Button>
        )}
      </DialogTrigger>

      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Global Sleep Coordinator Settings</DialogTitle>
          <DialogDescription>
            Control concurrency ceilings, automatic nighttime quiet hours, and
            warm-up grace defaults across all scheduled Render services.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {errorMessage ? (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-400"
            >
              {errorMessage}
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="coord-max-concurrent">
              Max Concurrent Sleeping Services
            </Label>
            <Input
              id="coord-max-concurrent"
              type="number"
              min={1}
              max={20}
              step={1}
              value={maxConcurrent}
              onChange={(e) => setMaxConcurrent(e.target.value)}
              className="font-mono"
              required
            />
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              Default is <span className="font-mono text-foreground">1</span> so
              services are staggered and never enter sleep windows
              simultaneously.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="coord-quiet-start">Quiet Hours Start</Label>
              <Input
                id="coord-quiet-start"
                type="time"
                value={quietStart}
                onChange={(e) => setQuietStart(e.target.value)}
                className="font-mono"
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="coord-quiet-end">Quiet Hours End</Label>
              <Input
                id="coord-quiet-end"
                type="time"
                value={quietEnd}
                onChange={(e) => setQuietEnd(e.target.value)}
                className="font-mono"
                required
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="coord-timezone">Default Coordinator Timezone</Label>
            <Input
              id="coord-timezone"
              list="coordinator-iana-timezones"
              value={defaultTimezone}
              onChange={(e) => setDefaultTimezone(e.target.value)}
              placeholder="e.g. America/New_York or UTC"
              className="font-mono text-xs"
              required
            />
            <datalist id="coordinator-iana-timezones">
              {COMMON_TIMEZONES.map((tz) => (
                <option key={tz} value={tz} />
              ))}
            </datalist>
            <p className="text-[11px] text-muted-foreground">
              Any valid IANA timezone identifier is supported.
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="coord-warmup-grace">
              Default Warm-up Grace Period (seconds)
            </Label>
            <Input
              id="coord-warmup-grace"
              type="number"
              min={30}
              max={1800}
              step={15}
              value={warmupGrace}
              onChange={(e) => setWarmupGrace(e.target.value)}
              className="font-mono"
              required
            />
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              Cold-start failures within this window after sleep ends will not
              open outage incidents (range: 30s–1,800s).
            </p>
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
            <Button type="submit" disabled={isPending}>
              {isPending ? "Saving..." : "Save Coordinator Settings"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
