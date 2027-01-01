# Database security and performance review

Last reviewed: 2027-01-02

## Foreign-key indexes

Migration `20270102000400_foreign_key_performance_indexes.sql` adds indexes for foreign-key columns that Supabase Performance Advisor identified as uncovered:

- `admin_account_events.admin_user_id`
- `admin_account_events.target_user_id`
- `plan_upgrade_requests.requested_plan_slug`
- `plan_upgrade_requests.reviewed_by`
- `plan_upgrade_requests.user_id`
- `profiles.account_suspended_by`
- `subscription_payments.plan_id`
- `support_ticket_messages.sender_id`
- `user_subscriptions.plan_id`

The migration was applied to the connected Supabase project and all nine indexes were verified in `pg_indexes`. A fresh Performance Advisor run no longer reports unindexed foreign keys. It currently reports some indexes as unused; this is expected on a low-traffic/new project and is not a reason to drop them before real workload observation.

## Security Advisor findings and interpretation

- `public.admin_account_events` has RLS enabled and no direct policies. This is intentional: access is mediated by a narrowly scoped admin RPC, not direct table access.
- Thirteen admin RPCs are `SECURITY DEFINER` and intentionally executable by `authenticated` because the admin console calls them. Anonymous and `PUBLIC` execution are explicitly revoked. Migration `20270102000500_harden_admin_rpc_authorization.sql` now requires an active administrator profile in all 13 functions. The account-status function uses a NULL-safe role check, and role changes cannot demote the last active administrator. The functions retain a fixed empty `search_path`.
- Review all admin checks for active-account status before adding a persistent AAL2 requirement. The current administrator has no verified TOTP factor, so database-wide AAL2 enforcement remains intentionally deferred to avoid administrative lockout.
- Leaked-password protection is disabled. Enable it manually in Supabase Dashboard under Authentication password/security settings if the project's plan and configuration expose the option. See the official guide: https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection

## Validation

- Confirmed the nine new indexes exist in the hosted database.
- Re-ran Performance Advisor: no `unindexed_foreign_keys` finding remains.
- Re-ran Security Advisor. The 13 `authenticated_security_definer_function_executable` warnings remain because the dashboard requires authenticated RPC access; they are not proof of unauthenticated access. All 13 functions explicitly authorize active admins, and `anon` execution is false for each.
- Authorization regression checks passed: an active administrator can call the dashboard summary, while a non-admin identity is rejected by the dashboard, role-change, and account-status RPCs.
- The last-active-admin guard and NULL-safe suspended-account check were verified in the stored function definitions.
- No user data was changed by the index migration.
- Browser end-to-end testing has not yet been performed.
