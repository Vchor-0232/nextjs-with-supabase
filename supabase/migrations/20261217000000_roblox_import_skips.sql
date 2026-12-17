-- Roblox games the import has turned down as slop. Hidden imported games are
-- now deleted each day (see deleteHiddenImports in lib/roblox-import.ts),
-- so this remembers which places not to import again.
-- Run once in Supabase: SQL Editor > New query > paste > Run.
-- Games hidden for growing past the visit limit aren't listed here: the
-- import's search already skips big games, and they can come back if the
-- limit (ROBLOX_MAX_VISITS) is raised.
create table if not exists public.roblox_import_skips (
  place_id bigint primary key,
  reason text,
  created_at timestamptz not null default now()
);

-- Only the server (with the secret key) reads or writes this table.
alter table public.roblox_import_skips enable row level security;
revoke all on public.roblox_import_skips from anon, authenticated;
