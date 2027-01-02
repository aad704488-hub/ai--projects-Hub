-- Preserve the existing owner and active-account checks while evaluating stable
-- authentication helpers once per statement instead of once per candidate row.

begin;

drop policy if exists "Users read own backup events" on public.account_backup_events;
create policy "Users read own backup events"
on public.account_backup_events
for select
to authenticated
using (
  (select auth.uid()) = user_id
  and (select private.account_is_active((select auth.uid())))
);

drop policy if exists "Users manage own backup settings" on public.account_backup_settings;
create policy "Users manage own backup settings"
on public.account_backup_settings
for all
to authenticated
using (
  (select auth.uid()) = user_id
  and (select private.account_is_active((select auth.uid())))
)
with check (
  (select auth.uid()) = user_id
  and (select private.account_is_active((select auth.uid())))
);

drop policy if exists "Users can read their own account backups" on public.account_backups;
create policy "Users can read their own account backups"
on public.account_backups
for select
to authenticated
using (
  (select auth.uid()) = user_id
  and (select private.account_is_active((select auth.uid())))
);

drop policy if exists "Users can read their own project backups" on public.project_backups;
create policy "Users can read their own project backups"
on public.project_backups
for select
to authenticated
using (
  (select auth.uid()) = user_id
  and (select private.account_is_active((select auth.uid())))
);

commit;
