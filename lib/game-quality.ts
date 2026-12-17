// The "slop filter": which imported Roblox games are good enough to show on
// Gamesprout. The daily import skips games that fail any check, and the
// daily job hides imported games that fail one later (e.g. their rating
// drops). Games people add themselves are never checked here; admins
// review those.
//
// Change the numbers below to make the filter stricter or looser.

export const QUALITY = {
  // Enough thumbs up/down to judge the game by...
  minRatings: 20,
  // ...and most of them thumbs up.
  minLikePct: 70,
  // Players who liked it enough to favorite it, per 1,000 visits.
  // Copy-paste and clickbait games get visits but almost no favorites.
  minFavoritesPer1000Visits: 3,
  // A real description (letters, not just links, emojis or hashtags).
  minDescriptionLetters: 30,
  // Out for at least this long (brand-new games are often unfinished).
  // Only checked when importing, so a game already here isn't hidden
  // just for being new; a skipped one can be imported once it's older.
  minAgeDays: 14,
};

// Words that mark meme-spam, scams, free-item bait and cash grabs in a
// game's name.
const SPAM_WORDS = [
  "brainrot", "skibidi", "sigma", "rizz", "gyatt", "fanum", "mewing", "sahur",
  "tralalero", "free robux", "robux", "donate", "donation", "free admin", "ugc",
  "huss",
];
const SPAM_NAME = new RegExp(`\\b(${SPAM_WORDS.map((w) => w.replace(/ /g, "\\s*")).join("|")})\\b`, "i");

// Template names: "Untitled Game", "Builderman's Place", "+1 Speed Every Second".
const TEMPLATE_NAME = /^untitled\b|'s place\b|^place\s*\d*$|\+\s*1\b.*\bevery\s+(second|step|click|jump)|\bevery\s+second\s+you\b/i;

// Copies of Roblox mega-hits. The real ones have millions of visits, so a
// small game with one of these names is a knock-off ("Steal a Pet",
// "Jump to Steal SCP Monsters", "Grow a Farm", "Blox Fruits 2"...).
const HIT_COPY =
  /\b(steal\b|jump to ste[ae]l|grow an? |99 nights|dead rails|blox fruits?|adopt me|brookhaven|dress to impress|murder mystery 2|tower of hell|pet simulator|bee swarm|blade ball|royale high|da hood|build a boat|strongest battlegrounds|fisch\b)/i;

export type QualityInput = {
  name: string;
  description: string | null;
  visits: number | null;
  favorites: number | null;
  upVotes: number | null;
  downVotes: number | null;
  createdAt: string | null; // ISO date from Roblox
};

export type SlopReason =
  | "few ratings"
  | "low rating"
  | "few favorites"
  | "no description"
  | "spammy name"
  | "too new";

const DAY = 86_400_000;
const EMOJI = /\p{Extended_Pictographic}/gu;

// Letters left once links, hashtags and emojis are taken out.
function descriptionLetters(description: string | null) {
  return (description ?? "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/#\w+/g, "")
    .replace(/[^\p{L}]/gu, "").length;
}

function spammyName(name: string) {
  if (SPAM_NAME.test(name) || TEMPLATE_NAME.test(name) || HIT_COPY.test(name)) return true;
  if ((name.match(EMOJI) ?? []).length > 3) return true;
  // SHOUTING: mostly capital letters, in a name with a fair few letters.
  const letters = name.replace(/[^\p{L}]/gu, "");
  const caps = letters.replace(/[^\p{Lu}]/gu, "");
  return letters.length >= 12 && caps.length / letters.length > 0.8;
}

/** True when there are enough ratings and enough of them are thumbs up. */
export function passesRatings(up: number | null, down: number | null) {
  const u = up ?? 0;
  const d = down ?? 0;
  return u + d >= QUALITY.minRatings && (u / (u + d)) * 100 >= QUALITY.minLikePct;
}

/**
 * Why a game counts as slop; an empty list means it's fine.
 * checkAge: false for games already on Gamesprout (see minAgeDays).
 */
export function slopReasons(
  g: QualityInput,
  { checkAge = true, now = Date.now() }: { checkAge?: boolean; now?: number } = {},
): SlopReason[] {
  const reasons: SlopReason[] = [];
  const up = g.upVotes ?? 0;
  const down = g.downVotes ?? 0;
  if (up + down < QUALITY.minRatings) reasons.push("few ratings");
  else if ((up / (up + down)) * 100 < QUALITY.minLikePct) reasons.push("low rating");
  if (g.visits && g.visits > 0 && ((g.favorites ?? 0) / g.visits) * 1000 < QUALITY.minFavoritesPer1000Visits) {
    reasons.push("few favorites");
  }
  if (descriptionLetters(g.description) < QUALITY.minDescriptionLetters) reasons.push("no description");
  if (spammyName(g.name)) reasons.push("spammy name");
  const created = g.createdAt ? Date.parse(g.createdAt) : NaN;
  if (checkAge && Number.isFinite(created) && now - created < QUALITY.minAgeDays * DAY) {
    reasons.push("too new");
  }
  return reasons;
}
