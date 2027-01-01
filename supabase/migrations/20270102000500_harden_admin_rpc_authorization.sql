-- Harden the admin RPC boundary.
-- Admin RPCs remain callable by authenticated so the existing admin UI works,
-- but every privileged operation requires an active admin profile.
-- Anonymous and PUBLIC execution are explicitly revoked.

do $migration$
declare
  r record;
  v_definition text;
  v_updated text;
begin
  for r in
    select p.oid, p.proname, pg_get_functiondef(p.oid) as definition
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
      and p.proname in (
        'admin_assign_subscription',
        'admin_dashboard_summary',
        'admin_list_account_events',
        'admin_list_account_status',
        'admin_list_activity_logs',
        'admin_list_plan_requests',
        'admin_list_subscription_payments',
        'admin_list_users',
        'admin_review_plan_request',
        'admin_set_account_status',
        'admin_set_project_quota',
        'admin_set_user_role',
        'admin_update_plan_pricing'
      )
  loop
    v_definition := r.definition;
    v_updated := regexp_replace(
      v_definition,
      'p\.role[[:space:]]*=[[:space:]]*''admin''',
      'p.role = ''admin'' and p.account_status = ''active''',
      'g'
    );

    if r.proname = 'admin_set_account_status' then
      v_updated := replace(
        v_updated,
        'where p.id = auth.uid();',
        'where p.id = auth.uid() and p.account_status = ''active'';'
      );
      v_updated := replace(
        v_updated,
        'if auth.uid() is null or v_actor_role <> ''admin'' then',
        'if auth.uid() is null or v_actor_role is distinct from ''admin'' then'
      );
    end if;

    if r.proname = 'admin_set_user_role' then
      v_updated := replace(
        v_updated,
        '  update public.profiles
  set role = p_new_role, updated_at = now()
  where id = p_target_user_id;',
        '  if p_new_role = ''user''
     and exists (
       select 1 from public.profiles t
       where t.id = p_target_user_id and t.role = ''admin''
     )
     and (
       select count(*) from public.profiles a
       where a.role = ''admin'' and a.account_status = ''active''
     ) <= 1 then
    raise exception ''Cannot demote the last active administrator''
      using errcode = ''42501'';
  end if;

  update public.profiles
  set role = p_new_role, updated_at = now()
  where id = p_target_user_id;'
      );
    end if;

    if v_updated = v_definition then
      raise exception 'No hardening change was applied to function %', r.proname;
    end if;

    execute v_updated;
  end loop;
end;
$migration$;

revoke execute on function public.admin_assign_subscription(uuid,text,text,timestamptz) from public, anon;
revoke execute on function public.admin_dashboard_summary() from public, anon;
revoke execute on function public.admin_list_account_events(integer) from public, anon;
revoke execute on function public.admin_list_account_status() from public, anon;
revoke execute on function public.admin_list_activity_logs(integer,text) from public, anon;
revoke execute on function public.admin_list_plan_requests() from public, anon;
revoke execute on function public.admin_list_subscription_payments(text,integer) from public, anon;
revoke execute on function public.admin_list_users() from public, anon;
revoke execute on function public.admin_review_plan_request(uuid,text,text,timestamptz) from public, anon;
revoke execute on function public.admin_set_account_status(uuid,text,text) from public, anon;
revoke execute on function public.admin_set_project_quota(uuid,integer) from public, anon;
revoke execute on function public.admin_set_user_role(uuid,text) from public, anon;
revoke execute on function public.admin_update_plan_pricing(text,integer,integer) from public, anon;

grant execute on function public.admin_assign_subscription(uuid,text,text,timestamptz) to authenticated, service_role;
grant execute on function public.admin_dashboard_summary() to authenticated, service_role;
grant execute on function public.admin_list_account_events(integer) to authenticated, service_role;
grant execute on function public.admin_list_account_status() to authenticated, service_role;
grant execute on function public.admin_list_activity_logs(integer,text) to authenticated, service_role;
grant execute on function public.admin_list_plan_requests() to authenticated, service_role;
grant execute on function public.admin_list_subscription_payments(text,integer) to authenticated, service_role;
grant execute on function public.admin_list_users() to authenticated, service_role;
grant execute on function public.admin_review_plan_request(uuid,text,text,timestamptz) to authenticated, service_role;
grant execute on function public.admin_set_account_status(uuid,text,text) to authenticated, service_role;
grant execute on function public.admin_set_project_quota(uuid,integer) to authenticated, service_role;
grant execute on function public.admin_set_user_role(uuid,text) to authenticated, service_role;
grant execute on function public.admin_update_plan_pricing(text,integer,integer) to authenticated, service_role;
