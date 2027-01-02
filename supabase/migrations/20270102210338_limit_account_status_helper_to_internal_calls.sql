-- Prevent authenticated users from probing another account's active/suspended state.
-- RLS uses a no-argument helper bound to auth.uid(); internal backup jobs retain
-- access to the parameterized helper through their SECURITY DEFINER owner context.
create or replace function private.current_account_is_active()
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select auth.uid() is not null
     and private.account_is_active(auth.uid());
$function$;

revoke all on function private.account_is_active(uuid) from public, anon, authenticated;
revoke all on function private.current_account_is_active() from public, anon;
grant execute on function private.current_account_is_active() to authenticated;

alter policy "Users read own backup events" on public.account_backup_events
  using (user_id = (select auth.uid()) and (select private.current_account_is_active()));

alter policy "Users manage own backup settings" on public.account_backup_settings
  using (user_id = (select auth.uid()) and (select private.current_account_is_active()))
  with check (user_id = (select auth.uid()) and (select private.current_account_is_active()));

alter policy "Users can read their own account backups" on public.account_backups
  using (user_id = (select auth.uid()) and (select private.current_account_is_active()));

alter policy "Users can read their own project backups" on public.project_backups
  using (user_id = (select auth.uid()) and (select private.current_account_is_active()));

alter policy "Active users can create their own projects" on public.projects
  with check (user_id = (select auth.uid()) and (select private.current_account_is_active()));

alter policy "Active users can delete their own projects" on public.projects
  using (user_id = (select auth.uid()) and (select private.current_account_is_active()));

alter policy "Active users can read their own projects" on public.projects
  using (user_id = (select auth.uid()) and (select private.current_account_is_active()));

alter policy "Active users can update their own projects" on public.projects
  using (user_id = (select auth.uid()) and (select private.current_account_is_active()))
  with check (user_id = (select auth.uid()) and (select private.current_account_is_active()));

alter policy "Users create their own notifications" on public.user_notifications
  with check (user_id = (select auth.uid()) and (select private.current_account_is_active()));

alter policy "Users mark their own notifications read" on public.user_notifications
  using (user_id = (select auth.uid()) and (select private.current_account_is_active()))
  with check (user_id = (select auth.uid()) and (select private.current_account_is_active()));

alter policy "Users read their own notifications" on public.user_notifications
  using (user_id = (select auth.uid()) and (select private.current_account_is_active()));
