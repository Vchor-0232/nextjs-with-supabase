-- Anyone signed in can now add a Roblox game, not just the person who made it.
-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- The site works before this is run; it just can't show "Owner verified"
-- in the review queue until then.

-- 1. Remember whether the person who added a game owns it on Roblox (they
--    connected their Roblox account and Roblox says it's theirs), so
--    reviewers can see it.
alter table public.game_submissions
  add column if not exists owner_verified boolean not null default false;

-- 2. Only the server (with the secret key) adds, changes or publishes games
--    and their tags. Now that anyone can add a game, this makes sure nobody
--    can switch on a game they added without an admin approving it.
--    Nothing in the app writes these tables from the browser.
--    (To undo: grant insert, update, delete on public.games, public.tags,
--    public.game_tags to anon, authenticated;)
revoke insert, update, delete on public.games, public.tags, public.game_tags from anon, authenticated;
