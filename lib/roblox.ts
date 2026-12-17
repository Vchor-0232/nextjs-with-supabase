// Reads public game info from Roblox's web APIs (no login or API key).
// These are the same endpoints roblox.com uses; Roblox can change them, so
// every call checks its response and reports a readable error.

import { passesRatings, slopReasons, type SlopReason } from "@/lib/game-quality";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const BATCH = 50; // Roblox rejects more than 50 universe IDs per request
// Waits of 2s, 4s, 8s (or what Roblox asks) before giving up on a request.
const SYNC_RETRIES = 3;
const PLACE_ID = /roblox\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?games\/(\d+)/i;

export type RobloxGameInfo = {
  placeId: number;
  universeId: number;
  name: string;
  description: string | null;
  creatorName: string | null;
  visits: number;
  playing: number;
  favorites: number;
  upVotes: number;
  downVotes: number;
  iconUrl: string | null;
  screenshotUrls: string[];
  updatedAt: string | null;
  createdAt: string | null;
  maxPlayers: number | null;
  creatorId: number | null;
  creatorType: "User" | "Group" | null;
};

export type RobloxLookup =
  | { ok: true; info: RobloxGameInfo }
  | { ok: false; placeId: number | null; universeId: number | null; error: string };

// "https://www.roblox.com/games/920587237/Adopt-Me" -> 920587237
export function placeIdFromUrl(url: string): number | null {
  const match = url.match(PLACE_ID);
  return match ? Number(match[1]) : null;
}

// On "too many requests" (429), waits and tries again, up to `retries`
// times, waiting longer each time (or as long as Roblox asks).
async function getJson<T>(url: string, { retries = 1 }: { retries?: number } = {}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (res.status === 429 && attempt < retries) {
      const asked = Number(res.headers.get("retry-after"));
      const wait = Number.isFinite(asked) && asked > 0 ? asked * 1000 : 2000 * 2 ** attempt;
      await sleep(Math.min(wait, 15_000));
      continue;
    }
    if (!res.ok) {
      throw new Error(`Roblox returned ${res.status} for ${new URL(url).pathname}`);
    }
    return (await res.json()) as T;
  }
}

function chunk<T>(items: T[], size: number) {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// Roblox links point at a "place"; stats live on its "universe".
async function universeForPlace(placeId: number) {
  const data = await getJson<{ universeId: number | null }>(
    `https://apis.roblox.com/universes/v1/places/${placeId}/universe`,
    { retries: SYNC_RETRIES },
  );
  return data.universeId;
}

/**
 * Looks up Roblox info for each place ID. `knownUniverses` maps place IDs we
 * already resolved, which saves one request per game on later syncs.
 */
export async function fetchRobloxGames(
  placeIds: number[],
  knownUniverses: Map<number, number> = new Map(),
): Promise<Map<number, RobloxLookup>> {
  const results = new Map<number, RobloxLookup>();
  const universeByPlace = new Map<number, number>();

  // 1. Place -> universe, a few at a time to stay polite.
  const unique = [...new Set(placeIds)];
  for (const group of chunk(unique, 5)) {
    await Promise.all(
      group.map(async (placeId) => {
        const known = knownUniverses.get(placeId);
        if (known) {
          universeByPlace.set(placeId, known);
          return;
        }
        try {
          const universeId = await universeForPlace(placeId);
          if (universeId) universeByPlace.set(placeId, universeId);
          else
            results.set(placeId, {
              ok: false,
              placeId,
              universeId: null,
              error: "No Roblox game found for this link",
            });
        } catch (e) {
          results.set(placeId, {
            ok: false,
            placeId,
            universeId: null,
            error: e instanceof Error ? e.message : String(e),
          });
        }
      }),
    );
  }

  // 2. Stats, likes, icons and screenshots, 50 universes per request.
  const placeByUniverse = new Map(
    [...universeByPlace].map(([placeId, universeId]) => [universeId, placeId]),
  );

  for (const ids of chunk([...placeByUniverse.keys()], BATCH)) {
    const list = ids.join(",");
    try {
      // One request at a time, retrying when Roblox says "too many
      // requests", so a busy moment doesn't wipe out a whole batch.
      const games = await getJson<{ data: GameDetail[] }>(
        `https://games.roblox.com/v1/games?universeIds=${list}`,
        { retries: SYNC_RETRIES },
      );
      const votes = await getJson<{ data: { id: number; upVotes: number; downVotes: number }[] }>(
        `https://games.roblox.com/v1/games/votes?universeIds=${list}`,
        { retries: SYNC_RETRIES },
      );
      // Images are nice-to-have: carry on without them if Roblox refuses.
      const icons = await getJson<{
        data: { targetId: number; state: string; imageUrl: string | null }[];
      }>(
        `https://thumbnails.roblox.com/v1/games/icons?universeIds=${list}&size=512x512&format=Png&isCircular=false`,
        { retries: SYNC_RETRIES },
      ).catch(() => ({ data: [] as { targetId: number; state: string; imageUrl: string | null }[] }));
      const shots = await getJson<{
        data: {
          universeId: number;
          thumbnails: { state: string; imageUrl: string | null }[] | null;
        }[];
      }>(
        `https://thumbnails.roblox.com/v1/games/multiget/thumbnails?universeIds=${list}&countPerUniverse=3&size=768x432&format=Png&defaults=false`,
        { retries: SYNC_RETRIES },
      ).catch(() => ({
        data: [] as { universeId: number; thumbnails: { state: string; imageUrl: string | null }[] | null }[],
      }));

      const voteById = new Map((votes.data ?? []).map((v) => [v.id, v]));
      const iconById = new Map(
        (icons.data ?? [])
          .filter((i) => i.state === "Completed" && i.imageUrl)
          .map((i) => [i.targetId, i.imageUrl as string]),
      );
      const shotsById = new Map(
        (shots.data ?? []).map((s) => [
          s.universeId,
          // Roblox sends null instead of [] for some games.
          (s.thumbnails ?? [])
            .filter((t) => t.state === "Completed" && t.imageUrl)
            .map((t) => t.imageUrl as string),
        ]),
      );
      const gameById = new Map((games.data ?? []).map((g) => [g.id, g]));

      for (const universeId of ids) {
        const placeId = placeByUniverse.get(universeId)!;
        const g = gameById.get(universeId);
        if (!g) {
          results.set(placeId, {
            ok: false,
            placeId,
            universeId,
            error: "Roblox didn't return this game (it may be private or deleted)",
          });
          continue;
        }
        const v = voteById.get(universeId);
        results.set(placeId, {
          ok: true,
          info: {
            placeId,
            universeId,
            name: g.name,
            description: g.description?.slice(0, 2000) || null,
            creatorName: g.creator?.name ?? null,
            visits: g.visits ?? 0,
            playing: g.playing ?? 0,
            favorites: g.favoritedCount ?? 0,
            upVotes: v?.upVotes ?? 0,
            downVotes: v?.downVotes ?? 0,
            iconUrl: iconById.get(universeId) ?? null,
            screenshotUrls: shotsById.get(universeId) ?? [],
            updatedAt: g.updated ?? null,
            createdAt: g.created ?? null,
            maxPlayers: g.maxPlayers ?? null,
            creatorId: g.creator?.id ?? null,
            creatorType:
              g.creator?.type === "User" || g.creator?.type === "Group" ? g.creator.type : null,
          },
        });
      }
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      for (const universeId of ids) {
        const placeId = placeByUniverse.get(universeId)!;
        results.set(placeId, { ok: false, placeId, universeId, error });
      }
    }
  }

  return results;
}

type GameDetail = {
  id: number;
  name: string;
  description?: string | null;
  creator?: { id?: number; name?: string; type?: string };
  visits?: number;
  playing?: number;
  favoritedCount?: number;
  updated?: string;
  created?: string;
  maxPlayers?: number;
};

// --- Finding small Roblox games to import ------------------------------------

export type SmallRobloxGame = {
  universeId: number;
  placeId: number;
  name: string;
  visits: number;
  playing: number;
  genre: string | null;
  keyword: string;
};

type SearchGame = {
  universeId: number;
  rootPlaceId: number;
  name: string;
  playerCount?: number;
  totalUpVotes?: number;
  totalDownVotes?: number;
  isSponsored?: boolean;
  contentMaturity?: string;
};

// Many Gamesprout users are kids, so only import games Roblox rates
// "Minimal" or "Mild". Sponsored (paid) placements are skipped too.
const ALLOWED_MATURITY = new Set(["minimal", "mild"]);

/**
 * Searches Roblox (the same search as roblox.com) for each keyword and keeps
 * games with fewer than `maxVisits` total visits. Roblox's charts only list
 * huge games, so search is the way to find small ones.
 *
 * Low-quality games ("slop") are skipped: see lib/game-quality.ts.
 * `skipped` counts them, by the first reason each one failed.
 */
export async function searchSmallRobloxGames({
  keywords,
  maxVisits,
  pagesPerKeyword = 2,
  deadline,
}: {
  keywords: string[];
  maxVisits: number;
  pagesPerKeyword?: number;
  deadline: number; // Date.now() value to stop searching at
}): Promise<{
  games: SmallRobloxGame[];
  searched: string[];
  errors: string[];
  skipped: Partial<Record<SlopReason, number>>;
}> {
  const sessionId = crypto.randomUUID();
  const candidates = new Map<number, SearchGame & { keyword: string }>();
  const searched: string[] = [];
  const errors: string[] = [];

  for (const keyword of keywords) {
    if (Date.now() > deadline) break;
    let pageToken = "";
    for (let page = 0; page < pagesPerKeyword && Date.now() < deadline; page++) {
      const url =
        `https://apis.roblox.com/search-api/omni-search?searchQuery=${encodeURIComponent(keyword)}` +
        `&sessionId=${sessionId}&pageType=all` +
        (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "");
      let data: {
        searchResults?: { contentGroupType?: string; contents?: SearchGame[] }[];
        nextPageToken?: string;
      } | null = null;
      // Search is rate limited. Wait and retry a couple of times, then
      // move on with whatever we've found so far.
      // A short wait and one retry, then move on to the next keyword rather
      // than spend the run waiting on one.
      for (let attempt = 0; attempt < 2 && !data && Date.now() < deadline; attempt++) {
        try {
          data = await getJson(url);
        } catch (e) {
          errors.push(`${keyword}: ${e instanceof Error ? e.message : String(e)}`);
          if (attempt === 0) await sleep(2500);
        }
      }
      if (!data) break;
      for (const group of data.searchResults ?? []) {
        if (group.contentGroupType !== "Game") continue;
        for (const g of group.contents ?? []) {
          const up = g.totalUpVotes ?? 0;
          const down = g.totalDownVotes ?? 0;
          if (g.isSponsored || !g.rootPlaceId || candidates.has(g.rootPlaceId)) continue;
          if (!ALLOWED_MATURITY.has((g.contentMaturity ?? "").toLowerCase())) continue;
          // Too few ratings or too many thumbs-down: no need to look closer.
          if (!passesRatings(up, down)) continue;
          candidates.set(g.rootPlaceId, { ...g, keyword });
        }
      }
      pageToken = data.nextPageToken ?? "";
      await sleep(1200); // search is rate limited; go slowly
      if (!pageToken) break;
    }
    searched.push(keyword);
  }

  // Search results don't include visits, favorites, description or genre,
  // so look those up. If Roblox refuses one batch (it rate limits), keep the
  // games from the other batches instead of losing the whole run.
  const games: SmallRobloxGame[] = [];
  const skipped: Partial<Record<SlopReason, number>> = {};
  for (const group of chunk([...candidates.values()], BATCH)) {
    let details: { data: (GameDetail & { genre_l1?: string; genre?: string })[] };
    try {
      details = await getJson(
        `https://games.roblox.com/v1/games?universeIds=${group.map((g) => g.universeId).join(",")}`,
      );
    } catch (e) {
      errors.push(`game details: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    const byUniverse = new Map(details.data.map((d) => [d.id, d]));
    for (const g of group) {
      const d = byUniverse.get(g.universeId);
      if (!d || (d.visits ?? Infinity) >= maxVisits) continue;
      const [reason] = slopReasons({
        name: d.name ?? g.name,
        description: d.description ?? null,
        visits: d.visits ?? null,
        favorites: d.favoritedCount ?? null,
        upVotes: g.totalUpVotes ?? null,
        downVotes: g.totalDownVotes ?? null,
        createdAt: d.created ?? null,
      });
      if (reason) {
        skipped[reason] = (skipped[reason] ?? 0) + 1;
        continue;
      }
      const genre = d.genre_l1 || (d.genre && d.genre !== "All" ? d.genre : null);
      games.push({
        universeId: g.universeId,
        placeId: g.rootPlaceId,
        name: g.name,
        visits: d.visits ?? 0,
        playing: d.playing ?? g.playerCount ?? 0,
        genre: genre ?? null,
        keyword: g.keyword,
      });
    }
  }
  return { games, searched, errors, skipped };
}

// --- Checking who owns a game (Developer page) --------------------------------

/**
 * True when the Roblox user made the game themselves, or owns the group
 * that made it. (Roblox doesn't publicly show other group roles' rights, so
 * group games must be submitted by the group's owner.)
 */
export async function ownsRobloxGame(info: RobloxGameInfo, robloxUserId: number) {
  if (info.creatorType === "User") return info.creatorId === robloxUserId;
  if (info.creatorType === "Group" && info.creatorId) {
    const group = await getJson<{ owner?: { userId?: number } | null }>(
      `https://groups.roblox.com/v1/groups/${info.creatorId}`,
    );
    return group.owner?.userId === robloxUserId;
  }
  return false;
}
