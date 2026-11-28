"use server";

import { redirect } from "next/navigation";
import { createSupabaseUserServerClient } from "@/server/db/supabase-server";

export async function signOutAction(): Promise<void> {
  try {
    const supabase = await createSupabaseUserServerClient();
    await supabase.auth.signOut();
  } catch {
    // Ignore errors during sign-out cleanup
  }
  redirect("/login");
}
