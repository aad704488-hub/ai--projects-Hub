-- Aggregate-only cloud activity health metrics for active administrators.
-- No project payloads, names, emails, or per-user activity rows are returned.
begin;
create or replace function private.admin_sync_health_overview_impl()
returns jsonb language plpgsql security definer set search_path = ''
as $function$
declare result jsonb;
begin
  if auth.uid() is null or not exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin' and p.account_status = 'active'
  ) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'active_users',(select count(*) from public.profiles p where p.account_status = 'active'),
    'active_projects',(select count(*) from public.projects p where p.deleted_at is null),
    'deleted_projects',(select count(*) from public.projects p where p.deleted_at is not null),
    'projects_updated_24h',(select count(*) from public.projects p where p.deleted_at is null and p.updated_at >= now()-interval '24 hours'),
    'accounts_updated_15m',(select count(distinct p.user_id) from public.projects p where p.deleted_at is null and p.updated_at >= now()-interval '15 minutes'),
    'accounts_with_stale_projects_24h',(select count(*) from (
      select p.user_id from public.projects p where p.deleted_at is null group by p.user_id
      having max(p.updated_at) < now()-interval '24 hours'
    ) stale),
    'last_cloud_update_at',(select max(p.updated_at) from public.projects p where p.deleted_at is null),
    'generated_at',now()
  ) into result;
  return result;
end;
$function$;
revoke all on function private.admin_sync_health_overview_impl() from public, anon;
grant execute on function private.admin_sync_health_overview_impl() to authenticated, service_role;
create or replace function public.admin_sync_health_overview()
returns jsonb language sql security invoker set search_path = ''
as $wrapper$ select private.admin_sync_health_overview_impl(); $wrapper$;
revoke all on function public.admin_sync_health_overview() from public, anon;
grant execute on function public.admin_sync_health_overview() to authenticated, service_role;
grant usage on schema private to authenticated;
commit;
