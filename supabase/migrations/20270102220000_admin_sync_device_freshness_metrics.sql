create or replace function private.admin_sync_health_overview_impl()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  result jsonb;
begin
  if auth.uid() is null or not exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.role = 'admin'
      and p.account_status = 'active'
  ) then
    raise exception 'Administrator access required'
      using errcode = '42501';
  end if;

  select jsonb_build_object(
    'active_users',(select count(*) from public.profiles p where p.account_status = 'active'),
    'active_projects',(select count(*) from public.projects p where p.deleted_at is null),
    'deleted_projects',(select count(*) from public.projects p where p.deleted_at is not null),
    'projects_updated_24h',(select count(*) from public.projects p where p.deleted_at is null and p.updated_at >= now() - interval '24 hours'),
    'accounts_updated_15m',(select count(distinct p.user_id) from public.projects p where p.deleted_at is null and p.updated_at >= now() - interval '15 minutes'),
    'accounts_with_stale_projects_24h',(select count(*) from (select p.user_id from public.projects p where p.deleted_at is null group by p.user_id having max(p.updated_at) < now() - interval '24 hours') stale),
    'active_device_sessions',(select count(*) from public.sync_device_sessions s where s.ended_at is null and s.last_seen_at >= now() - interval '2 minutes'),
    'users_with_active_devices',(select count(distinct s.user_id) from public.sync_device_sessions s where s.ended_at is null and s.last_seen_at >= now() - interval '2 minutes'),
    'device_sessions_live_90s',(select count(*) from public.sync_device_sessions s where s.ended_at is null and s.last_seen_at >= now() - interval '90 seconds'),
    'device_sessions_stale_90s_15m',(select count(*) from public.sync_device_sessions s where s.ended_at is null and s.last_seen_at < now() - interval '90 seconds' and s.last_seen_at >= now() - interval '15 minutes'),
    'device_sessions_dormant_15m',(select count(*) from public.sync_device_sessions s where s.ended_at is null and s.last_seen_at < now() - interval '15 minutes'),
    'accounts_with_stale_device_sessions',(select count(distinct s.user_id) from public.sync_device_sessions s where s.ended_at is null and s.last_seen_at < now() - interval '90 seconds'),
    'device_sessions_ended_24h',(select count(*) from public.sync_device_sessions s where s.ended_at >= now() - interval '24 hours'),
    'device_sessions_total',(select count(*) from public.sync_device_sessions),
    'unread_notifications',(select count(*) from public.user_notifications n where n.read_at is null),
    'notifications_created_24h',(select count(*) from public.user_notifications n where n.created_at >= now() - interval '24 hours'),
    'sync_events_24h',(select count(*) from public.sync_monitor_events e where e.created_at >= now() - interval '24 hours'),
    'sync_failures_24h',(select count(*) from public.sync_monitor_events e where e.event_type = 'sync_failed' and e.created_at >= now() - interval '24 hours'),
    'sync_conflicts_24h',(select count(*) from public.sync_monitor_events e where e.event_type = 'conflict_detected' and e.created_at >= now() - interval '24 hours'),
    'last_cloud_update_at',(select max(p.updated_at) from public.projects p where p.deleted_at is null),
    'generated_at',now()
  ) into result;
  return result;
end;
$function$;
