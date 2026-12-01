"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Mail, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { LocalTimestamp } from "@/components/shared/local-timestamp";
import {
  sendTestEmailAction,
  updateNotificationSettingsAction,
} from "@/features/notifications/actions";
import type { NotificationSettingsRecord } from "@/types/database";

interface SettingsFormProps {
  settings: NotificationSettingsRecord;
  resendConfigured: boolean;
}

export function SettingsForm({
  settings,
  resendConfigured,
}: SettingsFormProps) {
  const router = useRouter();
  const [alertEmail, setAlertEmail] = React.useState(settings.alert_email);
  const [notifyOpen, setNotifyOpen] = React.useState(
    settings.notify_on_incident_open
  );
  const [notifyResolved, setNotifyResolved] = React.useState(
    settings.notify_on_incident_resolved
  );
  const [notifyDeployFailed, setNotifyDeployFailed] = React.useState(
    settings.notify_on_deployment_failed ?? true
  );
  const [notifyDeploySucceeded, setNotifyDeploySucceeded] = React.useState(
    settings.notify_on_deployment_succeeded ?? false
  );
  const [notifyDeployCanceled, setNotifyDeployCanceled] = React.useState(
    settings.notify_on_deployment_canceled ?? false
  );
  const [saving, setSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);

    const res = await updateNotificationSettingsAction({
      alert_email: alertEmail,
      notify_on_incident_open: notifyOpen,
      notify_on_incident_resolved: notifyResolved,
      notify_on_deployment_failed: notifyDeployFailed,
      notify_on_deployment_succeeded: notifyDeploySucceeded,
      notify_on_deployment_canceled: notifyDeployCanceled,
    });

    setSaving(false);
    if (!res.ok) {
      setError(res.error ?? "Failed to update settings.");
      return;
    }

    toast.success("Notification settings saved.");
    router.refresh();
  };

  const handleSendTest = async () => {
    setTesting(true);
    setError(null);

    const res = await sendTestEmailAction(alertEmail);
    setTesting(false);

    if (!res.ok) {
      setError(res.error ?? "Failed to send test email.");
      toast.error(res.error ?? "Test email failed.");
      router.refresh();
      return;
    }

    toast.success(
      `Test email sent to ${res.data?.recipient}${
        res.data?.messageId ? ` (ID: ${res.data.messageId})` : ""
      }.`
    );
    router.refresh();
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleSave}
        className="console-panel rounded-xl p-6 space-y-6"
      >
        <div>
          <h2 className="font-display text-base font-semibold text-foreground">
            Email Alert Preferences
          </h2>
          <p className="text-xs text-muted-foreground mt-1">
            PulseWatch delivers transactional alerts via Resend with durable
            outbox retries and idempotency keys.
          </p>
        </div>

        {!resendConfigured ? (
          <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
            Resend credentials (<code className="font-mono">RESEND_API_KEY</code>{" "}
            and <code className="font-mono">ALERT_FROM_EMAIL</code>) are not
            configured on the server. Incidents and deployment events will still
            be queued in the outbox, and live email delivery will activate once
            those variables are set.
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-400"
          >
            {error}
          </div>
        ) : null}

        <div className="space-y-1.5 max-w-md">
          <Label htmlFor="alert-email">Alert Recipient Email</Label>
          <Input
            id="alert-email"
            type="email"
            value={alertEmail}
            onChange={(e) => setAlertEmail(e.target.value)}
            placeholder="owner@example.com"
            required
          />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 pt-1">
          <div className="space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Availability Incidents
            </p>
            <div className="divide-y divide-border border-y border-border">
              <div className="flex items-center justify-between py-3.5">
                <div className="pr-4">
                  <Label htmlFor="notify-open" className="text-sm font-medium">
                    Confirmed Outage Alerts
                  </Label>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Email when consecutive failures reach a monitor&apos;s down
                    threshold (suppressed during maintenance windows).
                  </p>
                </div>
                <Switch
                  id="notify-open"
                  checked={notifyOpen}
                  onCheckedChange={setNotifyOpen}
                />
              </div>

              <div className="flex items-center justify-between py-3.5">
                <div className="pr-4">
                  <Label
                    htmlFor="notify-resolved"
                    className="text-sm font-medium"
                  >
                    Confirmed Recovery Alerts
                  </Label>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Email once consecutive successes confirm an open incident
                    has recovered.
                  </p>
                </div>
                <Switch
                  id="notify-resolved"
                  checked={notifyResolved}
                  onCheckedChange={setNotifyResolved}
                />
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Production Deployment Alerts
            </p>
            <div className="divide-y divide-border border-y border-border">
              <div className="flex items-center justify-between py-3.5">
                <div className="pr-4">
                  <Label
                    htmlFor="notify-deploy-failed"
                    className="text-sm font-medium"
                  >
                    Failed Production Deployments
                  </Label>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Recommended — alert when a Vercel or Render production
                    release fails.
                  </p>
                </div>
                <Switch
                  id="notify-deploy-failed"
                  checked={notifyDeployFailed}
                  onCheckedChange={setNotifyDeployFailed}
                />
              </div>

              <div className="flex items-center justify-between py-3.5">
                <div className="pr-4">
                  <Label
                    htmlFor="notify-deploy-succeeded"
                    className="text-sm font-medium"
                  >
                    Successful Production Deployments
                  </Label>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Optional — notify whenever a production deployment goes
                    live.
                  </p>
                </div>
                <Switch
                  id="notify-deploy-succeeded"
                  checked={notifyDeploySucceeded}
                  onCheckedChange={setNotifyDeploySucceeded}
                />
              </div>

              <div className="flex items-center justify-between py-3.5">
                <div className="pr-4">
                  <Label
                    htmlFor="notify-deploy-canceled"
                    className="text-sm font-medium"
                  >
                    Canceled Production Deployments
                  </Label>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Optional — alert if a production build or release is
                    canceled.
                  </p>
                </div>
                <Switch
                  id="notify-deploy-canceled"
                  checked={notifyDeployCanceled}
                  onCheckedChange={setNotifyDeployCanceled}
                />
              </div>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button type="submit" disabled={saving}>
            {saving ? "Saving..." : "Save Preferences"}
          </Button>

          <Button
            type="button"
            variant="outline"
            onClick={handleSendTest}
            disabled={testing || !alertEmail.trim()}
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{testing ? "Sending Test..." : "Send Test Email"}</span>
          </Button>
        </div>

        {settings.last_test_email_at ? (
          <div className="border-t border-border pt-4 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Mail
              className="h-3.5 w-3.5 text-muted-foreground"
              aria-hidden="true"
            />
            <span>Last test email:</span>
            <LocalTimestamp
              iso={settings.last_test_email_at}
              mode="full"
              className="font-mono text-foreground"
            />
            <span aria-hidden="true">·</span>
            <span className="font-mono">{settings.last_test_email_status}</span>
            {settings.last_test_email_message_id ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono">
                  ID: {settings.last_test_email_message_id}
                </span>
              </>
            ) : null}
          </div>
        ) : null}
      </form>
    </div>
  );
}
