-- Per-account, payload-free audit trail for successful synchronization recovery actions.
create table public.sync_operation_audit (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  event_key text not null check (char_length(btrim(event_key)) between 1 and 180),
  project_key text not null check (char_length(btrim(project_key)) between 1 and 100),
  event_type text not null check (event_type in ('conflict_cloud','conflict_local','conflict_merge','archive_restore')),
  source text not null check (source in ('conflict_panel','conflict_archive')),
  previous_version bigint check (previous_version is null or previous_version >= 0),
  new_version bigint check (new_version is null or new_version >= 0),
  result text not null check (result = 'success'),
  reason_code text not null check (reason_code in ('user_selected_cloud','user_selected_local','user_confirmed_merge','user_confirmed_archive_restore')),
  created_at timestamptz not null default now(),
  constraint sync_operation_audit_user_event_key unique (user_id,event_key)
);

create index sync_operation_audit_owner_history_idx
  on public.sync_operation_audit (user_id,created_at desc,id desc);

alter table public.sync_operation_audit enable row level security;
revoke all on table public.sync_operation_audit from public, anon, authenticated;
grant select,insert on table public.sync_operation_audit to authenticated;

create policy "Users can read their own sync operation audit"
on public.sync_operation_audit for select to authenticated
using (user_id = (select auth.uid()));

create policy "Users can append their own sync operation audit"
on public.sync_operation_audit for insert to authenticated
with check (user_id = (select auth.uid()));

create or replace function public.reject_sync_operation_audit_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  raise exception 'sync_operation_audit is append-only';
end;
$$;

revoke all on function public.reject_sync_operation_audit_mutation() from public, anon, authenticated;

create trigger sync_operation_audit_immutable
before update or delete on public.sync_operation_audit
for each row execute function public.reject_sync_operation_audit_mutation();

comment on table public.sync_operation_audit is
'Append-only, per-user audit of successful sync conflict resolutions and archive restores. Stores project identifiers and version metadata only; never project payloads.';
