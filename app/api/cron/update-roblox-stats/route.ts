import { cronClient } from "@/lib/cron-auth";
import { deleteHiddenImports, hideLowQualityImports, maxVisits } from "@/lib/roblox-import";
import { syncRobloxStats } from "@/lib/roblox-sync";

// Daily step 2 of 2 (an hour after the import in /api/cron/sync-roblox):
// 1. Copies visits, likes, players, icons and screenshots for every
//    published game into the roblox_stats table.
// 2. Hides imported games that have grown past the visit limit, so the site
//    keeps featuring small games, and imported games that fail the slop
//    filter (lib/game-quality.ts). Games people added themselves are never
//    hidden.
// 3. Deletes hidden imported games, so only games on the site are kept.
//    Slop ones go on a skip list so the import doesn't add them again.
// Vercel calls this once a day (see "schedules" in vercel.json) and sends the CRON_SECRET.
export const maxDuration = 60;

export async function GET(request: Request) {
  const supabase = cronClient(request);
  if (supabase instanceof Response) return supabase;

  let sync;
  try {
    sync = await syncRobloxStats(supabase);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  // Hide imported games at or over the visit limit, going by the latest
  // numbers we have (including games Roblox didn't return today).
  const limit = maxVisits();
  const { data: bigRows, error: bigError } = await supabase
    .from("roblox_stats")
    .select("game_id")
    .gte("visits", limit);
  if (bigError) console.error("Couldn't check for big games:", bigError.message);
  const tooBig = (bigRows ?? []).map((r: { game_id: string }) => r.game_id);
  let hidden = 0;
  for (let i = 0; i < tooBig.length; i += 100) {
    const { data, error } = await supabase
      .from("games")
      .update({ is_published: false })
      .in("id", tooBig.slice(i, i + 100))
      .eq("source", "roblox_import")
      .eq("is_published", true)
      .select("id");
    if (error) console.error("Couldn't hide big games:", error.message);
    hidden += data?.length ?? 0;
  }

  // Hide imported games that fail the slop filter with today's numbers.
  let lowQuality: unknown;
  try {
    lowQuality = await hideLowQualityImports(supabase);
  } catch (e) {
    lowQuality = { hidden: 0, error: e instanceof Error ? e.message : String(e) };
  }

  let cleanup: unknown;
  try {
    cleanup = await deleteHiddenImports(supabase);
  } catch (e) {
    cleanup = { deleted: 0, error: e instanceof Error ? e.message : String(e) };
  }

  return Response.json({
    hiddenOverLimit: hidden,
    hiddenLowQuality: lowQuality,
    deletedHidden: cleanup,
    ...sync,
  });
}
