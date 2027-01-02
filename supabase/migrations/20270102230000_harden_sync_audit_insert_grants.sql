-- Restrict client inserts to business fields only.
-- IDs and timestamps remain database-generated; RLS still enforces row ownership.
begin;

revoke insert on table public.sync_monitor_events from public, anon, authenticated;
grant insert (user_id, event_type, message)
  on table public.sync_monitor_events to authenticated;

revoke insert on table public.sync_operation_audit from public, anon, authenticated;
grant insert (
  user_id,
  event_key,
  project_key,
  event_type,
  source,
  previous_version,
  new_version,
  result,
  reason_code
) on table public.sync_operation_audit to authenticated;

commit;
