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
        className="console-panel rounded-xl p-6 space-y-5"
      >
        <div>
          <h2 className="font-display text-base font-semibold text-foreground">
            Email Alert Preferences
          </h2>
          <p className="text-xs text-muted-foreground mt-1">
            PulseWatch sends one alert when an outage is confirmed and one when
            recovery is confirmed.
          </p>
        </div>

        {!resendConfigured ? (
          <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
            Resend credentials (<code className="font-mono">RESEND_API_KEY</code>{" "}
            and <code className="font-mono">ALERT_FROM_EMAIL</code>) are not
            configured on the server. Incidents will still be recorded and
            queued in the outbox, and real email delivery will activate once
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

        <div className="space-y-3 max-w-xl">
          <div className="flex items-center justify-between rounded-lg border border-border bg-background/60 px-4 py-3.5 transition-colors hover:border-primary/30">
            <div className="pr-4">
              <Label htmlFor="notify-open" className="text-sm font-medium">
                Confirmed Outage Alerts
              </Label>
              <p className="text-xs text-muted-foreground mt-0.5">
                Email when consecutive failures reach a monitor&apos;s down
                threshold.
              </p>
            </div>
            <Switch
              id="notify-open"
              checked={notifyOpen}
              onCheckedChange={setNotifyOpen}
            />
          </div>

          <div className="flex items-center justify-between rounded-lg border border-border bg-background/60 px-4 py-3.5 transition-colors hover:border-primary/30">
            <div className="pr-4">
              <Label htmlFor="notify-resolved" className="text-sm font-medium">
                Confirmed Recovery Alerts
              </Label>
              <p className="text-xs text-muted-foreground mt-0.5">
                Email once consecutive successes confirm an open incident has
                recovered.
              </p>
            </div>
            <Switch
              id="notify-resolved"
              checked={notifyResolved}
              onCheckedChange={setNotifyResolved}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2">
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
            <Mail className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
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
