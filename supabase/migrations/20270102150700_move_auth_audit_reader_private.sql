-- Keep the authenticated user's Auth audit reader behind a private SECURITY DEFINER implementation.
-- The public RPC remains compatible with the frontend but runs as SECURITY INVOKER.

begin;

alter function public.list_my_auth_audit_events() set schema private;

create function public.list_my_auth_audit_events()
returns table (
  event_action text,
  event_at timestamptz,
  source_ip text,
  event_user_agent text
)
language sql
stable
security invoker
set search_path = ''
as $function$
  select *
  from private.list_my_auth_audit_events();
$function$;

revoke all on function private.list_my_auth_audit_events() from public, anon;
grant execute on function private.list_my_auth_audit_events() to authenticated, service_role;

revoke all on function public.list_my_auth_audit_events() from public, anon;
grant execute on function public.list_my_auth_audit_events() to authenticated, service_role;

commit;
