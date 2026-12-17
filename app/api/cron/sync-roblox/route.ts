import { cronClient } from "@/lib/cron-auth";
import { importSmallRobloxGames, publishPendingImports } from "@/lib/roblox-import";

// Runs every 15 minutes (see "schedules" in vercel.json) until the site has
// IMPORT_TARGET imported games (300 by default), then does nothing.
// 1. Publishes the games the previous run found, once their Roblox numbers
//    and pictures are in (and they're still small and not slop).
// 2. Searches Roblox for more small games and adds them, hidden, for the
//    next run to publish. Waiting a run gives Roblox's rate limit time to
//    reset, since searching uses it up.
// The daily update-roblox-stats job refreshes every game's numbers.
// Vercel sends the CRON_SECRET, so nobody else can trigger it.
export const maxDuration = 60;

export async function GET(request: Request) {
  const supabase = cronClient(request);
  if (supabase instanceof Response) return supabase;

  let publish: unknown;
  try {
    publish = await publishPendingImports(supabase);
  } catch (e) {
    publish = { error: e instanceof Error ? e.message : String(e) };
  }

  try {
    const imported = await importSmallRobloxGames(supabase, { searchMs: 30_000, useTarget: true });
    return Response.json({ publish, import: imported });
  } catch (e) {
    return Response.json(
      { publish, error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
