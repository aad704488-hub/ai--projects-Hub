create table if not exists public.project_attachment_trash (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  project_id text not null,
  storage_path text not null,
  file_name text not null,
  file_size bigint not null default 0 check (file_size >= 0),
  content_type text not null default 'application/octet-stream',
  deleted_at timestamptz not null default now(),
  unique (user_id, storage_path),
  constraint project_attachment_trash_path_owner check (
    storage_path like user_id::text || '/' || project_id || '/%'
  )
);
create index if not exists project_attachment_trash_owner_deleted_idx
  on public.project_attachment_trash (user_id, deleted_at desc);
alter table public.project_attachment_trash enable row level security;
drop policy if exists "Users can read own trashed project attachments" on public.project_attachment_trash;
create policy "Users can read own trashed project attachments"
  on public.project_attachment_trash for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists "Users can trash own project attachments" on public.project_attachment_trash;
create policy "Users can trash own project attachments"
  on public.project_attachment_trash for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and storage_path like (select auth.uid())::text || '/' || project_id || '/%'
  );
drop policy if exists "Users can permanently delete own trashed project attachments" on public.project_attachment_trash;
create policy "Users can permanently delete own trashed project attachments"
  on public.project_attachment_trash for delete to authenticated
  using (user_id = (select auth.uid()));
revoke all on public.project_attachment_trash from public, anon;
grant select, insert, delete on public.project_attachment_trash to authenticated;
