-- Append-only audit log for administrator sync-repair decisions.
-- RLS permits only active administrators to read and insert their own decisions.
create table public.admin_sync_repair_decisions (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  decision text not null check (decision in ('approved','rejected')),
  plan_item_id text not null check (char_length(btrim(plan_item_id)) between 1 and 100),
  plan_title text not null check (char_length(btrim(plan_title)) between 1 and 180),
  risk text not null check (risk in ('منخفض','متوسط','مرتفع','غير محدد')),
  reason text not null check (char_length(btrim(reason)) between 5 and 1000),
  created_at timestamptz not null default now()
);

create index admin_sync_repair_decisions_created_at_idx
  on public.admin_sync_repair_decisions (created_at desc);
create index admin_sync_repair_decisions_actor_created_idx
  on public.admin_sync_repair_decisions (actor_user_id, created_at desc);

alter table public.admin_sync_repair_decisions enable row level security;

revoke all on table public.admin_sync_repair_decisions from anon, authenticated;
grant select, insert on table public.admin_sync_repair_decisions to authenticated;

create policy "Active admins can read sync repair decisions"
on public.admin_sync_repair_decisions
for select
to authenticated
using (
  exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid())
      and p.role = 'admin'
      and p.account_status = 'active'
  )
);

create policy "Active admins can record their own sync repair decisions"
on public.admin_sync_repair_decisions
for insert
to authenticated
with check (
  actor_user_id = (select auth.uid())
  and exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid())
      and p.role = 'admin'
      and p.account_status = 'active'
  )
);

revoke update, delete, truncate, references, trigger
on table public.admin_sync_repair_decisions from authenticated, anon;

comment on table public.admin_sync_repair_decisions is
'Append-only audit log of administrator decisions on sync repair plans. Visible only to active administrators; no project payloads are stored.';
