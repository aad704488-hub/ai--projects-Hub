revoke all privileges on table public.project_backups from public, anon;
grant select on table public.project_backups to authenticated;
revoke all privileges on function private.capture_project_backup() from public, anon, authenticated;
