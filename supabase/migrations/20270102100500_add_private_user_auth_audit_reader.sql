create or replace function public.list_my_auth_audit_events()
returns table (event_action text, event_at timestamptz, source_ip text)
language sql stable security definer set search_path = ''
as $function$
  select coalesce(a.payload ->> 'action', 'unknown'), a.created_at, nullif(a.ip_address, '')
  from auth.audit_log_entries as a
  where auth.uid() is not null
    and a.payload ->> 'user_id' = auth.uid()::text
    and a.payload ->> 'action' in ('login','logout','token_refreshed','mfa_code_login','verification_attempted','user_recovery_requested')
  order by a.created_at desc limit 50;
$function$;
revoke all on function public.list_my_auth_audit_events() from public;
revoke all on function public.list_my_auth_audit_events() from anon;
grant execute on function public.list_my_auth_audit_events() to authenticated;
