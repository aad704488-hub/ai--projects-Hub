drop function if exists public.list_my_auth_audit_events();

create function public.list_my_auth_audit_events()
returns table (
  event_action text,
  event_at timestamptz,
  source_ip text,
  event_user_agent text
)
language sql
stable
security definer
set search_path = ''
as $function$
  select
    coalesce(a.payload ->> 'action', 'unknown') as event_action,
    a.created_at as event_at,
    nullif(a.ip_address, '') as source_ip,
    nullif(a.payload ->> 'user_agent', '') as event_user_agent
  from auth.audit_log_entries as a
  where auth.uid() is not null
    and a.payload ->> 'user_id' = auth.uid()::text
    and a.payload ->> 'action' in (
      'login','logout','invite_accepted','user_signedup','user_invited',
      'user_deleted','user_modified','user_recovery_requested',
      'user_reauthenticate_requested','user_confirmation_requested',
      'user_repeated_signup','user_updated_password','token_revoked',
      'token_refreshed','generate_recovery_codes','factor_in_progress',
      'factor_unenrolled','challenge_created','verification_attempted',
      'factor_deleted','recovery_codes_deleted','factor_updated',
      'mfa_code_login','identity_unlinked'
    )
  order by a.created_at desc
  limit 50;
$function$;

revoke all on function public.list_my_auth_audit_events() from public;
revoke all on function public.list_my_auth_audit_events() from anon;
grant execute on function public.list_my_auth_audit_events() to authenticated;
