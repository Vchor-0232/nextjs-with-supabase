import { createClient as createAdminClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Checks the CRON_SECRET Vercel sends with scheduled calls and returns a
 * secret-key Supabase client, or an error Response to send back.
 */
export function cronClient(request: Request): SupabaseClient | Response {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const secretKey =
    process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secretKey) {
    return Response.json({ error: "SUPABASE_SECRET_KEY is not set" }, { status: 500 });
  }
  return createAdminClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
