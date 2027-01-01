alter table public.projects
  add column if not exists version bigint not null default 1;

create or replace function public.projects_guard_version()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.user_id is distinct from old.user_id then
    raise exception 'PROJECT_OWNER_IMMUTABLE'
      using errcode = '42501';
  end if;
  new.version := old.version + 1;
  new.updated_at := pg_catalog.clock_timestamp();
  return new;
end;
$$;

drop trigger if exists projects_guard_version on public.projects;
create trigger projects_guard_version
before update on public.projects
for each row execute function public.projects_guard_version();

revoke all on function public.projects_guard_version() from public, anon, authenticated;
grant execute on function public.projects_guard_version() to service_role;

comment on column public.projects.version is
  'Monotonically increasing row version used for optimistic concurrency control by cloud sync.';
