create table if not exists public.sync_monitor_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  event_type text not null check (event_type in ('sync_succeeded','sync_failed','conflict_detected','network_offline','network_online')),
  message text not null check (char_length(message) between 1 and 300),
  created_at timestamptz not null default now()
);
create index if not exists sync_monitor_events_user_created_idx
  on public.sync_monitor_events(user_id, created_at desc);
alter table public.sync_monitor_events enable row level security;
drop policy if exists "Users read own sync monitor events" on public.sync_monitor_events;
create policy "Users read own sync monitor events"
  on public.sync_monitor_events for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists "Users insert own sync monitor events" on public.sync_monitor_events;
create policy "Users insert own sync monitor events"
  on public.sync_monitor_events for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists "Users delete own sync monitor events" on public.sync_monitor_events;
create policy "Users delete own sync monitor events"
  on public.sync_monitor_events for delete to authenticated
  using ((select auth.uid()) = user_id);
revoke all on public.sync_monitor_events from anon, public;
grant select, insert, delete on public.sync_monitor_events to authenticated;
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname='supabase_realtime' and schemaname='public' and tablename='sync_monitor_events'
  ) then
    alter publication supabase_realtime add table public.sync_monitor_events;
  end if;
end $$;