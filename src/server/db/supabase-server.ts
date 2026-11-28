import "server-only";
import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import {
  requirePublicSupabaseEnv,
  requireServiceSupabaseEnv,
} from "@/server/env";

/**
 * Creates a cookie-authenticated Supabase client using the publishable key.
 * All queries run under the signed-in user's JWT and enforce PostgreSQL RLS.
 */
export async function createSupabaseUserServerClient(): Promise<SupabaseClient> {
  const { url, publishableKey } = requirePublicSupabaseEnv();
  const cookieStore = await cookies();

  return createServerClient(url, publishableKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Server Components cannot mutate cookies during render; proxy refreshes sessions.
        }
      },
    },
  });
}

/**
 * Creates a server-only privileged Supabase client using SUPABASE_SECRET_KEY
 * (or temporary SUPABASE_SERVICE_ROLE_KEY fallback) for trusted background
 * monitoring, atomic SQL RPC transitions, outbox delivery, and public API reads.
 * NEVER import or call from client components.
 */
export function createSupabaseServiceClient(): SupabaseClient {
  const { url, secretKey } = requireServiceSupabaseEnv();
  return createClient(url, secretKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}
