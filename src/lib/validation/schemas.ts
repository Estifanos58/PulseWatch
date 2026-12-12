import { z } from "zod";
import {
  DEPLOYMENT_ENVIRONMENTS,
  DEPLOYMENT_PROVIDERS,
  HTTP_METHODS,
  MAINTENANCE_SCOPES,
  MONITORING_DEFAULTS,
  MONITOR_TYPES,
  PROJECT_ENVIRONMENTS,
  SLEEP_DEFAULTS,
  SLEEP_MODES,
  SLEEP_RECURRENCE_TYPES,
  SLEEP_SCHEDULE_MODES,
} from "@/lib/constants/monitoring";

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, "Slug must be at least 2 characters")
  .max(80, "Slug must be at most 80 characters")
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "Use lowercase letters, numbers, and hyphens only"
  );

export const projectTagsSchema = z
  .union([z.array(z.string()), z.string(), z.undefined(), z.null()])
  .transform((value): string[] => {
    const rawList = Array.isArray(value)
      ? value
      : typeof value === "string"
        ? value.split(",")
        : [];
    const normalized = rawList
      .map((tag) => tag.trim().toLowerCase())
      .filter((tag) => tag.length > 0 && tag.length <= 32);
    return Array.from(new Set(normalized)).slice(0, 10);
  });

export const projectInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Project name is required")
    .max(120, "Project name must be 120 characters or fewer"),
  slug: slugSchema,
  description: z
    .string()
    .trim()
    .max(500, "Description must be 500 characters or fewer")
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
  environment: z.enum(PROJECT_ENVIRONMENTS).default("production"),
  category: z
    .string()
    .trim()
    .max(60, "Category must be 60 characters or fewer")
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
  tags: projectTagsSchema.default([]),
  is_public: z.boolean().default(false),
  sort_order: z.coerce.number().int().min(0).max(9999).default(0),
});

export type ProjectInput = z.infer<typeof projectInputSchema>;

export const expectedStatusCodesSchema = z
  .string()
  .trim()
  .optional()
  .transform((raw, ctx): number[] | null => {
    if (!raw || raw.length === 0) return null;
    const parts = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return null;
    const codes: number[] = [];
    for (const part of parts) {
      if (!/^\d{3}$/.test(part)) {
        ctx.addIssue({
          code: "custom",
          message: `Invalid HTTP status code "${part}". Use comma-separated 3-digit codes (e.g. 200, 204).`,
        });
        return z.NEVER;
      }
      const num = Number(part);
      if (num < 100 || num > 599) {
        ctx.addIssue({
          code: "custom",
          message: `Status code ${num} must be between 100 and 599.`,
        });
        return z.NEVER;
      }
      codes.push(num);
    }
    return Array.from(new Set(codes)).sort((a, b) => a - b);
  });

export const monitorInputSchema = z
  .object({
    project_id: z.string().uuid("Invalid project ID"),
    name: z
      .string()
      .trim()
      .min(1, "Monitor name is required")
      .max(120, "Monitor name must be 120 characters or fewer"),
    type: z.enum(MONITOR_TYPES),
    target_url: z
      .string()
      .trim()
      .min(8, "Target URL is required")
      .max(2048, "Target URL is too long"),
    http_method: z.enum(HTTP_METHODS).default("GET"),
    expected_status_codes: z
      .union([z.array(z.number().int().min(100).max(599)), z.null()])
      .optional()
      .default(null),
    expected_body_text: z
      .string()
      .trim()
      .max(1000, "Response assertion text must be 1000 characters or fewer")
      .optional()
      .nullable()
      .transform((v) => (v && v.length > 0 ? v : null)),
    interval_seconds: z.coerce
      .number()
      .int()
      .min(MONITORING_DEFAULTS.MIN_INTERVAL_SECONDS, "Minimum interval is 60 seconds")
      .max(MONITORING_DEFAULTS.MAX_INTERVAL_SECONDS, "Maximum interval is 3600 seconds")
      .default(MONITORING_DEFAULTS.INTERVAL_SECONDS),
    timeout_ms: z.coerce
      .number()
      .int()
      .min(MONITORING_DEFAULTS.MIN_TIMEOUT_MS, "Minimum timeout is 1,000 ms")
      .max(MONITORING_DEFAULTS.MAX_TIMEOUT_MS, "Maximum timeout is 20,000 ms for MVP")
      .default(MONITORING_DEFAULTS.TIMEOUT_MS),
    slow_threshold_ms: z.coerce
      .number()
      .int()
      .min(MONITORING_DEFAULTS.MIN_SLOW_THRESHOLD_MS, "Minimum slow threshold is 100 ms")
      .max(MONITORING_DEFAULTS.MAX_SLOW_THRESHOLD_MS, "Maximum slow threshold is 20,000 ms")
      .default(MONITORING_DEFAULTS.SLOW_THRESHOLD_MS),
    failure_threshold: z.coerce
      .number()
      .int()
      .min(MONITORING_DEFAULTS.MIN_THRESHOLD)
      .max(MONITORING_DEFAULTS.MAX_THRESHOLD)
      .default(MONITORING_DEFAULTS.FAILURE_THRESHOLD),
    recovery_threshold: z.coerce
      .number()
      .int()
      .min(MONITORING_DEFAULTS.MIN_THRESHOLD)
      .max(MONITORING_DEFAULTS.MAX_THRESHOLD)
      .default(MONITORING_DEFAULTS.RECOVERY_THRESHOLD),
    is_active: z.boolean().default(true),
    is_public: z.boolean().default(false),
  })
  .refine((data) => data.slow_threshold_ms <= data.timeout_ms, {
    path: ["slow_threshold_ms"],
    message: "Slow response threshold cannot exceed request timeout",
  })
  .refine(
    (data) => !(data.http_method === "HEAD" && data.expected_body_text),
    {
      path: ["expected_body_text"],
      message: "Response body text assertions require HTTP GET",
    }
  );

export type MonitorInput = z.infer<typeof monitorInputSchema>;

export const deploymentIntegrationInputSchema = z.object({
  project_id: z.string().uuid("Select a valid project"),
  provider: z.enum(DEPLOYMENT_PROVIDERS),
  provider_project_id: z
    .string()
    .trim()
    .min(2, "Provider project/service ID is required")
    .max(160, "Provider project/service ID is too long"),
  provider_project_name: z
    .string()
    .trim()
    .max(160, "Provider project name must be 160 characters or fewer")
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
  display_label: z
    .string()
    .trim()
    .min(1, "Display label is required (e.g. Web Frontend, Core API)")
    .max(120, "Display label must be 120 characters or fewer"),
  default_environment: z.enum(DEPLOYMENT_ENVIRONMENTS).default("production"),
  is_active: z.boolean().default(true),
});

export type DeploymentIntegrationInput = z.infer<
  typeof deploymentIntegrationInputSchema
>;

export const maintenanceWindowInputSchema = z
  .object({
    project_id: z.string().uuid("Invalid project ID"),
    title: z
      .string()
      .trim()
      .min(2, "Maintenance title is required")
      .max(140, "Maintenance title must be 140 characters or fewer"),
    notes: z
      .string()
      .trim()
      .max(500, "Notes must be 500 characters or fewer")
      .optional()
      .nullable()
      .transform((v) => (v && v.length > 0 ? v : null)),
    scope: z.enum(MAINTENANCE_SCOPES).default("project"),
    monitor_ids: z.array(z.string().uuid()).default([]),
    starts_at: z.string().datetime({ offset: true, message: "Valid start timestamp required" }),
    ends_at: z.string().datetime({ offset: true, message: "Valid end timestamp required" }),
    timezone: z.string().trim().min(1).max(80).default("UTC"),
    suppress_notifications: z.boolean().default(true),
  })
  .refine(
    (data) => Date.parse(data.ends_at) > Date.parse(data.starts_at),
    {
      path: ["ends_at"],
      message: "End time must be after start time",
    }
  )
  .refine(
    (data) => data.scope === "project" || data.monitor_ids.length > 0,
    {
      path: ["monitor_ids"],
      message: "Select at least one monitor when using monitor-specific scope",
    }
  );

export type MaintenanceWindowInput = z.infer<
  typeof maintenanceWindowInputSchema
>;

export const notificationSettingsSchema = z.object({
  alert_email: z.string().trim().email("Enter a valid alert email address"),
  notify_on_incident_open: z.boolean(),
  notify_on_incident_resolved: z.boolean(),
  notify_on_deployment_failed: z.boolean().default(true),
  notify_on_deployment_succeeded: z.boolean().default(false),
  notify_on_deployment_canceled: z.boolean().default(false),
});

export type NotificationSettingsInput = z.infer<
  typeof notificationSettingsSchema
>;

export const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
  password: z.string().min(6, "Password must be at least 6 characters"),
});

export function slugifyProjectName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export const ianaTimeZoneSchema = z
  .string()
  .trim()
  .min(1, "Timezone is required")
  .max(80, "Timezone identifier is too long")
  .refine((tz) => {
    try {
      Intl.DateTimeFormat(undefined, { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, "Select a valid IANA timezone (e.g. UTC, America/New_York)");

export const sleepCoordinatorSettingsSchema = z.object({
  max_concurrent_sleeping: z.coerce
    .number()
    .int()
    .min(1, "Minimum concurrency limit is 1 service")
    .max(20, "Maximum concurrency limit is 20 services")
    .default(SLEEP_DEFAULTS.MAX_CONCURRENT_SLEEPING),
  quiet_hours_start_minute: z.coerce
    .number()
    .int()
    .min(0)
    .max(1439)
    .default(SLEEP_DEFAULTS.QUIET_HOURS_START_MINUTE),
  quiet_hours_end_minute: z.coerce
    .number()
    .int()
    .min(0)
    .max(1439)
    .default(SLEEP_DEFAULTS.QUIET_HOURS_END_MINUTE),
  default_timezone: ianaTimeZoneSchema.default("UTC"),
  default_warmup_grace_seconds: z.coerce
    .number()
    .int()
    .min(SLEEP_DEFAULTS.MIN_WARMUP_GRACE_SECONDS, "Minimum warm-up grace is 30 seconds")
    .max(SLEEP_DEFAULTS.MAX_WARMUP_GRACE_SECONDS, "Maximum warm-up grace is 1,800 seconds")
    .default(SLEEP_DEFAULTS.DEFAULT_WARMUP_GRACE_SECONDS),
});

export type SleepCoordinatorSettingsInput = z.infer<
  typeof sleepCoordinatorSettingsSchema
>;

export const serviceSleepScheduleInputSchema = z
  .object({
    project_id: z.string().uuid("Select a valid project"),
    sleep_mode: z.enum(SLEEP_MODES).default("passive"),
    deployment_integration_id: z
      .string()
      .uuid("Select a valid Render integration")
      .nullable()
      .optional()
      .default(null),
    name: z
      .string()
      .trim()
      .min(2, "Schedule name is required")
      .max(120, "Schedule name must be 120 characters or fewer"),
    mode: z.enum(SLEEP_SCHEDULE_MODES).default("automatic"),
    recurrence: z.enum(SLEEP_RECURRENCE_TYPES).default("daily"),
    timezone: ianaTimeZoneSchema.default("UTC"),
    duration_minutes: z.coerce
      .number()
      .int()
      .min(
        SLEEP_DEFAULTS.MIN_DURATION_MINUTES,
        "Minimum sleep duration is 30 minutes (0.5 hours)"
      )
      .max(
        SLEEP_DEFAULTS.MAX_DURATION_MINUTES,
        "Maximum sleep duration is 1,440 minutes (24 hours)"
      ),
    preferred_start_minute: z.coerce
      .number()
      .int()
      .min(0)
      .max(1439)
      .nullable()
      .optional()
      .default(null),
    days_of_week: z
      .array(z.coerce.number().int().min(0).max(6))
      .optional()
      .default([])
      .transform((days) => Array.from(new Set(days)).sort((a, b) => a - b)),
    day_of_month: z.coerce
      .number()
      .int()
      .min(1)
      .max(31)
      .nullable()
      .optional()
      .default(null),
    one_time_start_at: z
      .string()
      .datetime({ offset: true, message: "Valid ISO timestamp required for one-time sleep" })
      .nullable()
      .optional()
      .default(null),
    warmup_grace_seconds: z.coerce
      .number()
      .int()
      .min(SLEEP_DEFAULTS.MIN_WARMUP_GRACE_SECONDS, "Minimum warm-up grace is 30 seconds")
      .max(SLEEP_DEFAULTS.MAX_WARMUP_GRACE_SECONDS, "Maximum warm-up grace is 1,800 seconds")
      .default(SLEEP_DEFAULTS.DEFAULT_WARMUP_GRACE_SECONDS),
    monitor_ids: z
      .array(z.string().uuid("Invalid monitor ID"))
      .min(1, "Select at least one monitor to pause during scheduled sleep")
      .transform((ids) => Array.from(new Set(ids))),
    is_enabled: z.boolean().default(true),
  })
  .superRefine((data, ctx) => {
    if (data.sleep_mode === "render_api" && !data.deployment_integration_id) {
      ctx.addIssue({
        code: "custom",
        path: ["deployment_integration_id"],
        message:
          "Select a connected Render deployment integration when using Render API suspend/resume mode",
      });
    }
    if (data.recurrence === "weekly" && data.days_of_week.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["days_of_week"],
        message: "Select at least one day of the week for a weekly schedule",
      });
    }
    if (data.recurrence === "monthly" && data.day_of_month === null) {
      ctx.addIssue({
        code: "custom",
        path: ["day_of_month"],
        message: "Select a day of the month (1–31) for a monthly schedule",
      });
    }
    if (data.recurrence === "one_time" && !data.one_time_start_at) {
      ctx.addIssue({
        code: "custom",
        path: ["one_time_start_at"],
        message: "Provide a start date and time for a one-time sleep window",
      });
    }
    if (
      data.mode === "custom" &&
      data.recurrence !== "one_time" &&
      data.preferred_start_minute === null
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["preferred_start_minute"],
        message: "Specify a preferred start time when using custom scheduling",
      });
    }
  });

export type ServiceSleepScheduleInput = z.infer<
  typeof serviceSleepScheduleInputSchema
>;

