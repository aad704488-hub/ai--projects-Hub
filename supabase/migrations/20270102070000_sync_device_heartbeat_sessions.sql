create table if not exists public.sync_device_sessions (
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  device_label text not null default 'متصفح الويب'
    check (device_label = 'متصفح الويب'),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  ended_at timestamptz,
  primary key (user_id, session_id)
);
create index if not exists sync_device_sessions_user_last_seen_idx
  on public.sync_device_sessions(user_id, last_seen_at desc);
alter table public.sync_device_sessions enable row level security;
drop policy if exists "Users read own device sessions" on public.sync_device_sessions;
create policy "Users read own device sessions"
  on public.sync_device_sessions for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists "Users insert own device sessions" on public.sync_device_sessions;
create policy "Users insert own device sessions"
  on public.sync_device_sessions for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists "Users update own device sessions" on public.sync_device_sessions;
create policy "Users update own device sessions"
  on public.sync_device_sessions for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists "Users delete own device sessions" on public.sync_device_sessions;
create policy "Users delete own device sessions"
  on public.sync_device_sessions for delete to authenticated
  using ((select auth.uid()) = user_id);
revoke all on public.sync_device_sessions from anon, public;
grant select, insert, update, delete on public.sync_device_sessions to authenticated;
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname='supabase_realtime' and schemaname='public' and tablename='sync_device_sessions'
  ) then
    alter publication supabase_realtime add table public.sync_device_sessions;
  end if;
end $$;