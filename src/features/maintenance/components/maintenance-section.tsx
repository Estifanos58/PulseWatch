"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, Plus, XCircle } from "lucide-react";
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
import { LocalTimestamp } from "@/components/shared/local-timestamp";
import {
  cancelMaintenanceWindowAction,
  createMaintenanceWindowAction,
} from "@/features/maintenance/actions";
import type { MaintenanceScope } from "@/lib/constants/monitoring";
import type {
  EffectiveMonitorView,
  MaintenanceWindowWithContext,
} from "@/types/domain";

interface MaintenanceSectionProps {
  projectId: string;
  monitors: EffectiveMonitorView[];
  windows: MaintenanceWindowWithContext[];
}

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function MaintenanceSection({
  projectId,
  monitors,
  windows,
}: MaintenanceSectionProps) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [cancelingId, setCancelingId] = React.useState<string | null>(null);

  const [title, setTitle] = React.useState("");
  const [notes, setNotes] = React.useState("");
  const [scope, setScope] = React.useState<MaintenanceScope>("project");
  const [selectedMonitorIds, setSelectedMonitorIds] = React.useState<string[]>(
    []
  );
  const [startsLocal, setStartsLocal] = React.useState("");
  const [endsLocal, setEndsLocal] = React.useState("");
  const [suppressNotifications, setSuppressNotifications] =
    React.useState(true);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      const now = new Date();
      const oneHourLater = new Date(now.getTime() + 60 * 60 * 1000);
      setTitle("");
      setNotes("");
      setScope("project");
      setSelectedMonitorIds([]);
      setStartsLocal(toLocalDateTimeInput(now));
      setEndsLocal(toLocalDateTimeInput(oneHourLater));
      setSuppressNotifications(true);
      setErrorMessage(null);
    }
    setOpen(nextOpen);
  };

  const toggleMonitorSelection = (id: string) => {
    setSelectedMonitorIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMessage(null);

    const startDate = new Date(startsLocal);
    const endDate = new Date(endsLocal);
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
      setSaving(false);
      setErrorMessage("Enter valid start and end timestamps.");
      return;
    }

    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

    const res = await createMaintenanceWindowAction({
      project_id: projectId,
      title,
      notes,
      scope,
      monitor_ids: scope === "monitors" ? selectedMonitorIds : [],
      starts_at: startDate.toISOString(),
      ends_at: endDate.toISOString(),
      timezone: tz,
      suppress_notifications: suppressNotifications,
    });

    setSaving(false);
    if (!res.ok) {
      setErrorMessage(res.error ?? "Failed to schedule maintenance window.");
      return;
    }

    toast.success("Maintenance window scheduled.");
    setOpen(false);
    router.refresh();
  };

  const handleCancel = async (windowId: string) => {
    setCancelingId(windowId);
    const res = await cancelMaintenanceWindowAction(windowId, projectId);
    setCancelingId(null);
    if (!res.ok) {
      toast.error(res.error ?? "Failed to cancel maintenance window.");
      return;
    }
    toast.success("Maintenance window canceled.");
    router.refresh();
  };

  const visibleWindows = windows.filter(
    (w) => w.state === "active" || w.state === "scheduled"
  );

  return (
    <section className="console-panel rounded-xl overflow-hidden">
      <div className="border-b border-border bg-card-elevated/60 px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-display text-sm font-semibold text-foreground flex items-center gap-2">
            <CalendarClock
              className="h-4 w-4 text-muted-foreground"
              aria-hidden="true"
            />
            <span>Scheduled Maintenance Windows</span>
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Suppress alert noise during planned migrations while still recording
            genuine health checks.
          </p>
        </div>

        <Dialog open={open} onOpenChange={handleOpenChange}>
          <DialogTrigger asChild>
            <Button type="button" variant="outline" size="sm">
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Schedule Maintenance</span>
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Schedule Maintenance Window</DialogTitle>
              <DialogDescription>
                Health checks and monitor status history remain truthful during
                maintenance; only outage email notifications are suppressed.
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleCreate} className="space-y-4">
              {errorMessage ? (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-400"
                >
                  {errorMessage}
                </div>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="maint-title">Maintenance Title</Label>
                <Input
                  id="maint-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. PostgreSQL major upgrade"
                  required
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="maint-start">Starts (Local Time)</Label>
                  <Input
                    id="maint-start"
                    type="datetime-local"
                    value={startsLocal}
                    onChange={(e) => setStartsLocal(e.target.value)}
                    className="font-mono text-xs"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="maint-end">Ends (Local Time)</Label>
                  <Input
                    id="maint-end"
                    type="datetime-local"
                    value={endsLocal}
                    onChange={(e) => setEndsLocal(e.target.value)}
                    className="font-mono text-xs"
                    required
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="maint-scope">Scope</Label>
                <Select
                  value={scope}
                  onValueChange={(v) => setScope(v as MaintenanceScope)}
                >
                  <SelectTrigger id="maint-scope">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="project">
                      Entire Project (All Monitors)
                    </SelectItem>
                    <SelectItem
                      value="monitors"
                      disabled={monitors.length === 0}
                    >
                      Specific Monitors Only
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {scope === "monitors" ? (
                <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3">
                  <p className="text-xs font-medium text-foreground">
                    Select Monitors Covered
                  </p>
                  <div className="space-y-1.5 max-h-36 overflow-y-auto">
                    {monitors.map((m) => (
                      <label
                        key={m.id}
                        className="flex items-center gap-2 text-xs text-foreground cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={selectedMonitorIds.includes(m.id)}
                          onChange={() => toggleMonitorSelection(m.id)}
                          className="rounded border-border"
                        />
                        <span>{m.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="maint-notes">Notes (Optional)</Label>
                <Input
                  id="maint-notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Context for why maintenance is scheduled"
                />
              </div>

              <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 px-3.5 py-2.5">
                <div className="pr-3">
                  <Label htmlFor="maint-suppress" className="text-xs font-medium">
                    Suppress Outage Email Alerts
                  </Label>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Incidents are still logged without paging email
                  </p>
                </div>
                <Switch
                  id="maint-suppress"
                  checked={suppressNotifications}
                  onCheckedChange={setSuppressNotifications}
                />
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setOpen(false)}
                  disabled={saving}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? "Scheduling..." : "Save Window"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>

      {visibleWindows.length === 0 ? (
        <div className="p-5 text-xs text-muted-foreground">
          No active or upcoming maintenance windows scheduled for this project.
        </div>
      ) : (
        <div className="divide-y divide-border">
          {visibleWindows.map((mw) => (
            <div
              key={mw.id}
              className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs hover:bg-muted/35 transition-colors"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-foreground">
                    {mw.title}
                  </span>
                  <span
                    className={
                      mw.state === "active"
                        ? "font-mono text-[11px] font-semibold text-amber-600 dark:text-amber-400 uppercase"
                        : "font-mono text-[11px] font-semibold text-accent uppercase"
                    }
                  >
                    {mw.state}
                  </span>
                  {mw.suppress_notifications ? (
                    <span className="text-[11px] text-muted-foreground">
                      · Alerts suppressed
                    </span>
                  ) : null}
                </div>
                <p className="mt-0.5 text-[11px] font-mono text-muted-foreground">
                  <LocalTimestamp iso={mw.starts_at} mode="full" /> →{" "}
                  <LocalTimestamp iso={mw.ends_at} mode="full" /> ·{" "}
                  {mw.scope === "project"
                    ? "All project monitors"
                    : mw.monitor_names.join(", ")}
                </p>
                {mw.notes ? (
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {mw.notes}
                  </p>
                ) : null}
              </div>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={cancelingId === mw.id}
                onClick={() => handleCancel(mw.id)}
                className="text-muted-foreground hover:text-rose-600 self-start sm:self-center shrink-0"
              >
                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Cancel</span>
              </Button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
