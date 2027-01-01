-- Admin-only activity history RPC for AI Projects Hub.
-- Exposes recent project activity to administrators without granting direct
-- access to other users' activity_logs rows.

create or replace function public.admin_list_activity_logs(
  p_limit integer default 100,
  p_action text default null
)
returns table (
  id uuid,
  user_id uuid,
  email text,
  full_name text,
  action text,
  entity_name text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.role = 'admin'
  ) then
    raise exception 'Administrator access required'
      using errcode = '42501';
  end if;

  if p_action is not null and p_action not in
    ('project_created', 'project_updated', 'project_deleted') then
    raise exception 'Invalid activity filter'
      using errcode = '22023';
  end if;

  return query
    select a.id, a.user_id, u.email::text,
           coalesce(p.full_name, ''), a.action, a.entity_name, a.created_at
    from public.activity_logs a
    join auth.users u on u.id = a.user_id
    left join public.profiles p on p.id = a.user_id
    where p_action is null or a.action = p_action
    order by a.created_at desc
    limit greatest(1, least(coalesce(p_limit, 100), 200));
end;
$$;

revoke all on function public.admin_list_activity_logs(integer, text) from public, anon;
grant execute on function public.admin_list_activity_logs(integer, text) to authenticated;
