create table if not exists public.project_backups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_key text not null check (length(btrim(project_key)) between 1 and 160),
  project_data jsonb not null check (jsonb_typeof(project_data) = 'object'),
  source_version bigint not null default 1 check (source_version >= 1),
  backup_reason text not null default 'project_updated'
    check (backup_reason in ('project_updated','project_deleted','project_restored','project_removed')),
  created_at timestamptz not null default now()
);

create index if not exists project_backups_owner_project_created_idx
  on public.project_backups (user_id, project_key, created_at desc, id desc);

alter table public.project_backups enable row level security;

drop policy if exists "Users can read their own project backups" on public.project_backups;
create policy "Users can read their own project backups"
  on public.project_backups for select to authenticated
  using (auth.uid() = user_id and private.account_is_active(auth.uid()));

revoke insert, update, delete, truncate, references, trigger on public.project_backups from anon, authenticated;
grant select on public.project_backups to authenticated;

create or replace function private.capture_project_backup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text;
  v_project_key text;
begin
  v_project_key := coalesce(old.data->>'id', old.id::text);
  if tg_op = 'DELETE' then
    v_reason := 'project_removed';
  elsif old.deleted_at is null and new.deleted_at is not null then
    v_reason := 'project_deleted';
  elsif old.deleted_at is not null and new.deleted_at is null then
    v_reason := 'project_restored';
  else
    v_reason := 'project_updated';
  end if;

  if tg_op = 'DELETE'
     or old.data is distinct from new.data
     or old.deleted_at is distinct from new.deleted_at then
    insert into public.project_backups
      (user_id, project_key, project_data, source_version, backup_reason)
    values
      (old.user_id, v_project_key, old.data, greatest(coalesce(old.version, 1), 1), v_reason);

    delete from public.project_backups b
    where b.user_id = old.user_id
      and b.project_key = v_project_key
      and b.id in (
        select id from public.project_backups
        where user_id = old.user_id and project_key = v_project_key
        order by created_at desc, id desc
        offset 20
      );
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists projects_capture_backup on public.projects;
create trigger projects_capture_backup
after update of data, deleted_at or delete on public.projects
for each row execute function private.capture_project_backup();

comment on table public.project_backups is
  'Automatic pre-change snapshots of project rows. Each user/project retains at most 20 snapshots; users can read only their own snapshots.';
