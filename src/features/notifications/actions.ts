"use server";

import { revalidatePath } from "next/cache";
import { notificationSettingsSchema } from "@/lib/validation/schemas";
import { requireOwnerAction } from "@/server/auth/owner";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import { getAppBaseUrl } from "@/server/env";
import { renderTestEmail } from "@/server/notifications/outbox";
import { sendEmailViaResend } from "@/server/notifications/providers/resend";
import { getNotificationSettings } from "@/server/repositories/pulsewatch-repository";
import { sanitizeErrorMessage } from "@/server/security/sanitize";
import type { ActionResult } from "@/types/domain";

export async function updateNotificationSettingsAction(
  input: unknown
): Promise<ActionResult> {
  try {
    await requireOwnerAction();
    const parsed = notificationSettingsSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: "Please enter valid notification settings.",
        fieldErrors: parsed.error.flatten().fieldErrors,
      };
    }

    const admin = createSupabaseServiceClient();
    const { error } = await admin.from("notification_settings").upsert(
      {
        id: "owner",
        alert_email: parsed.data.alert_email,
        notify_on_incident_open: parsed.data.notify_on_incident_open,
        notify_on_incident_resolved: parsed.data.notify_on_incident_resolved,
        notify_on_deployment_failed: parsed.data.notify_on_deployment_failed,
        notify_on_deployment_succeeded:
          parsed.data.notify_on_deployment_succeeded,
        notify_on_deployment_canceled:
          parsed.data.notify_on_deployment_canceled,
      },
      { onConflict: "id" }
    );

    if (error) {
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    revalidatePath("/settings");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function sendTestEmailAction(
  recipientOverride?: string
): Promise<ActionResult<{ messageId: string | null; recipient: string }>> {
  try {
    await requireOwnerAction();
    const settings = await getNotificationSettings();
    const recipient = (recipientOverride?.trim() || settings.alert_email).trim();

    if (!recipient) {
      return {
        ok: false,
        error: "Configure an alert recipient email before sending a test message.",
      };
    }

    const rendered = renderTestEmail({
      recipient,
      appBaseUrl: getAppBaseUrl(),
    });

    const result = await sendEmailViaResend({
      to: recipient,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
    });

    const admin = createSupabaseServiceClient();
    const { error: saveError } = await admin.from("notification_settings").upsert(
      {
        id: "owner",
        alert_email: recipient,
        notify_on_incident_open: settings.notify_on_incident_open,
        notify_on_incident_resolved: settings.notify_on_incident_resolved,
        last_test_email_at: new Date().toISOString(),
        last_test_email_status: result.ok
          ? "sent"
          : sanitizeErrorMessage(result.error ?? "Delivery failed"),
        last_test_email_message_id: result.messageId,
      },
      { onConflict: "id" }
    );

    revalidatePath("/settings");

    if (saveError) {
      return {
        ok: false,
        error: `Email send ${result.ok ? "succeeded" : "failed"}, but failed to save audit status: ${sanitizeErrorMessage(saveError.message)}`,
      };
    }

    if (!result.ok) {
      return {
        ok: false,
        error: result.error ?? "Failed to send test email via Resend.",
      };
    }

    return {
      ok: true,
      data: {
        messageId: result.messageId,
        recipient,
      },
    };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}
