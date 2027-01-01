-- Account status administration and enforcement
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

alter table public.profiles
  add column if not exists account_status text not null default 'active' check (account_status in ('active','suspended')),
  add column if not exists account_suspension_reason text,
  add column if not exists account_suspended_at timestamptz,
  add column if not exists account_suspended_by uuid references auth.users(id);

create table if not exists public.admin_account_events (
  id uuid primary key default gen_random_uuid(),
  target_user_id uuid not null references auth.users(id) on delete cascade,
  admin_user_id uuid not null references auth.users(id),
  action text not null check (action in ('suspend','reactivate')),
  reason text not null default '',
  created_at timestamptz not null default now()
);
alter table public.admin_account_events enable row level security;
revoke all on public.admin_account_events from public, anon, authenticated;

create or replace function private.account_is_active(p_user_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$ select coalesce((select p.account_status='active' from public.profiles p where p.id=p_user_id),false); $$;
revoke all on function private.account_is_active(uuid) from public, anon;
grant execute on function private.account_is_active(uuid) to authenticated;

drop policy if exists "Users can read their own projects" on public.projects;
create policy "Active users can read their own projects" on public.projects for select to authenticated
using ((select auth.uid())=user_id and (select private.account_is_active((select auth.uid()))));
drop policy if exists "Users can create their own projects" on public.projects;
create policy "Active users can create their own projects" on public.projects for insert to authenticated
with check ((select auth.uid())=user_id and (select private.account_is_active((select auth.uid()))));
drop policy if exists "Users can update their own projects" on public.projects;
create policy "Active users can update their own projects" on public.projects for update to authenticated
using ((select auth.uid())=user_id and (select private.account_is_active((select auth.uid()))))
with check ((select auth.uid())=user_id and (select private.account_is_active((select auth.uid()))));
drop policy if exists "Users can delete their own projects" on public.projects;
create policy "Active users can delete their own projects" on public.projects for delete to authenticated
using ((select auth.uid())=user_id and (select private.account_is_active((select auth.uid()))));

create or replace function public.guard_profile_account_status()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid()=old.id and (
    new.account_status is distinct from old.account_status
    or new.account_suspension_reason is distinct from old.account_suspension_reason
    or new.account_suspended_at is distinct from old.account_suspended_at
    or new.account_suspended_by is distinct from old.account_suspended_by
  ) then
    raise exception 'Account status can only be changed by an administrator' using errcode='42501';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_profile_account_status() from public, anon, authenticated;
drop trigger if exists guard_profile_account_status on public.profiles;
create trigger guard_profile_account_status before update on public.profiles
for each row execute function public.guard_profile_account_status();

create or replace function public.admin_set_account_status(p_target_user_id uuid,p_status text,p_reason text default '')
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v_actor_role text; v_target_role text; v_reason text:=left(trim(coalesce(p_reason,'')),500);
begin
  select p.role into v_actor_role from public.profiles p where p.id=auth.uid();
  if auth.uid() is null or v_actor_role<>'admin' then raise exception 'Administrator access required' using errcode='42501'; end if;
  if p_status not in ('active','suspended') then raise exception 'Invalid account status' using errcode='22023'; end if;
  if p_target_user_id=auth.uid() then raise exception 'You cannot change your own account status' using errcode='22023'; end if;
  if p_status='suspended' and length(v_reason)<5 then raise exception 'A suspension reason of at least 5 characters is required' using errcode='22023'; end if;
  select p.role into v_target_role from public.profiles p where p.id=p_target_user_id for update;
  if not found then raise exception 'Account not found' using errcode='P0002'; end if;
  if v_target_role='admin' then raise exception 'Administrator accounts cannot be suspended here' using errcode='42501'; end if;
  update public.profiles set account_status=p_status,
    account_suspension_reason=case when p_status='suspended' then v_reason else null end,
    account_suspended_at=case when p_status='suspended' then now() else null end,
    account_suspended_by=case when p_status='suspended' then auth.uid() else null end,
    updated_at=now() where id=p_target_user_id;
  insert into public.admin_account_events(target_user_id,admin_user_id,action,reason)
  values(p_target_user_id,auth.uid(),case when p_status='suspended' then 'suspend' else 'reactivate' end,v_reason);
  return jsonb_build_object('user_id',p_target_user_id,'account_status',p_status);
end;
$$;
revoke all on function public.admin_set_account_status(uuid,text,text) from public, anon;
grant execute on function public.admin_set_account_status(uuid,text,text) to authenticated;

create or replace function public.admin_list_account_status()
returns table(user_id uuid,account_status text,suspension_reason text,suspended_at timestamptz,suspended_by uuid)
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin') then
    raise exception 'Administrator access required' using errcode='42501';
  end if;
  return query select p.id,p.account_status,p.account_suspension_reason,p.account_suspended_at,p.account_suspended_by
    from public.profiles p order by p.created_at desc;
end;
$$;
revoke all on function public.admin_list_account_status() from public, anon;
grant execute on function public.admin_list_account_status() to authenticated;

create or replace function public.admin_list_account_events(p_limit integer default 100)
returns table(id uuid,target_user_id uuid,target_email text,admin_user_id uuid,admin_email text,action text,reason text,created_at timestamptz)
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin') then
    raise exception 'Administrator access required' using errcode='42501';
  end if;
  return query select e.id,e.target_user_id,tu.email::text,e.admin_user_id,au.email::text,e.action,e.reason,e.created_at
    from public.admin_account_events e join auth.users tu on tu.id=e.target_user_id
    join auth.users au on au.id=e.admin_user_id order by e.created_at desc
    limit greatest(1,least(coalesce(p_limit,100),200));
end;
$$;
revoke all on function public.admin_list_account_events(integer) from public, anon;
grant execute on function public.admin_list_account_events(integer) to authenticated;
