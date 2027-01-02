-- Browser clients must not hold privileges that bypass row-level controls.
-- TRUNCATE bypasses RLS; REFERENCES and TRIGGER are not needed by the app.
begin;

revoke truncate, references, trigger
  on table
    public.account_backup_settings,
    public.project_attachment_trash,
    public.sync_device_sessions,
    public.sync_monitor_events
  from public, anon, authenticated;

commit;
