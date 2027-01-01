create schema if not exists private;

create or replace function private.my_security_sessions_impl()
returns table (session_id uuid,created_at timestamptz,updated_at timestamptz,refreshed_at timestamp,not_after timestamptz,user_agent text,ip_address text,assurance_level text,is_current boolean)
language plpgsql stable security definer set search_path=''
as $$
declare v_uid uuid := auth.uid();
begin
 if v_uid is null then raise exception 'AUTHENTICATION_REQUIRED'; end if;
 return query
 select s.id,s.created_at,s.updated_at,s.refreshed_at,s.not_after,s.user_agent,s.ip::text,s.aal::text,s.id::text=(auth.jwt()->>'session_id')
 from auth.sessions s where s.user_id=v_uid
 order by s.refreshed_at desc nulls last,s.updated_at desc limit 100;
end;
$$;
revoke all on function private.my_security_sessions_impl() from public,anon;
grant usage on schema private to authenticated;
grant execute on function private.my_security_sessions_impl() to authenticated;

create or replace function public.list_my_security_sessions()
returns table (session_id uuid,created_at timestamptz,updated_at timestamptz,refreshed_at timestamp,not_after timestamptz,user_agent text,ip_address text,assurance_level text,is_current boolean)
language sql stable security invoker set search_path=''
as $$ select * from private.my_security_sessions_impl(); $$;
revoke all on function public.list_my_security_sessions() from public,anon;
grant execute on function public.list_my_security_sessions() to authenticated;

create or replace function private.admin_security_overview_impl()
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare v_result jsonb;
begin
 if not exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin' and p.account_status='active') then
   raise exception 'ADMIN_REQUIRED';
 end if;
 select jsonb_build_object(
  'session_count',(select count(*) from auth.sessions),
  'sessions',coalesce((
   select jsonb_agg(jsonb_build_object('session_id',s.id,'user_id',s.user_id,'email',u.email,'full_name',p.full_name,'role',p.role,'created_at',s.created_at,'updated_at',s.updated_at,'refreshed_at',s.refreshed_at,'not_after',s.not_after,'ip_address',s.ip::text,'user_agent',s.user_agent,'assurance_level',s.aal::text) order by s.refreshed_at desc nulls last,s.updated_at desc)
   from (select * from auth.sessions order by refreshed_at desc nulls last,updated_at desc limit 150) s
   left join auth.users u on u.id=s.user_id left join public.profiles p on p.id=s.user_id
  ),'[]'::jsonb),
  'audit_log_rows',(select count(*) from auth.audit_log_entries),
  'auth_events',coalesce((
   select jsonb_agg(jsonb_build_object('id',a.id,'created_at',a.created_at,'action',coalesce(a.payload->>'action',a.payload->>'event','auth_event'),'actor_id',coalesce(a.payload->>'actor_id',a.payload->>'user_id'),'actor_email',u.email,'ip_address',nullif(a.ip_address,''),'outcome',case when a.payload ? 'error' or a.payload ? 'error_code' or lower(coalesce(a.payload->>'status','')) in ('failed','failure','error') then 'failed' when coalesce(a.payload->>'action',a.payload->>'event')='login' then 'attempt' else 'event' end) order by a.created_at desc)
   from (select * from auth.audit_log_entries order by created_at desc limit 100) a
   left join auth.users u on u.id::text=coalesce(a.payload->>'actor_id',a.payload->>'user_id')
  ),'[]'::jsonb)
 ) into v_result;
 return v_result;
end;
$$;
revoke all on function private.admin_security_overview_impl() from public,anon;
grant execute on function private.admin_security_overview_impl() to authenticated;

create or replace function public.admin_security_overview()
returns jsonb language sql stable security invoker set search_path=''
as $$ select private.admin_security_overview_impl(); $$;
revoke all on function public.admin_security_overview() from public,anon;
grant execute on function public.admin_security_overview() to authenticated;

comment on function public.list_my_security_sessions() is 'Returns only the caller own Auth sessions. Never exposes refresh tokens.';
comment on function public.admin_security_overview() is 'Admin-only security overview. Auth audit events appear only when Auth database audit logging is enabled.';
