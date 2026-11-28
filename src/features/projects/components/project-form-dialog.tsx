"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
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
import { Switch } from "@/components/ui/switch";
import {
  createProjectAction,
  updateProjectAction,
} from "@/features/projects/actions";
import { slugifyProjectName } from "@/lib/validation/schemas";
import type { ProjectRecord } from "@/types/database";

interface ProjectFormDialogProps {
  mode: "create" | "edit";
  project?: ProjectRecord;
  trigger: React.ReactNode;
}

export function ProjectFormDialog({
  mode,
  project,
  trigger,
}: ProjectFormDialogProps) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [isPending, setIsPending] = React.useState(false);
  const [name, setName] = React.useState(project?.name ?? "");
  const [slug, setSlug] = React.useState(project?.slug ?? "");
  const [slugTouched, setSlugTouched] = React.useState(mode === "edit");
  const [description, setDescription] = React.useState(
    project?.description ?? ""
  );
  const [isPublic, setIsPublic] = React.useState(project?.is_public ?? false);
  const [sortOrder, setSortOrder] = React.useState(
    String(project?.sort_order ?? 0)
  );
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<
    Record<string, string[]>
  >({});

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setName(project?.name ?? "");
      setSlug(project?.slug ?? "");
      setSlugTouched(mode === "edit");
      setDescription(project?.description ?? "");
      setIsPublic(project?.is_public ?? false);
      setSortOrder(String(project?.sort_order ?? 0));
      setErrorMessage(null);
      setFieldErrors({});
    }
    setOpen(nextOpen);
  };

  const handleNameChange = (value: string) => {
    setName(value);
    if (!slugTouched) {
      setSlug(slugifyProjectName(value));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsPending(true);
    setErrorMessage(null);
    setFieldErrors({});

    const payload = {
      name,
      slug,
      description,
      is_public: isPublic,
      sort_order: Number(sortOrder) || 0,
    };

    const result =
      mode === "create"
        ? await createProjectAction(payload)
        : await updateProjectAction(project!.id, payload);

    setIsPending(false);

    if (!result.ok) {
      setErrorMessage(result.error ?? "Failed to save project.");
      setFieldErrors(result.fieldErrors ?? {});
      return;
    }

    toast.success(
      mode === "create"
        ? `Project "${result.data?.name}" created.`
        : `Project "${result.data?.name}" updated.`
    );
    setOpen(false);
    router.refresh();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {mode === "create" ? "Add Project" : "Edit Project"}
          </DialogTitle>
          <DialogDescription>
            Group frontend, backend, and health monitors under one deployed
            application. Projects remain private unless explicitly published.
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
            <Label htmlFor="project-name">Project Name</Label>
            <Input
              id="project-name"
              value={name}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder="e.g. ForgeLAB"
              required
            />
            {fieldErrors.name?.[0] ? (
              <p className="text-xs text-rose-500">{fieldErrors.name[0]}</p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="project-slug">URL Slug</Label>
            <Input
              id="project-slug"
              value={slug}
              onChange={(e) => {
                setSlugTouched(true);
                setSlug(e.target.value.toLowerCase());
              }}
              placeholder="e.g. forgelab"
              className="font-mono text-xs"
              required
            />
            <p className="text-xs text-muted-foreground">
              Used for routing and public status API references.
            </p>
            {fieldErrors.slug?.[0] ? (
              <p className="text-xs text-rose-500">{fieldErrors.slug[0]}</p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="project-description">Description (Optional)</Label>
            <Input
              id="project-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Short description of this deployed application"
            />
            {fieldErrors.description?.[0] ? (
              <p className="text-xs text-rose-500">
                {fieldErrors.description[0]}
              </p>
            ) : null}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <div className="space-y-1.5">
              <Label htmlFor="project-sort">Display Order</Label>
              <Input
                id="project-sort"
                type="number"
                min={0}
                max={9999}
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
                className="font-mono text-xs tabular-nums"
              />
            </div>

            <div className="flex items-center justify-between rounded-lg border border-border bg-background/60 px-3.5 py-2.5">
              <div className="pr-3">
                <Label htmlFor="project-public" className="text-xs font-medium">
                  Publish in Public API
                </Label>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Exposes sanitized status only
                </p>
              </div>
              <Switch
                id="project-public"
                checked={isPublic}
                onCheckedChange={setIsPublic}
              />
            </div>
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
              {isPending
                ? "Saving..."
                : mode === "create"
                  ? "Create Project"
                  : "Save Changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
