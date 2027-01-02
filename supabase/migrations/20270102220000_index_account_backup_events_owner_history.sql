-- Supports the account backup event feed (owner filter + newest-first pagination).
create index if not exists account_backup_events_owner_created_idx
  on public.account_backup_events (user_id, created_at desc, id desc);
