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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createDeploymentIntegrationAction } from "@/features/deployments/actions";
import type {
  DeploymentEnvironment,
  DeploymentProvider,
} from "@/lib/constants/monitoring";

interface IntegrationFormDialogProps {
  projects: Array<{ id: string; name: string; slug: string }>;
  defaultProjectId?: string;
  trigger: React.ReactNode;
}

export function IntegrationFormDialog({
  projects,
  defaultProjectId,
  trigger,
}: IntegrationFormDialogProps) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [isPending, setIsPending] = React.useState(false);
  const [projectId, setProjectId] = React.useState(
    defaultProjectId ?? projects[0]?.id ?? ""
  );
  const [provider, setProvider] = React.useState<DeploymentProvider>("vercel");
  const [providerProjectId, setProviderProjectId] = React.useState("");
  const [providerProjectName, setProviderProjectName] = React.useState("");
  const [displayLabel, setDisplayLabel] = React.useState("");
  const [defaultEnv, setDefaultEnv] =
    React.useState<DeploymentEnvironment>("production");
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<
    Record<string, string[]>
  >({});

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setProjectId(defaultProjectId ?? projects[0]?.id ?? "");
      setProvider("vercel");
      setProviderProjectId("");
      setProviderProjectName("");
      setDisplayLabel("");
      setDefaultEnv("production");
      setErrorMessage(null);
      setFieldErrors({});
    }
    setOpen(nextOpen);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsPending(true);
    setErrorMessage(null);
    setFieldErrors({});

    const res = await createDeploymentIntegrationAction({
      project_id: projectId,
      provider,
      provider_project_id: providerProjectId,
      provider_project_name: providerProjectName,
      display_label: displayLabel,
      default_environment: defaultEnv,
      is_active: true,
    });

    setIsPending(false);

    if (!res.ok) {
      setErrorMessage(res.error ?? "Failed to connect integration.");
      setFieldErrors(res.fieldErrors ?? {});
      return;
    }

    toast.success(`Connected ${provider === "vercel" ? "Vercel" : "Render"} integration "${res.data?.display_label}".`);
    setOpen(false);
    router.refresh();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Connect Deployment Integration</DialogTitle>
          <DialogDescription>
            Associate a Vercel project or Render service with a PulseWatch
            project to organize deployment metadata alongside uptime monitors.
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

          {!defaultProjectId ? (
            <div className="space-y-1.5">
              <Label htmlFor="integration-project">PulseWatch Project</Label>
              <Select value={projectId} onValueChange={setProjectId}>
                <SelectTrigger id="integration-project">
                  <SelectValue placeholder="Select a project" />
                </SelectTrigger>
                <SelectContent>
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name} ({p.slug})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {fieldErrors.project_id?.[0] ? (
                <p className="text-xs text-rose-500">
                  {fieldErrors.project_id[0]}
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="integration-provider">Hosting Provider</Label>
              <Select
                value={provider}
                onValueChange={(v) => setProvider(v as DeploymentProvider)}
              >
                <SelectTrigger id="integration-provider">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="vercel">Vercel (Frontend / Full-stack)</SelectItem>
                  <SelectItem value="render">Render (Backend / API)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="integration-env">Default Environment</Label>
              <Select
                value={defaultEnv}
                onValueChange={(v) => setDefaultEnv(v as DeploymentEnvironment)}
              >
                <SelectTrigger id="integration-env">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="production">Production</SelectItem>
                  <SelectItem value="staging">Staging</SelectItem>
                  <SelectItem value="preview">Preview</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="integration-label">Component Label</Label>
            <Input
              id="integration-label"
              value={displayLabel}
              onChange={(e) => setDisplayLabel(e.target.value)}
              placeholder={
                provider === "vercel"
                  ? "e.g. Web Frontend"
                  : "e.g. Core API Service"
              }
              required
            />
            {fieldErrors.display_label?.[0] ? (
              <p className="text-xs text-rose-500">
                {fieldErrors.display_label[0]}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="integration-external-id">
              {provider === "vercel" ? "Vercel Project ID" : "Render Service ID"}
            </Label>
            <Input
              id="integration-external-id"
              value={providerProjectId}
              onChange={(e) => setProviderProjectId(e.target.value)}
              placeholder={
                provider === "vercel" ? "prj_xxxxxxxxxxxx" : "srv-xxxxxxxxxxxx"
              }
              className="font-mono text-xs"
              required
            />
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              {provider === "vercel"
                ? "Found in Vercel Project Settings -> General -> Project ID (starts with prj_)."
                : "Found in your Render Service URL or Settings -> Service ID (starts with srv-)."}
            </p>
            {fieldErrors.provider_project_id?.[0] ? (
              <p className="text-xs text-rose-500">
                {fieldErrors.provider_project_id[0]}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="integration-external-name">
              Provider Project / Service Name (Optional)
            </Label>
            <Input
              id="integration-external-name"
              value={providerProjectName}
              onChange={(e) => setProviderProjectName(e.target.value)}
              placeholder={
                provider === "vercel" ? "my-frontend-app" : "my-backend-api"
              }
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
            <Button type="submit" disabled={isPending || !projectId}>
              {isPending ? "Connecting..." : "Connect Integration"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
