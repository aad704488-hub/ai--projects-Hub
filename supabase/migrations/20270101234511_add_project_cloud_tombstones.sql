alter table public.projects
  add column if not exists deleted_at timestamptz null;

create index if not exists projects_user_deleted_at_idx
  on public.projects (user_id, deleted_at);

comment on column public.projects.deleted_at is
  'Soft-delete timestamp; non-null rows remain recoverable until explicitly purged by a retention process.';
