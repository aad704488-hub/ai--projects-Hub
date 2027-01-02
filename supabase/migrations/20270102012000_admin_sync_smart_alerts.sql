create or replace function private.admin_sync_alerts_overview_impl()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  result jsonb;
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin' and p.account_status = 'active'
  ) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
  with failed_accounts as (
    select e.user_id, count(*)::bigint as event_count, max(e.created_at) as latest_at
    from public.sync_monitor_events e
    where e.event_type = 'sync_failed' and e.created_at >= now() - interval '30 minutes'
    group by e.user_id having count(*) >= 3
  ),
  conflict_accounts as (
    select e.user_id, count(*)::bigint as event_count, max(e.created_at) as latest_at
    from public.sync_monitor_events e
    where e.event_type = 'conflict_detected' and e.created_at >= now() - interval '60 minutes'
    group by e.user_id having count(*) >= 2
  ),
  latest_offline as (
    select distinct on (e.user_id) e.user_id, e.created_at as latest_at
    from public.sync_monitor_events e
    where e.event_type = 'network_offline' and e.created_at >= now() - interval '15 minutes'
    order by e.user_id, e.created_at desc
  ),
  offline_accounts as (
    select o.user_id, 1::bigint as event_count, o.latest_at
    from latest_offline o
    where not exists (
      select 1 from public.sync_monitor_events online_event
      where online_event.user_id = o.user_id and online_event.event_type = 'network_online'
        and online_event.created_at > o.latest_at
    )
  ),
  alert_rows as (
    select 'repeated_failures'::text as alert_type, 'critical'::text as severity,
      count(*)::bigint as affected_accounts, coalesce(sum(f.event_count),0)::bigint as event_count, max(f.latest_at) as latest_at
    from failed_accounts f having count(*) > 0
    union all
    select 'repeated_conflicts', 'warning', count(*)::bigint, coalesce(sum(c.event_count),0)::bigint, max(c.latest_at)
    from conflict_accounts c having count(*) > 0
    union all
    select 'unresolved_offline', 'warning', count(*)::bigint, coalesce(sum(o.event_count),0)::bigint, max(o.latest_at)
    from offline_accounts o having count(*) > 0
  )
  select jsonb_build_object(
    'generated_at', now(),
    'total_alert_types', count(*),
    'total_affected_accounts', coalesce(sum(a.affected_accounts),0),
    'alerts', coalesce(jsonb_agg(jsonb_build_object(
      'alert_type', a.alert_type, 'severity', a.severity,
      'affected_accounts', a.affected_accounts, 'event_count', a.event_count, 'latest_at', a.latest_at
    ) order by case a.severity when 'critical' then 0 else 1 end, a.alert_type), '[]'::jsonb)
  ) into result from alert_rows a;
  return result;
end;
$function$;

revoke all on function private.admin_sync_alerts_overview_impl() from public, anon;
grant execute on function private.admin_sync_alerts_overview_impl() to authenticated, service_role;

create or replace function public.admin_sync_alerts_overview()
returns jsonb language sql set search_path = ''
as $function$ select private.admin_sync_alerts_overview_impl(); $function$;

revoke all on function public.admin_sync_alerts_overview() from public, anon;
grant execute on function public.admin_sync_alerts_overview() to authenticated, service_role;
