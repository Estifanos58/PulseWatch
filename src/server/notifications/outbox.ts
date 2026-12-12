import type { NotificationEventType } from "@/lib/constants/monitoring";
import {
  formatIncidentDuration,
  formatLatency,
  formatUtcTimestamp,
} from "@/lib/formatting";

/**
 * Deterministic idempotency key preventing duplicate alerts for the same incident transition.
 */
export function buildNotificationIdempotencyKey(
  eventType: NotificationEventType,
  incidentId: string
): string {
  return `${eventType}:${incidentId}`;
}

/**
 * Exponential backoff schedule for retryable email delivery failures:
 * Attempt 1 -> 1 min, Attempt 2 -> 4 min, Attempt 3 -> 15 min, Attempt 4 -> 30 min.
 */
export function computeRetryBackoffMs(attemptCount: number): number {
  const scheduleMinutes = [1, 4, 15, 30, 60];
  const index = Math.min(
    Math.max(0, attemptCount - 1),
    scheduleMinutes.length - 1
  );
  return scheduleMinutes[index] * 60 * 1000;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export interface IncidentEmailPayload {
  incidentId: string;
  projectName: string;
  monitorName: string;
  monitorType: string;
  safeTargetLabel: string;
  reasonCode: string;
  summary: string;
  consecutiveFailures?: number;
  startedAt: string;
  detectedAt: string;
  resolvedAt?: string | null;
  latestResponseTimeMs?: number | null;
  currentStatus?: string;
  appBaseUrl: string;
}

export function renderIncidentOpenedEmail(
  data: IncidentEmailPayload
): RenderedEmail {
  const incidentUrl = `${data.appBaseUrl.replace(/\/+$/, "")}/incidents/${data.incidentId}`;
  const subject = `[PulseWatch DOWN] ${data.projectName} — ${data.monitorName}`;

  const text = [
    `PulseWatch Confirmed Outage`,
    ``,
    `Project: ${data.projectName}`,
    `Component: ${data.monitorName} (${data.monitorType})`,
    `State: DOWN`,
    `Target: ${data.safeTargetLabel}`,
    `Failure Category: ${data.reasonCode}`,
    `Summary: ${data.summary}`,
    `Consecutive Failures: ${data.consecutiveFailures ?? "Confirmed threshold"}`,
    `Outage Started: ${formatUtcTimestamp(data.startedAt)}`,
    `Confirmed At: ${formatUtcTimestamp(data.detectedAt)}`,
    ``,
    `Inspect Incident: ${incidentUrl}`,
  ].join("\n");

  const html = `
  <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background:#0F172A; color:#F8FAFC; padding:32px;">
    <div style="max-width:580px; margin:0 auto; background:#1E293B; border:1px solid #334155; border-radius:10px; overflow:hidden;">
      <div style="padding:20px 24px; border-bottom:1px solid #334155; background:#450A0A;">
        <p style="margin:0; font-size:12px; letter-spacing:0.06em; text-transform:uppercase; color:#FCA5A5; font-weight:600;">Confirmed Outage</p>
        <h1 style="margin:6px 0 0; font-size:20px; color:#FFFFFF;">${escapeHtml(data.projectName)} — ${escapeHtml(data.monitorName)}</h1>
      </div>
      <div style="padding:24px; font-size:14px; line-height:1.6; color:#E2E8F0;">
        <table style="width:100%; border-collapse:collapse;">
          <tr><td style="padding:6px 0; color:#94A3B8;">Component</td><td style="padding:6px 0; text-align:right; font-weight:600;">${escapeHtml(data.monitorName)} (${escapeHtml(data.monitorType)})</td></tr>
          <tr><td style="padding:6px 0; color:#94A3B8;">Target</td><td style="padding:6px 0; text-align:right; font-family:monospace;">${escapeHtml(data.safeTargetLabel)}</td></tr>
          <tr><td style="padding:6px 0; color:#94A3B8;">Failure Category</td><td style="padding:6px 0; text-align:right; font-family:monospace;">${escapeHtml(data.reasonCode)}</td></tr>
          <tr><td style="padding:6px 0; color:#94A3B8;">Consecutive Failures</td><td style="padding:6px 0; text-align:right; font-family:monospace;">${escapeHtml(String(data.consecutiveFailures ?? "Confirmed"))}</td></tr>
          <tr><td style="padding:6px 0; color:#94A3B8;">First Failure (UTC)</td><td style="padding:6px 0; text-align:right; font-family:monospace;">${escapeHtml(formatUtcTimestamp(data.startedAt))}</td></tr>
          <tr><td style="padding:6px 0; color:#94A3B8;">Confirmed (UTC)</td><td style="padding:6px 0; text-align:right; font-family:monospace;">${escapeHtml(formatUtcTimestamp(data.detectedAt))}</td></tr>
        </table>
        <div style="margin-top:16px; padding:12px 14px; background:#0F172A; border:1px solid #334155; border-radius:6px; font-size:13px; color:#CBD5E1;">
          ${escapeHtml(data.summary)}
        </div>
        <div style="margin-top:24px;">
          <a href="${escapeHtml(incidentUrl)}" style="display:inline-block; background:#2563EB; color:#FFFFFF; text-decoration:none; padding:10px 18px; border-radius:6px; font-weight:600; font-size:13px;">Open Incident Details</a>
        </div>
      </div>
    </div>
  </div>`;

  return { subject, html, text };
}

export function renderIncidentResolvedEmail(
  data: IncidentEmailPayload
): RenderedEmail {
  const incidentsUrl = `${data.appBaseUrl.replace(/\/+$/, "")}/incidents/${data.incidentId}`;
  const resolvedAt = data.resolvedAt ?? new Date().toISOString();
  const duration = formatIncidentDuration(data.startedAt, resolvedAt);
  const subject = `[PulseWatch RECOVERED] ${data.projectName} — ${data.monitorName}`;

  const text = [
    `PulseWatch Confirmed Recovery`,
    ``,
    `Project: ${data.projectName}`,
    `Component: ${data.monitorName} (${data.monitorType})`,
    `Current State: ${(data.currentStatus ?? "operational").toUpperCase()}`,
    `Recovered At: ${formatUtcTimestamp(resolvedAt)}`,
    `Incident Duration: ${duration}`,
    `Latest Response Time: ${formatLatency(data.latestResponseTimeMs)}`,
    ``,
    `View Incident History: ${incidentsUrl}`,
  ].join("\n");

  const html = `
  <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background:#0F172A; color:#F8FAFC; padding:32px;">
    <div style="max-width:580px; margin:0 auto; background:#1E293B; border:1px solid #334155; border-radius:10px; overflow:hidden;">
      <div style="padding:20px 24px; border-bottom:1px solid #334155; background:#052E16;">
        <p style="margin:0; font-size:12px; letter-spacing:0.06em; text-transform:uppercase; color:#86EFAC; font-weight:600;">Service Recovered</p>
        <h1 style="margin:6px 0 0; font-size:20px; color:#FFFFFF;">${escapeHtml(data.projectName)} — ${escapeHtml(data.monitorName)}</h1>
      </div>
      <div style="padding:24px; font-size:14px; line-height:1.6; color:#E2E8F0;">
        <table style="width:100%; border-collapse:collapse;">
          <tr><td style="padding:6px 0; color:#94A3B8;">Current State</td><td style="padding:6px 0; text-align:right; font-weight:600; text-transform:capitalize;">${escapeHtml(data.currentStatus ?? "operational")}</td></tr>
          <tr><td style="padding:6px 0; color:#94A3B8;">Recovered At (UTC)</td><td style="padding:6px 0; text-align:right; font-family:monospace;">${escapeHtml(formatUtcTimestamp(resolvedAt))}</td></tr>
          <tr><td style="padding:6px 0; color:#94A3B8;">Total Duration</td><td style="padding:6px 0; text-align:right; font-family:monospace;">${escapeHtml(duration)}</td></tr>
          <tr><td style="padding:6px 0; color:#94A3B8;">Latest Latency</td><td style="padding:6px 0; text-align:right; font-family:monospace;">${escapeHtml(formatLatency(data.latestResponseTimeMs))}</td></tr>
        </table>
        <div style="margin-top:24px;">
          <a href="${escapeHtml(incidentsUrl)}" style="display:inline-block; background:#16A34A; color:#FFFFFF; text-decoration:none; padding:10px 18px; border-radius:6px; font-weight:600; font-size:13px;">View Incident Summary</a>
        </div>
      </div>
    </div>
  </div>`;

  return { subject, html, text };
}

export function renderTestEmail(params: {
  recipient: string;
  appBaseUrl: string;
}): RenderedEmail {
  const sentAt = formatUtcTimestamp(new Date().toISOString());
  const dashboardUrl = `${params.appBaseUrl.replace(/\/+$/, "")}/settings`;
  const subject = "[PulseWatch] Test alert delivery verification";

  const text = [
    `PulseWatch Email Delivery Verification`,
    ``,
    `This is a live test message requested from your PulseWatch settings page.`,
    `No incident was created.`,
    ``,
    `Recipient: ${params.recipient}`,
    `Sent At (UTC): ${sentAt}`,
    `Settings: ${dashboardUrl}`,
  ].join("\n");

  const html = `
  <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background:#0F172A; color:#F8FAFC; padding:32px;">
    <div style="max-width:560px; margin:0 auto; background:#1E293B; border:1px solid #334155; border-radius:10px; padding:24px;">
      <p style="margin:0; font-size:12px; letter-spacing:0.06em; text-transform:uppercase; color:#93C5FD; font-weight:600;">Delivery Verification</p>
      <h1 style="margin:8px 0 12px; font-size:20px; color:#FFFFFF;">PulseWatch email alerts are working</h1>
      <p style="margin:0 0 16px; font-size:14px; color:#CBD5E1; line-height:1.6;">
        This test email was sent directly through Resend from your PulseWatch settings page. No incident record was created.
      </p>
      <p style="margin:0; font-size:12px; color:#94A3B8; font-family:monospace;">Sent UTC: ${escapeHtml(sentAt)}</p>
    </div>
  </div>`;

  return { subject, html, text };
}

export interface DeploymentEmailPayload {
  deploymentId: string;
  projectId: string;
  projectName: string;
  integrationLabel: string;
  provider: string;
  environment: string;
  status: string;
  externalDeploymentId: string;
  branch?: string | null;
  commitSha?: string | null;
  commitMessage?: string | null;
  deploymentUrl?: string | null;
  inspectorUrl?: string | null;
  eventTimestamp: string;
  appBaseUrl: string;
}

export function renderDeploymentNotificationEmail(
  eventType: "deployment_failed" | "deployment_succeeded" | "deployment_canceled",
  data: DeploymentEmailPayload
): RenderedEmail {
  const baseUrl = data.appBaseUrl.replace(/\/+$/, "");
  const deploymentsUrl = `${baseUrl}/deployments`;
  const projectUrl = `${baseUrl}/projects/${data.projectId}`;
  const providerLabel = data.provider === "vercel" ? "Vercel" : "Render";
  const shortSha = data.commitSha ? data.commitSha.slice(0, 8) : null;

  const isFailed = eventType === "deployment_failed";
  const isCanceled = eventType === "deployment_canceled";

  const statusTag = isFailed
    ? "DEPLOY FAILED"
    : isCanceled
      ? "DEPLOY CANCELED"
      : "DEPLOY LIVE";

  const headerBg = isFailed ? "#450A0A" : isCanceled ? "#422006" : "#052E16";
  const headerAccent = isFailed
    ? "#FCA5A5"
    : isCanceled
      ? "#FDE047"
      : "#86EFAC";
  const headerKicker = isFailed
    ? "Deployment Failed"
    : isCanceled
      ? "Deployment Canceled"
      : "Deployment Ready";

  const subject = `[PulseWatch ${statusTag}] ${data.projectName} (${providerLabel} · ${data.environment})`;

  const textLines = [
    `PulseWatch ${headerKicker}`,
    ``,
    `Project: ${data.projectName}`,
    `Integration: ${data.integrationLabel} (${providerLabel})`,
    `Environment: ${data.environment}`,
    `Status: ${data.status.toUpperCase()}`,
    `Deployment ID: ${data.externalDeploymentId}`,
    data.branch ? `Branch: ${data.branch}` : null,
    shortSha ? `Commit: ${shortSha}` : null,
    data.commitMessage ? `Message: ${data.commitMessage}` : null,
    `Timestamp (UTC): ${formatUtcTimestamp(data.eventTimestamp)}`,
    data.deploymentUrl ? `Deployment URL: ${data.deploymentUrl}` : null,
    data.inspectorUrl ? `Provider Logs: ${data.inspectorUrl}` : null,
    ``,
    `Project Overview: ${projectUrl}`,
    `All Deployments: ${deploymentsUrl}`,
  ].filter((line): line is string => line !== null);

  const html = `
  <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background:#0F172A; color:#F8FAFC; padding:32px;">
    <div style="max-width:580px; margin:0 auto; background:#1E293B; border:1px solid #334155; border-radius:10px; overflow:hidden;">
      <div style="padding:20px 24px; border-bottom:1px solid #334155; background:${headerBg};">
        <p style="margin:0; font-size:12px; letter-spacing:0.06em; text-transform:uppercase; color:${headerAccent}; font-weight:600;">${escapeHtml(headerKicker)}</p>
        <h1 style="margin:6px 0 0; font-size:20px; color:#FFFFFF;">${escapeHtml(data.projectName)} — ${escapeHtml(data.integrationLabel)}</h1>
      </div>
      <div style="padding:24px; font-size:14px; line-height:1.6; color:#E2E8F0;">
        <table style="width:100%; border-collapse:collapse;">
          <tr><td style="padding:6px 0; color:#94A3B8;">Provider</td><td style="padding:6px 0; text-align:right; font-weight:600;">${escapeHtml(providerLabel)}</td></tr>
          <tr><td style="padding:6px 0; color:#94A3B8;">Environment</td><td style="padding:6px 0; text-align:right; text-transform:capitalize;">${escapeHtml(data.environment)}</td></tr>
          <tr><td style="padding:6px 0; color:#94A3B8;">Status</td><td style="padding:6px 0; text-align:right; font-family:monospace; text-transform:uppercase;">${escapeHtml(data.status)}</td></tr>
          ${data.branch ? `<tr><td style="padding:6px 0; color:#94A3B8;">Branch</td><td style="padding:6px 0; text-align:right; font-family:monospace;">${escapeHtml(data.branch)}</td></tr>` : ""}
          ${shortSha ? `<tr><td style="padding:6px 0; color:#94A3B8;">Commit</td><td style="padding:6px 0; text-align:right; font-family:monospace;">${escapeHtml(shortSha)}</td></tr>` : ""}
          <tr><td style="padding:6px 0; color:#94A3B8;">Timestamp (UTC)</td><td style="padding:6px 0; text-align:right; font-family:monospace;">${escapeHtml(formatUtcTimestamp(data.eventTimestamp))}</td></tr>
        </table>
        ${
          data.commitMessage
            ? `<div style="margin-top:16px; padding:12px 14px; background:#0F172A; border:1px solid #334155; border-radius:6px; font-size:13px; color:#CBD5E1;">${escapeHtml(data.commitMessage)}</div>`
            : ""
        }
        <div style="margin-top:24px;">
          <a href="${escapeHtml(projectUrl)}" style="display:inline-block; background:#2563EB; color:#FFFFFF; text-decoration:none; padding:10px 18px; border-radius:6px; font-weight:600; font-size:13px;">Open Project in PulseWatch</a>
          ${
            data.inspectorUrl
              ? `<a href="${escapeHtml(data.inspectorUrl)}" style="display:inline-block; margin-left:10px; background:#334155; color:#F8FAFC; text-decoration:none; padding:10px 16px; border-radius:6px; font-weight:600; font-size:13px;">Provider Logs</a>`
              : ""
          }
        </div>
      </div>
    </div>
  </div>`;

  return { subject, html, text: textLines.join("\n") };
}

export interface SleepProviderFailureEmailPayload {
  providerActionId: string;
  projectId: string;
  projectName: string;
  scheduleName: string;
  integrationLabel?: string | null;
  actionType: "suspend" | "resume";
  triggerSource: string;
  httpStatus?: number | null;
  lastProviderState?: string | null;
  suspenders?: string[];
  errorMessage: string;
  failedAt: string;
  appBaseUrl: string;
}

export function renderSleepProviderFailureEmail(
  data: SleepProviderFailureEmailPayload
): RenderedEmail {
  const baseUrl = data.appBaseUrl.replace(/\/+$/, "");
  const schedulingUrl = `${baseUrl}/scheduling`;
  const isResume = data.actionType === "resume";
  const actionTitle = isResume
    ? "Render Service Resume Failed"
    : "Render Service Suspend Failed";
  const subject = isResume
    ? `[PulseWatch ACTION REQUIRED] Failed to resume ${data.scheduleName} (${data.projectName})`
    : `[PulseWatch NOTICE] Failed to suspend ${data.scheduleName} (${data.projectName})`;

  const suspendersText =
    data.suspenders && data.suspenders.length > 0
      ? data.suspenders.join(", ")
      : "None reported";

  const textLines = [
    `PulseWatch ${actionTitle}`,
    ``,
    `Project: ${data.projectName}`,
    `Schedule: ${data.scheduleName}`,
    data.integrationLabel ? `Render Service: ${data.integrationLabel}` : null,
    `Action: ${data.actionType.toUpperCase()} (${data.triggerSource.replace(/_/g, " ")})`,
    `Last Provider State: ${data.lastProviderState ?? "unknown"}`,
    `Render Suspenders: ${suspendersText}`,
    data.httpStatus ? `HTTP Status: ${data.httpStatus}` : null,
    `Error: ${data.errorMessage}`,
    `Timestamp (UTC): ${formatUtcTimestamp(data.failedAt)}`,
    ``,
    isResume
      ? `PulseWatch will keep running background reconciliation checks every 15 minutes until Render confirms the service is active. Verify this service in Render and PulseWatch.`
      : `Monitoring remains active so outages are never hidden.`,
    ``,
    `Open Scheduling Console: ${schedulingUrl}`,
  ].filter((line): line is string => line !== null);

  const headerBg = isResume ? "#450A0A" : "#422006";
  const headerAccent = isResume ? "#FCA5A5" : "#FDE047";

  const html = `
  <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background:#0F172A; color:#F8FAFC; padding:32px;">
    <div style="max-width:580px; margin:0 auto; background:#1E293B; border:1px solid #334155; border-radius:10px; overflow:hidden;">
      <div style="padding:20px 24px; border-bottom:1px solid #334155; background:${headerBg};">
        <p style="margin:0; font-size:12px; letter-spacing:0.06em; text-transform:uppercase; color:${headerAccent}; font-weight:600;">${escapeHtml(actionTitle)}</p>
        <h1 style="margin:6px 0 0; font-size:20px; color:#FFFFFF;">${escapeHtml(data.projectName)} — ${escapeHtml(data.scheduleName)}</h1>
      </div>
      <div style="padding:24px; font-size:14px; line-height:1.6; color:#E2E8F0;">
        <table style="width:100%; border-collapse:collapse;">
          ${data.integrationLabel ? `<tr><td style="padding:6px 0; color:#94A3B8;">Render Service</td><td style="padding:6px 0; text-align:right; font-weight:600;">${escapeHtml(data.integrationLabel)}</td></tr>` : ""}
          <tr><td style="padding:6px 0; color:#94A3B8;">Action</td><td style="padding:6px 0; text-align:right; font-family:monospace; text-transform:uppercase;">${escapeHtml(data.actionType)} (${escapeHtml(data.triggerSource.replace(/_/g, " "))})</td></tr>
          <tr><td style="padding:6px 0; color:#94A3B8;">Provider State</td><td style="padding:6px 0; text-align:right; font-family:monospace;">${escapeHtml(data.lastProviderState ?? "unknown")}</td></tr>
          <tr><td style="padding:6px 0; color:#94A3B8;">Suspenders</td><td style="padding:6px 0; text-align:right; font-family:monospace;">${escapeHtml(suspendersText)}</td></tr>
          ${data.httpStatus ? `<tr><td style="padding:6px 0; color:#94A3B8;">HTTP Status</td><td style="padding:6px 0; text-align:right; font-family:monospace;">${escapeHtml(String(data.httpStatus))}</td></tr>` : ""}
          <tr><td style="padding:6px 0; color:#94A3B8;">Timestamp (UTC)</td><td style="padding:6px 0; text-align:right; font-family:monospace;">${escapeHtml(formatUtcTimestamp(data.failedAt))}</td></tr>
        </table>
        <div style="margin-top:16px; padding:12px 14px; background:#0F172A; border:1px solid #334155; border-radius:6px; font-size:13px; color:#FCA5A5;">
          ${escapeHtml(data.errorMessage)}
        </div>
        <p style="margin-top:14px; font-size:13px; color:#CBD5E1;">
          ${
            isResume
              ? "PulseWatch will continue periodic reconciliation checks every 15 minutes until Render confirms the service is active."
              : "Health monitoring remains active so service availability stays tracked."
          }
        </p>
        <div style="margin-top:20px;">
          <a href="${escapeHtml(schedulingUrl)}" style="display:inline-block; background:#2563EB; color:#FFFFFF; text-decoration:none; padding:10px 18px; border-radius:6px; font-weight:600; font-size:13px;">Open Scheduling Console</a>
        </div>
      </div>
    </div>
  </div>`;

  return { subject, html, text: textLines.join("\n") };
}

