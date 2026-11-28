"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Archive, ArchiveRestore, Pencil, Trash2 } from "lucide-react";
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
  deleteProjectAction,
  toggleProjectArchiveAction,
} from "@/features/projects/actions";
import { ProjectFormDialog } from "@/features/projects/components/project-form-dialog";
import type { ProjectRecord } from "@/types/database";

interface ProjectActionsBarProps {
  project: ProjectRecord;
  redirectAfterDelete?: boolean;
}

export function ProjectActionsBar({
  project,
  redirectAfterDelete = false,
}: ProjectActionsBarProps) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);

  const isArchived = Boolean(project.archived_at);

  const handleArchiveToggle = async () => {
    setBusy(true);
    const res = await toggleProjectArchiveAction(project.id, !isArchived);
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error ?? "Could not update archive status.");
      return;
    }
    toast.success(isArchived ? "Project restored." : "Project archived.");
    router.refresh();
  };

  const handleDelete = async () => {
    setBusy(true);
    const res = await deleteProjectAction(project.id);
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error ?? "Failed to delete project.");
      return;
    }
    toast.success(`Project "${project.name}" deleted.`);
    if (redirectAfterDelete) {
      router.push("/projects");
    } else {
      router.refresh();
    }
  };

  return (
    <div className="flex items-center gap-2">
      <ProjectFormDialog
        mode="edit"
        project={project}
        trigger={
          <Button type="button" variant="outline" size="sm" disabled={busy}>
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Edit</span>
          </Button>
        }
      />

      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={handleArchiveToggle}
        disabled={busy}
      >
        {isArchived ? (
          <>
            <ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Restore</span>
          </>
        ) : (
          <>
            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Archive</span>
          </>
        )}
      </Button>

      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            className="text-rose-600 hover:text-rose-700 hover:bg-rose-500/10 dark:text-rose-400"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Delete</span>
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete &ldquo;{project.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes the project along with all configured
              monitors, check history, incidents, and notification records. This
              action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete}>
              Delete Project
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
