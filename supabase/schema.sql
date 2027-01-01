-- AI Projects Hub: secure per-user storage
-- Run this file in the Supabase SQL Editor after creating a project.

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint projects_data_is_object check (jsonb_typeof(data) = 'object'),
  constraint projects_data_has_local_id check (
    jsonb_typeof(data->'id') = 'string' and length(data->>'id') > 0
  )
);

create unique index if not exists projects_user_local_id_uidx
  on public.projects (user_id, (data->>'id'));

create index if not exists projects_user_updated_idx
  on public.projects (user_id, updated_at desc);

alter table public.projects enable row level security;

drop policy if exists "Users can read their own projects" on public.projects;
create policy "Users can read their own projects"
  on public.projects for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can create their own projects" on public.projects;
create policy "Users can create their own projects"
  on public.projects for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update their own projects" on public.projects;
create policy "Users can update their own projects"
  on public.projects for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete their own projects" on public.projects;
create policy "Users can delete their own projects"
  on public.projects for delete
  to authenticated
  using (auth.uid() = user_id);

-- No anon/public policies are created. Never expose the service_role key in browser code.


-- User profiles and server-controlled roles.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '' check (char_length(full_name) <= 80),
  role text not null default 'user' check (role in ('user','admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "Users can read their own profile" on public.profiles;
create policy "Users can read their own profile"
  on public.profiles for select
  to authenticated
  using (auth.uid() = id);

drop policy if exists "Users can update their own profile" on public.profiles;
create policy "Users can update their own profile"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- Users may edit their display name, but cannot insert/delete profiles or change their role.
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (full_name) on public.profiles to authenticated;

create or replace function public.handle_new_user_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', ''))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
  after insert on auth.users
  for each row execute procedure public.handle_new_user_profile();

-- Existing accounts get a profile row too.
insert into public.profiles (id)
select id from auth.users
on conflict (id) do nothing;


-- Private project attachments bucket and per-user folder policies.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'project-attachments', 'project-attachments', false, 10485760,
  array[
    'application/pdf','image/png','image/jpeg','image/webp','text/plain','text/csv',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ]
)
on conflict (id) do update set
  public=false, file_size_limit=10485760, allowed_mime_types=excluded.allowed_mime_types;

drop policy if exists "Users can read own project attachments" on storage.objects;
create policy "Users can read own project attachments" on storage.objects
for select to authenticated
using (bucket_id='project-attachments' and (storage.foldername(name))[1]=auth.uid()::text);

drop policy if exists "Users can upload own project attachments" on storage.objects;
create policy "Users can upload own project attachments" on storage.objects
for insert to authenticated
with check (bucket_id='project-attachments' and (storage.foldername(name))[1]=auth.uid()::text);

drop policy if exists "Users can update own project attachments" on storage.objects;
create policy "Users can update own project attachments" on storage.objects
for update to authenticated
using (bucket_id='project-attachments' and (storage.foldername(name))[1]=auth.uid()::text)
with check (bucket_id='project-attachments' and (storage.foldername(name))[1]=auth.uid()::text);

drop policy if exists "Users can delete own project attachments" on storage.objects;
create policy "Users can delete own project attachments" on storage.objects
for delete to authenticated
using (bucket_id='project-attachments' and (storage.foldername(name))[1]=auth.uid()::text);
