import { z } from "zod";
import {
  DEPLOYMENT_ENVIRONMENTS,
  DEPLOYMENT_PROVIDERS,
  HTTP_METHODS,
  MAINTENANCE_SCOPES,
  MONITORING_DEFAULTS,
  MONITOR_TYPES,
  PROJECT_ENVIRONMENTS,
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
