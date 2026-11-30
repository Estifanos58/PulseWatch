"use server";

import { revalidatePath } from "next/cache";
import { projectInputSchema } from "@/lib/validation/schemas";
import { requireOwnerAction } from "@/server/auth/owner";
import { createSupabaseServiceClient } from "@/server/db/supabase-server";
import { sanitizeErrorMessage } from "@/server/security/sanitize";
import type { ActionResult } from "@/types/domain";
import type { ProjectRecord } from "@/types/database";

export async function createProjectAction(
  input: unknown
): Promise<ActionResult<ProjectRecord>> {
  try {
    await requireOwnerAction();
    const parsed = projectInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: "Please fix the highlighted project fields.",
        fieldErrors: parsed.error.flatten().fieldErrors,
      };
    }

    const admin = createSupabaseServiceClient();
    const { data, error } = await admin
      .from("projects")
      .insert(parsed.data)
      .select("*")
      .single();

    if (error) {
      if (error.code === "23505") {
        return {
          ok: false,
          error: "A project with that slug already exists.",
          fieldErrors: { slug: ["This slug is already in use."] },
        };
      }
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    revalidatePath("/dashboard");
    revalidatePath("/projects");
    revalidatePath("/deployments");
    return { ok: true, data: data as ProjectRecord };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function updateProjectAction(
  projectId: string,
  input: unknown
): Promise<ActionResult<ProjectRecord>> {
  try {
    await requireOwnerAction();
    const parsed = projectInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: "Please fix the highlighted project fields.",
        fieldErrors: parsed.error.flatten().fieldErrors,
      };
    }

    const admin = createSupabaseServiceClient();
    const { data, error } = await admin
      .from("projects")
      .update(parsed.data)
      .eq("id", projectId)
      .select("*")
      .single();

    if (error) {
      if (error.code === "23505") {
        return {
          ok: false,
          error: "A project with that slug already exists.",
          fieldErrors: { slug: ["This slug is already in use."] },
        };
      }
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    revalidatePath("/dashboard");
    revalidatePath("/projects");
    revalidatePath("/deployments");
    revalidatePath(`/projects/${projectId}`);
    return { ok: true, data: data as ProjectRecord };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function toggleProjectArchiveAction(
  projectId: string,
  archive: boolean
): Promise<ActionResult> {
  try {
    await requireOwnerAction();
    const admin = createSupabaseServiceClient();

    const { error } = await admin
      .from("projects")
      .update({
        archived_at: archive ? new Date().toISOString() : null,
        is_public: archive ? false : undefined,
      })
      .eq("id", projectId);

    if (error) {
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    revalidatePath("/dashboard");
    revalidatePath("/projects");
    revalidatePath("/deployments");
    revalidatePath(`/projects/${projectId}`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}

export async function deleteProjectAction(
  projectId: string
): Promise<ActionResult> {
  try {
    await requireOwnerAction();
    const admin = createSupabaseServiceClient();

    const { error } = await admin.from("projects").delete().eq("id", projectId);
    if (error) {
      return { ok: false, error: sanitizeErrorMessage(error.message) };
    }

    revalidatePath("/dashboard");
    revalidatePath("/projects");
    revalidatePath("/deployments");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: sanitizeErrorMessage(err) };
  }
}
