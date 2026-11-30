"use server";

import { revalidatePath } from "next/cache";
import { deploymentIntegrationInputSchema } from "@/lib/validation/schemas";
import { requireOwnerAction } from "@/server/auth/owner";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import { sanitizeErrorMessage } from "@/server/security/sanitize";
import type { DeploymentIntegrationRecord } from "@/types/database";
import type { ActionResult } from "@/types/domain";

export async function createDeploymentIntegrationAction(
  input: unknown
): Promise<ActionResult<DeploymentIntegrationRecord>> {
  try {
    await requireOwnerAction();
    const parsed = deploymentIntegrationInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: "Please fix the highlighted integration fields.",
        fieldErrors: parsed.error.flatten().fieldErrors,
      };
    }

    const admin = createSupabaseServiceClient();
    const { data, error } = await admin
      .from("deployment_integrations")
      .insert(parsed.data)
      .select("*")
      .single();

    if (error) {
      if (error.code === "23505") {
        return {
          ok: false,
          error:
            "That provider project or service ID is already connected to a PulseWatch project.",
          fieldErrors: {
            provider_project_id: [
              "This provider project/service ID is already registered.",
            ],
          },
        };
      }
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    revalidatePath("/deployments");
    revalidatePath(`/projects/${parsed.data.project_id}`);
    revalidatePath("/dashboard");
    return { ok: true, data: data as DeploymentIntegrationRecord };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function toggleDeploymentIntegrationAction(
  integrationId: string,
  projectId: string,
  isActive: boolean
): Promise<ActionResult> {
  try {
    await requireOwnerAction();
    const admin = createSupabaseServiceClient();
    const { error } = await admin
      .from("deployment_integrations")
      .update({ is_active: isActive })
      .eq("id", integrationId);

    if (error) {
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    revalidatePath("/deployments");
    revalidatePath(`/projects/${projectId}`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function deleteDeploymentIntegrationAction(
  integrationId: string,
  projectId: string
): Promise<ActionResult> {
  try {
    await requireOwnerAction();
    const admin = createSupabaseServiceClient();
    const { error } = await admin
      .from("deployment_integrations")
      .delete()
      .eq("id", integrationId);

    if (error) {
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    revalidatePath("/deployments");
    revalidatePath(`/projects/${projectId}`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}
