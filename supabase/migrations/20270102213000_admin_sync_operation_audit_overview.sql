-- Admin-only aggregate overview for successful synchronization recovery decisions.
-- No user IDs, project identifiers, or project payloads leave the database.
create or replace function private.admin_sync_operation_audit_overview_impl()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  result jsonb;
begin
  if (select auth.uid()) is null or not exists (
    select 1
    from public.profiles p
    where p.id = (select auth.uid())
      and p.role = 'admin'
      and p.account_status = 'active'
  ) then
    raise exception 'Administrator access required'
      using errcode = '42501';
  end if;

  with recent as (
    select a.user_id,a.event_type,a.created_at
    from public.sync_operation_audit a
    where a.created_at >= now() - interval '7 days'
  ),
  daily as (
    select days.day::date as day, count(r.created_at)::bigint as operations
    from generate_series(current_date - 6,current_date,interval '1 day') as days(day)
    left join recent r
      on r.created_at >= days.day
     and r.created_at < days.day + interval '1 day'
    group by days.day
    order by days.day
  )
  select jsonb_build_object(
    'generated_at', now(),
    'total_operations', (select count(*) from public.sync_operation_audit),
    'operations_24h', (select count(*) from recent where created_at >= now() - interval '24 hours'),
    'accounts_24h', (select count(distinct user_id) from recent where created_at >= now() - interval '24 hours'),
    'operations_7d', (select count(*) from recent),
    'accounts_7d', (select count(distinct user_id) from recent),
    'cloud_resolutions_24h', (select count(*) from recent where event_type = 'conflict_cloud' and created_at >= now() - interval '24 hours'),
    'local_resolutions_24h', (select count(*) from recent where event_type = 'conflict_local' and created_at >= now() - interval '24 hours'),
    'merges_24h', (select count(*) from recent where event_type = 'conflict_merge' and created_at >= now() - interval '24 hours'),
    'archive_restores_24h', (select count(*) from recent where event_type = 'archive_restore' and created_at >= now() - interval '24 hours'),
    'latest_operation_at', (select max(created_at) from public.sync_operation_audit),
    'daily_trend', coalesce(
      (select jsonb_agg(jsonb_build_object('day',d.day,'operations',d.operations) order by d.day) from daily d),
      '[]'::jsonb
    )
  ) into result;

  return result;
end;
$function$;

revoke all on function private.admin_sync_operation_audit_overview_impl() from public, anon, authenticated;
grant execute on function private.admin_sync_operation_audit_overview_impl() to authenticated;

create or replace function public.admin_sync_operation_audit_overview()
returns jsonb
language sql
security invoker
set search_path = ''
as $function$
  select private.admin_sync_operation_audit_overview_impl();
$function$;

revoke all on function public.admin_sync_operation_audit_overview() from public, anon;
grant execute on function public.admin_sync_operation_audit_overview() to authenticated;
