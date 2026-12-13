import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Narrow, PageTitle } from "@/components/home/app-chrome";
import {
  AddGameForm,
  ConnectedBadge,
  ConnectRoblox,
  DisconnectButton,
  ImportGamesButton,
  ReviewButtons,
  SectionHeading,
} from "@/components/developer/developer-ui";
import { robloxOAuthConfig } from "@/lib/roblox-oauth";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";

// Anyone signed in can add a Roblox game here, whether or not they made it;
// it shows on Gamesprout once an admin approves it. Connecting a Roblox
// account is optional: games the person owns are marked "Owner verified".

// The admin "Import more games now" button can search for up to a minute.
export const maxDuration = 60;

const ERRORS: Record<string, string> = {
  cancelled: "Roblox sign-in was cancelled.",
  expired: "That sign-in took too long or was already used. Please try again.",
  roblox: "Roblox didn't confirm the sign-in. Please try again.",
  taken: "That Roblox account is already connected to another Gamesprout account.",
  server: "Something went wrong saving the connection. Please try again.",
  not_set_up: "Roblox sign-in isn't switched on for Gamesprout yet.",
};

type Submission = {
  game_id: string;
  status: "pending" | "approved" | "rejected";
  submitted_at: string;
  contact_email?: string;
  owner_verified?: boolean;
  games: { title: string } | null;
};

// Games waiting for review, oldest first. owner_verified comes with the
// 2026-12-12 database update; until that's been run, load without it.
async function loadReviewQueue(supabase: Awaited<ReturnType<typeof createClient>>) {
  const columns = "game_id, status, submitted_at, contact_email, games(title)";
  const pending = (select: string) =>
    supabase
      .from("game_submissions")
      .select(select)
      .eq("status", "pending")
      .order("submitted_at", { ascending: true });
  const res = await pending(`${columns}, owner_verified`);
  const missingColumn =
    res.error &&
    (res.error.code === "42703" || res.error.code === "PGRST204") &&
    res.error.message.includes("owner_verified");
  return missingColumn ? pending(columns) : res;
}

const STATUS_STYLE = {
  pending: "bg-white/20 text-white/80",
  approved: "bg-[#ffcc00] text-black",
  rejected: "bg-red-950 text-red-200",
};

async function Developer({
  searchParams,
}: {
  searchParams: Promise<{ connected?: string; error?: string }>;
}) {
  const query = await searchParams;
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims) redirect("/auth/login");
  const me = data.claims.sub;

  const [linkRes, tagsRes, mineRes, profileRes] = await Promise.all([
    supabase
      .from("roblox_accounts")
      .select("roblox_username, roblox_display_name")
      .eq("user_id", me)
      .maybeSingle(),
    supabase.from("tags").select("name").order("name"),
    supabase
      .from("game_submissions")
      .select("game_id, status, submitted_at, games(title)")
      .eq("user_id", me)
      .order("submitted_at", { ascending: false }),
    supabase.from("profiles").select("is_admin").eq("id", me).maybeSingle(),
  ]);

  // The 2026-11-14 database update adds the tables this page uses.
  if (linkRes.error) {
    return (
      <>
        <PageTitle>Add Game</PageTitle>
        <p className="rounded-[16px] border border-[#4d62db]/85 bg-[#4d62db]/20 px-3.5 py-2 text-[13px]">
          The Developer page is almost ready: it needs the latest database update
          (supabase/migrations/20261114000000_charts_search_developers.sql).
        </p>
      </>
    );
  }

  const link = linkRes.data;
  const isAdmin = Boolean(profileRes.data?.is_admin);
  const [queueRes, libraryRes] = isAdmin
    ? await Promise.all([
        loadReviewQueue(supabase),
        supabase.from("games").select("id", { count: "exact", head: true }).eq("is_published", true),
      ])
    : [null, null];
  const mine = (mineRes.data ?? []) as unknown as Submission[];
  const queue = (queueRes?.data ?? []) as unknown as Submission[];

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <PageTitle>Add Game</PageTitle>
        {link && <ConnectedBadge username={link.roblox_username} />}
      </div>
      <p className="mb-3 text-[13px] font-semibold text-white/60">
        Know a fun Roblox game? Add it to Gamesprout. You don&apos;t have to be the one who made
        it. We check every game before it goes live.
      </p>

      {query.error && (
        <p role="alert" className="mb-2.5 rounded-[16px] bg-red-950/70 px-3 py-2 text-[13px] font-semibold text-red-100">
          {ERRORS[query.error] ?? ERRORS.server}
        </p>
      )}
      {query.connected && link && (
        <p role="status" className="mb-2.5 rounded-[16px] border border-[#4d62db]/85 bg-[#4d62db]/20 px-3.5 py-2 text-[13px] font-semibold">
          Connected to Roblox as @{link.roblox_username}. Games you own will show as Owner verified.
        </p>
      )}

      <AddGameForm tags={(tagsRes.data ?? []).map((t: { name: string }) => t.name)} />

      {mine.length > 0 && (
        <section className="mt-6 flex flex-col gap-2">
          <SectionHeading title={`Games you added (${mine.length})`} />
          <ul className="flex flex-col gap-2">
            {mine.map((s) => (
              <li key={s.game_id} className="flex items-center gap-3 rounded-[16px] border border-white/10 bg-white/[0.07] px-3 py-2.5">
                <Link href={`/games/${s.game_id}`} className="min-w-0 flex-1 truncate text-sm font-extrabold hover:underline">
                  {s.games?.title ?? "Game"}
                </Link>
                <span className={cn("shrink-0 rounded-full px-2.5 py-0.5 text-xs font-extrabold capitalize", STATUS_STYLE[s.status])}>
                  {s.status === "pending" ? "In review" : s.status}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {link ? (
        <div className="mt-6 flex justify-center">
          <DisconnectButton />
        </div>
      ) : (
        <div className="mt-6">
          <ConnectRoblox available={robloxOAuthConfig() !== null} />
        </div>
      )}

      {isAdmin && (
        <section className="mt-8 flex flex-col gap-2">
          <SectionHeading title="Game library" right="Admins only" />
          <div className="flex flex-col gap-3 rounded-[16px] border border-white/10 bg-white/[0.07] p-3.5">
            <p className="text-[13px] font-semibold text-white/70">
              <span className="text-lg font-black text-white">{libraryRes?.count ?? "—"}</span> games
              on Gamesprout. The daily update adds more each morning; this searches Roblox for small
              games right now.
            </p>
            <ImportGamesButton />
          </div>
        </section>
      )}

      {isAdmin && (
        <section className="mt-8 flex flex-col gap-2">
          <SectionHeading title={`Review queue (${queue.length})`} right="Admins only" />
          {queue.length === 0 ? (
            <p className="rounded-[16px] border border-white/10 bg-white/[0.07] p-4 text-center text-[13px] text-white/60">
              Nothing waiting for review.
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {queue.map((s) => (
                <li key={s.game_id} className="flex items-center gap-3 rounded-[16px] border border-white/10 bg-white/[0.07] px-3 py-2.5">
                  <span className="min-w-0 flex-1">
                    <Link href={`/games/${s.game_id}`} className="block truncate text-sm font-extrabold hover:underline">
                      {s.games?.title ?? "Game"}
                    </Link>
                    <span className="block truncate text-xs text-white/60">
                      {s.owner_verified && <span className="font-extrabold text-[#ffcc00]">Owner verified · </span>}
                      {s.contact_email}
                    </span>
                  </span>
                  <ReviewButtons gameId={s.game_id} />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}

export default function DeveloperPage({
  searchParams,
}: {
  searchParams: Promise<{ connected?: string; error?: string }>;
}) {
  return (
    <Narrow>
      <Suspense fallback={<div className="h-96 animate-pulse rounded-[16px] bg-white/[0.07]" />}>
        <Developer searchParams={searchParams} />
      </Suspense>
    </Narrow>
  );
}
