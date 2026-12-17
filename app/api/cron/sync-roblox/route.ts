import { cronClient } from "@/lib/cron-auth";
import { importSmallRobloxGames } from "@/lib/roblox-import";

// Daily step 1 of 2: imports small Roblox games (under ROBLOX_MAX_VISITS
// visits) that aren't on Gamesprout yet.
//
// Their visits, likes, icons and screenshots are filled in an hour later by
// /api/cron/update-roblox-stats (see "schedules" in vercel.json). The search here uses up
// Roblox's request allowance, so updating stats straight after it got
// "429 Too many requests" for every game.
// Vercel calls this once a day and sends the CRON_SECRET, so nobody else
// can trigger it.
export const maxDuration = 60;

export async function GET(request: Request) {
  const supabase = cronClient(request);
  if (supabase instanceof Response) return supabase;

  try {
    return Response.json({ import: await importSmallRobloxGames(supabase, { searchMs: 45_000 }) });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
