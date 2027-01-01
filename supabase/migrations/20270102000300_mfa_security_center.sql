create or replace function private.admin_mfa_overview_impl()
returns jsonb
language plpgsql
stable
security definer
set search_path=''
as $$
declare v_result jsonb;
begin
  if not exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin' and p.account_status = 'active'
  ) then
    raise exception 'ADMIN_REQUIRED';
  end if;

  select jsonb_build_object(
    'total_factors', count(*),
    'verified_factors', count(*) filter (where f.status::text = 'verified'),
    'users', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', grouped.user_id,
        'email', grouped.email,
        'full_name', grouped.full_name,
        'role', grouped.role,
        'factors', grouped.factors
      ) order by grouped.email)
      from (
        select f.user_id, u.email, p.full_name, p.role,
          jsonb_agg(jsonb_build_object(
            'factor_type', f.factor_type::text,
            'status', f.status::text,
            'friendly_name', f.friendly_name,
            'created_at', f.created_at,
            'last_challenged_at', f.last_challenged_at
          ) order by f.created_at desc) as factors
        from auth.mfa_factors f
        join auth.users u on u.id = f.user_id
        left join public.profiles p on p.id = f.user_id
        group by f.user_id, u.email, p.full_name, p.role
      ) grouped
    ), '[]'::jsonb)
  )
  into v_result
  from auth.mfa_factors f;
  return coalesce(v_result, jsonb_build_object('total_factors',0,'verified_factors',0,'users','[]'::jsonb));
end;
$$;

revoke all on function private.admin_mfa_overview_impl() from public, anon;
grant execute on function private.admin_mfa_overview_impl() to authenticated;

create or replace function public.admin_mfa_overview()
returns jsonb
language sql
stable
security invoker
set search_path=''
as $$
  select private.admin_mfa_overview_impl();
$$;

revoke all on function public.admin_mfa_overview() from public, anon;
grant execute on function public.admin_mfa_overview() to authenticated;
