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
import { Switch } from "@/components/ui/switch";
import {
  createMonitorAction,
  updateMonitorAction,
} from "@/features/monitors/actions";
import {
  MONITORING_DEFAULTS,
  type HttpMethod,
  type MonitorType,
} from "@/lib/constants/monitoring";
import { expectedStatusCodesSchema } from "@/lib/validation/schemas";
import type { MonitorRecord } from "@/types/database";

interface MonitorFormDialogProps {
  mode: "create" | "edit";
  projectId: string;
  monitor?: MonitorRecord;
  trigger: React.ReactNode;
}

export function MonitorFormDialog({
  mode,
  projectId,
  monitor,
  trigger,
}: MonitorFormDialogProps) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [isPending, setIsPending] = React.useState(false);

  const [name, setName] = React.useState(monitor?.name ?? "");
  const [type, setType] = React.useState<MonitorType>(
    monitor?.type ?? "frontend"
  );
  const [targetUrl, setTargetUrl] = React.useState(monitor?.target_url ?? "");
  const [httpMethod, setHttpMethod] = React.useState<HttpMethod>(
    monitor?.http_method ?? "GET"
  );
  const [expectedCodesRaw, setExpectedCodesRaw] = React.useState(
    monitor?.expected_status_codes?.join(", ") ?? ""
  );
  const [expectedBodyText, setExpectedBodyText] = React.useState(
    monitor?.expected_body_text ?? ""
  );
  const [intervalSeconds, setIntervalSeconds] = React.useState(
    String(monitor?.interval_seconds ?? MONITORING_DEFAULTS.INTERVAL_SECONDS)
  );
  const [timeoutMs, setTimeoutMs] = React.useState(
    String(monitor?.timeout_ms ?? MONITORING_DEFAULTS.TIMEOUT_MS)
  );
  const [slowThresholdMs, setSlowThresholdMs] = React.useState(
    String(monitor?.slow_threshold_ms ?? MONITORING_DEFAULTS.SLOW_THRESHOLD_MS)
  );
  const [failureThreshold, setFailureThreshold] = React.useState(
    String(monitor?.failure_threshold ?? MONITORING_DEFAULTS.FAILURE_THRESHOLD)
  );
  const [recoveryThreshold, setRecoveryThreshold] = React.useState(
    String(
      monitor?.recovery_threshold ?? MONITORING_DEFAULTS.RECOVERY_THRESHOLD
    )
  );
  const [isActive, setIsActive] = React.useState(monitor?.is_active ?? true);
  const [isPublic, setIsPublic] = React.useState(monitor?.is_public ?? false);

  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<
    Record<string, string[]>
  >({});

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setName(monitor?.name ?? "");
      setType(monitor?.type ?? "frontend");
      setTargetUrl(monitor?.target_url ?? "");
      setHttpMethod(monitor?.http_method ?? "GET");
      setExpectedCodesRaw(monitor?.expected_status_codes?.join(", ") ?? "");
      setExpectedBodyText(monitor?.expected_body_text ?? "");
      setIntervalSeconds(
        String(
          monitor?.interval_seconds ?? MONITORING_DEFAULTS.INTERVAL_SECONDS
        )
      );
      setTimeoutMs(
        String(monitor?.timeout_ms ?? MONITORING_DEFAULTS.TIMEOUT_MS)
      );
      setSlowThresholdMs(
        String(
          monitor?.slow_threshold_ms ?? MONITORING_DEFAULTS.SLOW_THRESHOLD_MS
        )
      );
      setFailureThreshold(
        String(
          monitor?.failure_threshold ?? MONITORING_DEFAULTS.FAILURE_THRESHOLD
        )
      );
      setRecoveryThreshold(
        String(
          monitor?.recovery_threshold ?? MONITORING_DEFAULTS.RECOVERY_THRESHOLD
        )
      );
      setIsActive(monitor?.is_active ?? true);
      setIsPublic(monitor?.is_public ?? false);
      setErrorMessage(null);
      setFieldErrors({});
    }
    setOpen(nextOpen);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setFieldErrors({});

    const parsedCodes = expectedStatusCodesSchema.safeParse(expectedCodesRaw);
    if (!parsedCodes.success) {
      setFieldErrors({
        expected_status_codes: [
          parsedCodes.error.issues[0]?.message ?? "Invalid status codes",
        ],
      });
      return;
    }

    setIsPending(true);
    const payload = {
      project_id: projectId,
      name,
      type,
      target_url: targetUrl,
      http_method: httpMethod,
      expected_status_codes: parsedCodes.data,
      expected_body_text: expectedBodyText || null,
      interval_seconds: Number(intervalSeconds),
      timeout_ms: Number(timeoutMs),
      slow_threshold_ms: Number(slowThresholdMs),
      failure_threshold: Number(failureThreshold),
      recovery_threshold: Number(recoveryThreshold),
      is_active: isActive,
      is_public: isPublic,
    };

    const result =
      mode === "create"
        ? await createMonitorAction(payload)
        : await updateMonitorAction(monitor!.id, payload);

    setIsPending(false);

    if (!result.ok) {
      setErrorMessage(result.error ?? "Failed to save monitor.");
      setFieldErrors(result.fieldErrors ?? {});
      return;
    }

    toast.success(
      mode === "create"
        ? `Monitor "${result.data?.name}" added.`
        : `Monitor "${result.data?.name}" updated.`
    );
    setOpen(false);
    router.refresh();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {mode === "create" ? "Add Monitor" : "Edit Monitor"}
          </DialogTitle>
          <DialogDescription>
            Configure an independent HTTP endpoint check. All target URLs must
            resolve strictly to public internet addresses.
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

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="monitor-name">Component Name</Label>
              <Input
                id="monitor-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Web Frontend or API Health"
                required
              />
              {fieldErrors.name?.[0] ? (
                <p className="text-xs text-rose-500">{fieldErrors.name[0]}</p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="monitor-type">Monitor Type</Label>
              <Select
                value={type}
                onValueChange={(v) => setType(v as MonitorType)}
              >
                <SelectTrigger id="monitor-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="frontend">Frontend</SelectItem>
                  <SelectItem value="backend">Backend API</SelectItem>
                  <SelectItem value="health">Health Endpoint</SelectItem>
                  <SelectItem value="custom">Custom Endpoint</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="monitor-url">Target URL</Label>
            <Input
              id="monitor-url"
              type="url"
              value={targetUrl}
              onChange={(e) => setTargetUrl(e.target.value)}
              placeholder="https://api.example.com/health"
              className="font-mono text-xs"
              required
            />
            <p className="text-xs text-muted-foreground">
              HTTPS or HTTP public hosts only. Localhost, private ranges, and
              embedded credentials are blocked.
            </p>
            {fieldErrors.target_url?.[0] ? (
              <p className="text-xs text-rose-500">
                {fieldErrors.target_url[0]}
              </p>
            ) : null}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="monitor-method">HTTP Method</Label>
              <Select
                value={httpMethod}
                onValueChange={(v) => setHttpMethod(v as HttpMethod)}
              >
                <SelectTrigger id="monitor-method">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="GET">GET (Recommended)</SelectItem>
                  <SelectItem value="HEAD">HEAD</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="monitor-codes">
                Expected Status Codes (Optional)
              </Label>
              <Input
                id="monitor-codes"
                value={expectedCodesRaw}
                onChange={(e) => setExpectedCodesRaw(e.target.value)}
                placeholder="Blank = any 2xx (or e.g. 200, 204)"
                className="font-mono text-xs"
              />
              {fieldErrors.expected_status_codes?.[0] ? (
                <p className="text-xs text-rose-500">
                  {fieldErrors.expected_status_codes[0]}
                </p>
              ) : null}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="monitor-body">
              Expected Response Body or JSON (Optional, GET only)
            </Label>
            <Input
              id="monitor-body"
              value={expectedBodyText}
              onChange={(e) => setExpectedBodyText(e.target.value)}
              placeholder='e.g. "status":"UP" or full health JSON payload'
              className="font-mono text-xs"
              disabled={httpMethod === "HEAD"}
            />
            <p className="text-[11px] text-muted-foreground">
              Matches exact substring or JSON structure within the first 64 KiB
              (dynamic timestamp/uptime keys and whitespace are tolerated).
            </p>
            {fieldErrors.expected_body_text?.[0] ? (
              <p className="text-xs text-rose-500">
                {fieldErrors.expected_body_text[0]}
              </p>
            ) : null}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="monitor-interval" className="text-xs">
                Interval (sec)
              </Label>
              <Input
                id="monitor-interval"
                type="number"
                min={60}
                max={3600}
                value={intervalSeconds}
                onChange={(e) => setIntervalSeconds(e.target.value)}
                className="font-mono text-xs tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="monitor-timeout" className="text-xs">
                Timeout (ms)
              </Label>
              <Input
                id="monitor-timeout"
                type="number"
                min={1000}
                max={20000}
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(e.target.value)}
                className="font-mono text-xs tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="monitor-slow" className="text-xs">
                Slow Threshold (ms)
              </Label>
              <Input
                id="monitor-slow"
                type="number"
                min={100}
                max={20000}
                value={slowThresholdMs}
                onChange={(e) => setSlowThresholdMs(e.target.value)}
                className="font-mono text-xs tabular-nums"
              />
              {fieldErrors.slow_threshold_ms?.[0] ? (
                <p className="text-xs text-rose-500">
                  {fieldErrors.slow_threshold_ms[0]}
                </p>
              ) : null}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="monitor-fail-threshold" className="text-xs">
                Failures to Confirm Down
              </Label>
              <Input
                id="monitor-fail-threshold"
                type="number"
                min={1}
                max={10}
                value={failureThreshold}
                onChange={(e) => setFailureThreshold(e.target.value)}
                className="font-mono text-xs tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="monitor-recovery-threshold" className="text-xs">
                Successes to Confirm Recovery
              </Label>
              <Input
                id="monitor-recovery-threshold"
                type="number"
                min={1}
                max={10}
                value={recoveryThreshold}
                onChange={(e) => setRecoveryThreshold(e.target.value)}
                className="font-mono text-xs tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div className="flex items-center justify-between rounded-lg border border-border bg-background/60 px-3.5 py-2.5">
              <div className="pr-2">
                <Label htmlFor="monitor-active" className="text-xs font-medium">
                  Active Monitoring
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Run on scheduled intervals
                </p>
              </div>
              <Switch
                id="monitor-active"
                checked={isActive}
                onCheckedChange={setIsActive}
              />
            </div>

            <div className="flex items-center justify-between rounded-lg border border-border bg-background/60 px-3.5 py-2.5">
              <div className="pr-2">
                <Label htmlFor="monitor-public" className="text-xs font-medium">
                  Publish Component
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Include in public API (no URL)
                </p>
              </div>
              <Switch
                id="monitor-public"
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
                ? "Validating & Saving..."
                : mode === "create"
                  ? "Add Monitor"
                  : "Save Monitor"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
