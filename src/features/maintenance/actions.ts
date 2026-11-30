"use server";

import { revalidatePath } from "next/cache";
import { maintenanceWindowInputSchema } from "@/lib/validation/schemas";
import { requireOwnerAction } from "@/server/auth/owner";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import { sanitizeErrorMessage } from "@/server/security/sanitize";
import type { MaintenanceWindowRecord } from "@/types/database";
import type { ActionResult } from "@/types/domain";

export async function createMaintenanceWindowAction(
  input: unknown
): Promise<ActionResult<MaintenanceWindowRecord>> {
  try {
    await requireOwnerAction();
    const parsed = maintenanceWindowInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: "Please fix the highlighted maintenance window fields.",
        fieldErrors: parsed.error.flatten().fieldErrors,
      };
    }

    const admin = createSupabaseServiceClient();
    const { data, error } = await admin
      .from("maintenance_windows")
      .insert({
        project_id: parsed.data.project_id,
        title: parsed.data.title,
        notes: parsed.data.notes,
        scope: parsed.data.scope,
        monitor_ids:
          parsed.data.scope === "monitors" ? parsed.data.monitor_ids : [],
        starts_at: parsed.data.starts_at,
        ends_at: parsed.data.ends_at,
        timezone: parsed.data.timezone,
        suppress_notifications: parsed.data.suppress_notifications,
      })
      .select("*")
      .single();

    if (error) {
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    revalidatePath("/dashboard");
    revalidatePath(`/projects/${parsed.data.project_id}`);
    return { ok: true, data: data as MaintenanceWindowRecord };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function cancelMaintenanceWindowAction(
  windowId: string,
  projectId: string
): Promise<ActionResult> {
  try {
    await requireOwnerAction();
    const admin = createSupabaseServiceClient();
    const { error } = await admin
      .from("maintenance_windows")
      .update({ canceled_at: new Date().toISOString() })
      .eq("id", windowId);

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
