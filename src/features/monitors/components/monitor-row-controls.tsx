"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Pause, Pencil, Play, RefreshCw, Trash2 } from "lucide-react";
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
import {
  deleteMonitorAction,
  toggleMonitorActiveAction,
  triggerManualCheckAction,
} from "@/features/monitors/actions";
import { MonitorFormDialog } from "@/features/monitors/components/monitor-form-dialog";
import { formatLatency } from "@/lib/formatting";
import type { MonitorRecord } from "@/types/database";

interface MonitorControlsProps {
  monitor: MonitorRecord;
  redirectAfterDelete?: boolean;
}

export function MonitorControls({
  monitor,
  redirectAfterDelete = false,
}: MonitorControlsProps) {
  const router = useRouter();
  const [checking, setChecking] = React.useState(false);
  const [toggling, setToggling] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);

  const handleManualCheck = async () => {
    setChecking(true);
    const res = await triggerManualCheckAction(monitor.id, monitor.project_id);
    setChecking(false);

    if (!res.ok) {
      toast.error(res.error ?? "Manual check failed.");
      return;
    }

    const check = res.data?.check;
    if (check) {
      if (check.outcome === "success" || check.outcome === "slow") {
        toast.success(
          `${monitor.name}: HTTP ${check.httpStatus} (${formatLatency(check.responseTimeMs)})`
        );
      } else {
        toast.error(
          `${monitor.name}: ${check.errorSummary ?? check.outcome}`
        );
      }
    }
    router.refresh();
  };

  const handleToggleActive = async () => {
    setToggling(true);
    const res = await toggleMonitorActiveAction(
      monitor.id,
      monitor.project_id,
      !monitor.is_active
    );
    setToggling(false);
    if (!res.ok) {
      toast.error(res.error ?? "Failed to update monitor state.");
      return;
    }
    toast.success(
      monitor.is_active
        ? `Paused "${monitor.name}".`
        : `Resumed "${monitor.name}".`
    );
    router.refresh();
  };

  const handleDelete = async () => {
    setDeleting(true);
    const res = await deleteMonitorAction(monitor.id, monitor.project_id);
    setDeleting(false);
    if (!res.ok) {
      toast.error(res.error ?? "Failed to delete monitor.");
      return;
    }
    toast.success(`Monitor "${monitor.name}" deleted.`);
    if (redirectAfterDelete) {
      router.push(`/projects/${monitor.project_id}`);
    } else {
      router.refresh();
    }
  };

  return (
    <div className="flex items-center gap-1.5">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={handleManualCheck}
        disabled={checking || deleting}
      >
        <RefreshCw
          className={`h-3.5 w-3.5 ${checking ? "animate-spin" : ""}`}
          aria-hidden="true"
        />
        <span>{checking ? "Checking..." : "Run Check"}</span>
      </Button>

      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={handleToggleActive}
        disabled={toggling || deleting}
        title={monitor.is_active ? "Pause monitor" : "Resume monitor"}
      >
        {monitor.is_active ? (
          <>
            <Pause className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Pause</span>
          </>
        ) : (
          <>
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Resume</span>
          </>
        )}
      </Button>

      <MonitorFormDialog
        mode="edit"
        projectId={monitor.project_id}
        monitor={monitor}
        trigger={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            aria-label={`Edit ${monitor.name}`}
          >
            <Pencil className="h-3.5 w-3.5" />
          </Button>
        }
      />

      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-rose-600 hover:text-rose-700 hover:bg-rose-500/10 dark:text-rose-400"
            aria-label={`Delete ${monitor.name}`}
            disabled={deleting}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete &ldquo;{monitor.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes this monitor and its check history and
              incidents.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete}>
              Delete Monitor
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
