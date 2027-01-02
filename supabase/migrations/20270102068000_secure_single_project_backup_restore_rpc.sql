begin;
revoke all on function public.list_account_backup_projects(uuid) from public,anon;
revoke all on function public.preview_account_backup_project(uuid,uuid) from public,anon;
revoke all on function public.restore_account_backup_project(uuid,uuid,text) from public,anon;
grant execute on function public.list_account_backup_projects(uuid) to authenticated;
grant execute on function public.preview_account_backup_project(uuid,uuid) to authenticated;
grant execute on function public.restore_account_backup_project(uuid,uuid,text) to authenticated;
commit;