grant execute on function private.account_backup_state_token_impl() to authenticated;
grant execute on function private.create_account_backup_impl() to authenticated;
grant execute on function private.restore_account_backup_impl(uuid,text) to authenticated;