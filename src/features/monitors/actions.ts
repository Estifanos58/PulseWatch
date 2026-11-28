"use server";

import { revalidatePath } from "next/cache";
import { monitorInputSchema } from "@/lib/validation/schemas";
import { requireOwnerAction } from "@/server/auth/owner";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import { runManualMonitorCheck } from "@/server/monitoring/runner";
import {
  UnsafeUrlError,
  resolveAndValidateTarget,
} from "@/server/monitoring/url-safety";
import { sanitizeErrorMessage } from "@/server/security/sanitize";
import type { MonitorRecord } from "@/types/database";
import type { ActionResult } from "@/types/domain";
import type { CheckExecutionResult } from "@/server/monitoring/check-executor";

export async function createMonitorAction(
  input: unknown
): Promise<ActionResult<MonitorRecord>> {
  try {
    await requireOwnerAction();
    const parsed = monitorInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: "Please fix the highlighted monitor fields.",
        fieldErrors: parsed.error.flatten().fieldErrors,
      };
    }

    // Validate URL syntax & DNS safety BEFORE saving (MASTER_PLAN §7.3)
    try {
      await resolveAndValidateTarget(parsed.data.target_url);
    } catch (err) {
      const message =
        err instanceof UnsafeUrlError
          ? err.message
          : "Target URL failed destination safety validation.";
      return {
        ok: false,
        error: message,
        fieldErrors: { target_url: [message] },
      };
    }

    const admin = createSupabaseServiceClient();
    const { data, error } = await admin
      .from("monitors")
      .insert({
        ...parsed.data,
        current_status: "unknown",
        next_check_at: new Date().toISOString(),
      })
      .select("*")
      .single();

    if (error) {
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    revalidatePath("/dashboard");
    revalidatePath(`/projects/${parsed.data.project_id}`);
    return { ok: true, data: data as MonitorRecord };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function updateMonitorAction(
  monitorId: string,
  input: unknown
): Promise<ActionResult<MonitorRecord>> {
  try {
    await requireOwnerAction();
    const parsed = monitorInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: "Please fix the highlighted monitor fields.",
        fieldErrors: parsed.error.flatten().fieldErrors,
      };
    }

    try {
      await resolveAndValidateTarget(parsed.data.target_url);
    } catch (err) {
      const message =
        err instanceof UnsafeUrlError
          ? err.message
          : "Target URL failed destination safety validation.";
      return {
        ok: false,
        error: message,
        fieldErrors: { target_url: [message] },
      };
    }

    const admin = createSupabaseServiceClient();
    const { data, error } = await admin
      .from("monitors")
      .update({
        name: parsed.data.name,
        type: parsed.data.type,
        target_url: parsed.data.target_url,
        http_method: parsed.data.http_method,
        expected_status_codes: parsed.data.expected_status_codes,
        expected_body_text: parsed.data.expected_body_text,
        interval_seconds: parsed.data.interval_seconds,
        timeout_ms: parsed.data.timeout_ms,
        slow_threshold_ms: parsed.data.slow_threshold_ms,
        failure_threshold: parsed.data.failure_threshold,
        recovery_threshold: parsed.data.recovery_threshold,
        is_active: parsed.data.is_active,
        is_public: parsed.data.is_public,
      })
      .eq("id", monitorId)
      .select("*")
      .single();

    if (error) {
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    revalidatePath("/dashboard");
    revalidatePath(`/projects/${parsed.data.project_id}`);
    revalidatePath(`/projects/${parsed.data.project_id}/monitors/${monitorId}`);
    return { ok: true, data: data as MonitorRecord };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function toggleMonitorActiveAction(
  monitorId: string,
  projectId: string,
  isActive: boolean
): Promise<ActionResult> {
  try {
    await requireOwnerAction();
    const admin = createSupabaseServiceClient();

    const { error } = await admin
      .from("monitors")
      .update({
        is_active: isActive,
        ...(isActive ? { next_check_at: new Date().toISOString() } : {}),
      })
      .eq("id", monitorId);

    if (error) {
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    revalidatePath("/dashboard");
    revalidatePath(`/projects/${projectId}`);
    revalidatePath(`/projects/${projectId}/monitors/${monitorId}`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function deleteMonitorAction(
  monitorId: string,
  projectId: string
): Promise<ActionResult> {
  try {
    await requireOwnerAction();
    const admin = createSupabaseServiceClient();

    const { error } = await admin.from("monitors").delete().eq("id", monitorId);
    if (error) {
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    revalidatePath("/dashboard");
    revalidatePath(`/projects/${projectId}`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function triggerManualCheckAction(
  monitorId: string,
  projectId: string
): Promise<ActionResult<{ check: CheckExecutionResult; incidentAction: string }>> {
  try {
    await requireOwnerAction();
    const result = await runManualMonitorCheck(monitorId);

    revalidatePath("/dashboard");
    revalidatePath(`/projects/${projectId}`);
    revalidatePath(`/projects/${projectId}/monitors/${monitorId}`);
    revalidatePath("/incidents");
    return { ok: true, data: result };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}
