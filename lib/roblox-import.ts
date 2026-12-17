import type { SupabaseClient } from "@supabase/supabase-js";
import { slopReasons, type SlopReason } from "@/lib/game-quality";
import { readAllPages } from "@/lib/supabase/paging";
import { placeIdFromUrl, searchSmallRobloxGames } from "@/lib/roblox";
import { syncRobloxStats } from "@/lib/roblox-sync";

// Gamesprout features small Roblox games: under 100K total visits by
// default (set ROBLOX_MAX_VISITS in Vercel to change it). Roblox's charts
// only list huge games, so we search Roblox with a few of these keywords
// each run, picked at random so the mix keeps changing.
const KEYWORDS = [
  // Genres
  "puzzle", "obby", "escape room", "story", "parkour", "tycoon",
  "cafe", "farming", "fishing", "racing", "horror", "mystery",
  "detective", "space", "pet", "building", "art", "music",
  "rhythm", "platformer", "co-op", "survival", "cozy", "minigames",
  "simulator", "roleplay", "adventure", "exploration", "open world",
  "rpg", "fantasy", "dungeon", "roguelike", "tower defense", "strategy",
  "card game", "board game", "trivia", "quiz", "word game", "drawing",
  "sandbox", "hangout", "showcase", "relaxing", "atmospheric",
  "psychological horror", "puzzle adventure", "point and click",
  "sci-fi", "cyberpunk", "steampunk", "medieval", "pirate", "western",
  "underwater", "zombie", "fighting", "sword", "magic", "wizard",
  "shooter", "sniper", "stealth", "heist", "sports", "soccer",
  "basketball", "golf", "skateboarding", "snowboarding", "driving",
  "flight", "train", "boat", "camping", "gardening", "cooking",
  "bakery", "restaurant", "shop", "hotel", "city builder", "colony",
  "automation", "physics", "puzzle platformer", "maze", "hide and seek",
  "tag", "party game", "obstacle course", "climbing", "ski",
  // Words small creators use about their own games
  "indie", "solo dev", "passion project", "handmade", "short story",
  "narrative", "experimental", "retro", "pixel", "low poly",
];
// Each run searches up to 8 keywords, 3 pages each (Roblox's search rate
// limit usually stops a run before that).
const KEYWORDS_PER_RUN = 8;
const PAGES_PER_KEYWORD = 3;
const DEFAULT_PER_RUN = 40;
// Imports stop once this many imported games are on the site (or waiting
// to be published). Set IMPORT_TARGET in Vercel to change it.
export const DEFAULT_IMPORT_TARGET = 300;

export function importTarget() {
  const n = Number(process.env.IMPORT_TARGET ?? DEFAULT_IMPORT_TARGET);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_IMPORT_TARGET;
}
export const DEFAULT_MAX_VISITS = 100_000;

export function maxVisits() {
  const n = Number(process.env.ROBLOX_MAX_VISITS ?? DEFAULT_MAX_VISITS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_VISITS;
}

// A random few keywords per run, so each run (daily, or by hand) finds a
// different mix of games.
function pickKeywords(count = KEYWORDS_PER_RUN) {
  const shuffled = [...KEYWORDS].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, count);
}

const slugify = (s: string) =>
  s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * Adds small Roblox games to the games table (skipping ones already there),
 * owned by the first admin profile. The sync then fills in their numbers.
 * Needs the secret-key client, since it writes as no particular user.
 */
export async function importSmallRobloxGames(
  supabase: SupabaseClient,
  {
    // How long to keep searching Roblox. The daily job leaves time for the
    // stats sync after it; Vercel stops a run at 60 seconds.
    searchMs = 30_000,
    // Stop at the import target (the scheduled job). Admins importing by
    // hand can go past it.
    useTarget = false,
  }: { searchMs?: number; useTarget?: boolean } = {},
) {
  const perDay = Number(
    process.env.ROBLOX_IMPORT_PER_DAY ?? process.env.ROBLOX_IMPORT_PER_LIST ?? DEFAULT_PER_RUN,
  );
  if (!Number.isFinite(perDay) || perDay <= 0) {
    return {
      imported: 0,
      newGameIds: [] as string[],
      note: "Import turned off (ROBLOX_IMPORT_PER_DAY=0)",
      errors: [],
    };
  }

  // Imported games need an owner in profiles; we use the first admin.
  // "Made by" on the site shows the Roblox creator, not this account.
  const { data: owner, error: ownerError } = await supabase
    .from("profiles")
    .select("id")
    .eq("is_admin", true)
    .order("created_at")
    .limit(1)
    .maybeSingle();
  if (ownerError) throw new Error(`Couldn't find an admin profile: ${ownerError.message}`);
  if (!owner) {
    return {
      imported: 0,
      newGameIds: [] as string[],
      note: "No admin profile yet. Set is_admin = true on one profile to turn on imports.",
      errors: [],
    };
  }

  let room = perDay;
  if (useTarget) {
    const [published, pending] = await Promise.all([
      supabase
        .from("games")
        .select("id", { count: "exact", head: true })
        .eq("source", "roblox_import")
        .eq("is_published", true),
      pendingImportIds(supabase),
    ]);
    if (published.error) throw new Error(`Couldn't count games: ${published.error.message}`);
    const count = (published.count ?? 0) + pending.length;
    const target = importTarget();
    room = Math.min(perDay, target - (count ?? 0));
    if (room <= 0) {
      return {
        imported: 0,
        newGameIds: [] as string[],
        note: `Target reached: ${count} of ${target} imported games (IMPORT_TARGET)`,
        errors: [],
      };
    }
  }

  const [found, gamesRes, statsRes, skipsRes] = await Promise.all([
    // Leave time for the stats sync that runs after this.
    searchSmallRobloxGames({
      keywords: pickKeywords(),
      maxVisits: maxVisits(),
      pagesPerKeyword: PAGES_PER_KEYWORD,
      deadline: Date.now() + searchMs,
    }),
    // Every game and Roblox place already here, so nothing is added twice.
    readAllPages((from, to) =>
      supabase.from("games").select("roblox_url").order("id").range(from, to),
    ),
    readAllPages((from, to) =>
      supabase.from("roblox_stats").select("place_id").order("game_id").range(from, to),
    ),
    // Slop games deleted earlier (see deleteHiddenImports), so they aren't
    // added again. Fails softly if the table hasn't been created yet.
    readAllPages((from, to) =>
      supabase.from("roblox_import_skips").select("place_id").order("place_id").range(from, to),
    ),
  ]);
  if (gamesRes.error) throw new Error(gamesRes.error.message);

  const existing = new Set<number>();
  for (const g of gamesRes.data as { roblox_url: string | null }[]) {
    const id = placeIdFromUrl(g.roblox_url ?? "");
    if (id) existing.add(id);
  }
  for (const r of [...(statsRes.data ?? []), ...(skipsRes.data ?? [])] as { place_id: number | null }[]) {
    if (r.place_id) existing.add(Number(r.place_id));
  }

  const toAdd = found.games.filter((g) => !existing.has(g.placeId)).slice(0, room);
  const errors: { game: string; error: string }[] = [];
  const tagIds = new Map<string, number | null>();
  let imported = 0;
  const newGameIds: string[] = [];

  for (const game of toAdd) {
    const { data: row, error } = await supabase
      .from("games")
      .insert({
        developer_id: owner.id,
        title: game.name.trim().slice(0, 60) || "Untitled game",
        roblox_url: `https://www.roblox.com/games/${game.placeId}`,
        // Hidden until publishPendingImports has its Roblox numbers and
        // pictures, so it never shows up on the site empty.
        is_published: false,
        source: "roblox_import",
      })
      .select("id")
      .single();
    if (error || !row) {
      errors.push({ game: game.name, error: error?.message ?? "Insert failed" });
      continue;
    }
    imported++;
    newGameIds.push(row.id);

    // Save the IDs now so the sync doesn't need to look them up.
    await supabase
      .from("roblox_stats")
      .upsert({ game_id: row.id, place_id: game.placeId, universe_id: game.universeId });

    // Tag it with its Roblox genre (e.g. "Simulation"). Nice to have, so
    // a failure here doesn't stop the import.
    if (game.genre) {
      const tagId = await findOrCreateTag(supabase, game.genre, tagIds);
      if (tagId) {
        await supabase.from("game_tags").insert({ game_id: row.id, tag_id: tagId });
      }
    }
  }

  return {
    imported,
    newGameIds,
    searched: found.searched,
    smallGamesFound: found.games.length,
    // Small games left out by the slop filter (lib/game-quality.ts), by reason.
    skippedLowQuality: found.skipped,
    searchErrors: found.errors,
    maxVisits: maxVisits(),
    errors,
  };
}

type StatsForQuality = {
  game_id: string;
  name: string | null;
  description: string | null;
  visits: number | null;
  favorites: number | null;
  up_votes: number | null;
  down_votes: number | null;
  roblox_created_at: string | null;
  games: { title: string } | null;
};

/**
 * Hides imported games that fail the slop filter, going by their latest
 * Roblox numbers. Games people added themselves are never touched. The
 * daily job then deletes hidden imports (deleteHiddenImports). Needs the
 * secret-key client.
 */
export async function hideLowQualityImports(supabase: SupabaseClient) {
  const failing: string[] = [];
  const reasons: Partial<Record<SlopReason, number>> = {};
  const PAGE = 1000; // Supabase returns at most 1,000 rows per request
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("roblox_stats")
      .select(
        "game_id, name, description, visits, favorites, up_votes, down_votes, roblox_created_at, games!inner(title, source, is_published)",
      )
      .eq("games.source", "roblox_import")
      .eq("games.is_published", true)
      .order("game_id")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as unknown as StatsForQuality[];
    for (const r of rows) {
      // Not synced yet: wait for real numbers before judging it.
      if (r.visits === null || r.up_votes === null) continue;
      const [reason] = slopReasons(
        {
          name: r.name ?? r.games?.title ?? "",
          description: r.description,
          visits: Number(r.visits),
          favorites: r.favorites === null ? null : Number(r.favorites),
          upVotes: Number(r.up_votes),
          downVotes: r.down_votes === null ? null : Number(r.down_votes),
          createdAt: r.roblox_created_at,
        },
        // Already on Gamesprout: don't hide it just for being new.
        { checkAge: false },
      );
      if (reason) {
        failing.push(r.game_id);
        reasons[reason] = (reasons[reason] ?? 0) + 1;
      }
    }
    if (rows.length < PAGE) break;
  }

  let hidden = 0;
  for (let i = 0; i < failing.length; i += 100) {
    const { data, error } = await supabase
      .from("games")
      .update({ is_published: false })
      .in("id", failing.slice(i, i + 100))
      .eq("source", "roblox_import")
      .eq("is_published", true)
      .select("id");
    if (error) throw new Error(error.message);
    hidden += data?.length ?? 0;
  }
  return { hidden, reasons };
}

async function findOrCreateTag(
  supabase: SupabaseClient,
  name: string,
  cache: Map<string, number | null>,
) {
  const slug = slugify(name);
  if (cache.has(slug)) return cache.get(slug)!;

  let { data } = await supabase.from("tags").select("id").eq("slug", slug).maybeSingle();
  if (!data) {
    const res = await supabase.from("tags").insert({ name, slug }).select("id").maybeSingle();
    if (res.error) console.error(`Couldn't add tag ${name}:`, res.error.message);
    data = res.data;
  }
  const id = data ? Number(data.id) : null;
  cache.set(slug, id);
  return id;
}

// --- Publishing imported games once they have their Roblox info -----------

/**
 * Imported games waiting to be published: hidden, and never synced (no
 * Roblox numbers yet). Hidden games that were synced were hidden on
 * purpose (too big, or slop) and are left alone.
 */
async function pendingImportIds(supabase: SupabaseClient) {
  const res = await readAllPages((from, to) =>
    supabase
      .from("roblox_stats")
      .select("game_id, games!inner(source, is_published)")
      .is("visits", null)
      .eq("games.source", "roblox_import")
      .eq("games.is_published", false)
      .order("game_id")
      .range(from, to),
  );
  if (res.error) throw new Error(`Couldn't list waiting games: ${res.error.message}`);
  return (res.data as { game_id: string }[]).map((r) => r.game_id);
}

/**
 * Fills in Roblox info for imported games that are waiting, then publishes
 * the ones that are still small and pass the slop filter. Games Roblox
 * didn't answer for stay waiting and are tried again next run. Needs the
 * secret-key client.
 */
export async function publishPendingImports(supabase: SupabaseClient) {
  const ids = await pendingImportIds(supabase);
  if (!ids.length) return { waiting: 0, published: 0, rejected: 0, stillWaiting: 0 };

  await syncRobloxStats(supabase, ids);

  const { data, error } = await supabase
    .from("roblox_stats")
    .select("game_id, name, description, visits, favorites, up_votes, down_votes, roblox_created_at")
    .in("game_id", ids);
  if (error) throw new Error(error.message);

  const limit = maxVisits();
  const ready: string[] = [];
  let rejected = 0;
  let stillWaiting = 0;
  for (const r of (data ?? []) as Omit<StatsForQuality, "games">[]) {
    if (r.visits === null || r.up_votes === null) {
      stillWaiting++;
      continue;
    }
    const tooBig = Number(r.visits) >= limit;
    const [reason] = slopReasons(
      {
        name: r.name ?? "",
        description: r.description,
        visits: Number(r.visits),
        favorites: r.favorites === null ? null : Number(r.favorites),
        upVotes: Number(r.up_votes),
        downVotes: r.down_votes === null ? null : Number(r.down_votes),
        createdAt: r.roblox_created_at,
      },
      { checkAge: false },
    );
    // Rejected games keep their numbers, so they stop counting as waiting.
    if (tooBig || reason) rejected++;
    else ready.push(r.game_id);
  }

  let published = 0;
  for (let i = 0; i < ready.length; i += 100) {
    const res = await supabase
      .from("games")
      .update({ is_published: true })
      .in("id", ready.slice(i, i + 100))
      .eq("source", "roblox_import")
      .select("id");
    if (res.error) throw new Error(res.error.message);
    published += res.data?.length ?? 0;
  }
  return { waiting: ids.length, published, rejected, stillWaiting };
}

// --- Clearing out hidden imported games -------------------------------------

/**
 * Deletes imported games that are hidden (grew past the visit limit, or
 * failed the slop filter), along with their reviews, comments and stats.
 * Slop games are added to roblox_import_skips first so the import doesn't
 * bring them back. Games still waiting to be published (no Roblox numbers
 * yet) and games people added themselves are never touched. Needs the
 * secret-key client.
 */
export async function deleteHiddenImports(supabase: SupabaseClient) {
  const res = await readAllPages((from, to) =>
    supabase
      .from("roblox_stats")
      .select("game_id, place_id, visits, games!inner(source, is_published)")
      .not("visits", "is", null)
      .eq("games.source", "roblox_import")
      .eq("games.is_published", false)
      .order("game_id")
      .range(from, to),
  );
  if (res.error) throw new Error(`Couldn't list hidden games: ${res.error.message}`);
  const rows = res.data as { game_id: string; place_id: number | null; visits: number }[];
  if (!rows.length) return { deleted: 0, skipped: 0 };

  // Under the visit limit but hidden means it was hidden as slop.
  const limit = maxVisits();
  const slop = rows
    .filter((r) => r.place_id && Number(r.visits) < limit)
    .map((r) => ({ place_id: Number(r.place_id), reason: "slop (hidden by import)" }));
  if (slop.length) {
    const skip = await supabase
      .from("roblox_import_skips")
      .upsert(slop, { onConflict: "place_id", ignoreDuplicates: true });
    // Without the skip list they could be imported again, so keep them.
    if (skip.error) throw new Error(`Couldn't save the skip list: ${skip.error.message}`);
  }

  let deleted = 0;
  const ids = rows.map((r) => r.game_id);
  for (let i = 0; i < ids.length; i += 100) {
    const del = await supabase
      .from("games")
      .delete()
      .in("id", ids.slice(i, i + 100))
      .eq("source", "roblox_import")
      .eq("is_published", false)
      .select("id");
    if (del.error) throw new Error(`Couldn't delete hidden games: ${del.error.message}`);
    deleted += del.data?.length ?? 0;
  }
  return { deleted, skipped: slop.length };
}
