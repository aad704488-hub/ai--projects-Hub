-- Restrict administrative account-event records to active administrators.
alter table public.admin_account_events enable row level security;
drop policy if exists "Active administrators can read account events" on public.admin_account_events;
create policy "Active administrators can read account events"
on public.admin_account_events
for select
to authenticated
using (
  exists (
    select 1
    from public.profiles p
    where p.id = (select auth.uid())
      and p.role = 'admin'
      and p.account_status = 'active'
  )
);
revoke all on table public.admin_account_events from public, anon, authenticated;
grant select on table public.admin_account_events to authenticated;
