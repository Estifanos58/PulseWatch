import "server-only";
import { Resend } from "resend";
import { getResendConfig } from "@/server/env";
import { sanitizeErrorMessage } from "@/server/security/sanitize";

export interface EmailSendRequest {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey?: string;
}

export interface EmailSendResult {
  ok: boolean;
  messageId: string | null;
  error: string | null;
  retryable: boolean;
}

/**
 * Sends transactional alert emails via Resend.
 * Never simulates success when RESEND_API_KEY or ALERT_FROM_EMAIL are absent.
 */
export async function sendEmailViaResend(
  request: EmailSendRequest
): Promise<EmailSendResult> {
  const config = getResendConfig();
  if (!config) {
    return {
      ok: false,
      messageId: null,
      error:
        "Resend is not configured. Set RESEND_API_KEY and ALERT_FROM_EMAIL on the server.",
      retryable: true,
    };
  }

  try {
    const resend = new Resend(config.apiKey);
    const response = await resend.emails.send(
      {
        from: config.fromEmail,
        to: [request.to],
        subject: request.subject,
        html: request.html,
        text: request.text,
      },
      request.idempotencyKey
        ? { idempotencyKey: request.idempotencyKey }
        : undefined
    );

    if (response.error) {
      const statusCode =
        "statusCode" in response.error &&
        typeof response.error.statusCode === "number"
          ? response.error.statusCode
          : 500;
      const retryable = statusCode === 429 || statusCode >= 500;
      return {
        ok: false,
        messageId: null,
        error: sanitizeErrorMessage(response.error.message),
        retryable,
      };
    }

    return {
      ok: true,
      messageId: response.data?.id ?? null,
      error: null,
      retryable: false,
    };
  } catch (err) {
    return {
      ok: false,
      messageId: null,
      error: sanitizeErrorMessage(err),
      retryable: true,
    };
  }
}
