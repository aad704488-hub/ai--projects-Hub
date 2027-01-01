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
- The 13 privileged admin implementations were moved from the exposed `public` schema into the non-public `private` schema by migration `20270102000600_move_admin_rpc_implementations_private.sql`. Their original `SECURITY DEFINER` behavior, fixed empty `search_path`, and in-function active-admin checks are retained. The public RPC names and argument signatures remain available as `SECURITY INVOKER` SQL wrappers, so the existing browser client call sites do not need renaming. `anon` and `PUBLIC` execution are revoked from both wrapper and implementation functions; `authenticated` and `service_role` retain the required execution grants.
- Supabase Security Advisor no longer reports `authenticated_security_definer_function_executable` findings for these 13 functions after the move. A catalog check confirms there are zero `SECURITY DEFINER` admin functions left in `public`; the 13 implementations are in `private`, and their wrappers in `public` are `SECURITY INVOKER`.
- Review all admin checks for active-account status before adding a persistent AAL2 requirement. The current administrator has no verified TOTP factor, so database-wide AAL2 enforcement remains intentionally deferred to avoid administrative lockout.
- Leaked-password protection is still disabled. Enable it manually in Supabase Dashboard under Authentication password/security settings if the project's plan and configuration expose the option. See the official guide: https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection

## Validation

- Confirmed the nine new indexes exist in the hosted database.
- Re-ran Performance Advisor: no `unindexed_foreign_keys` finding remains.
- Re-ran Security Advisor: the 13 `authenticated_security_definer_function_executable` warnings are gone. Remaining findings are the intentional RLS-enabled/no-policy informational finding for `public.admin_account_events` and the disabled leaked-password protection warning.
- Catalog checks confirm all 13 public admin wrappers are `SECURITY INVOKER`, preserve the original function names and input signatures, use an empty `search_path`, allow `authenticated` execution, and deny `anon` execution.
- Catalog checks confirm all 13 private implementations remain `SECURITY DEFINER`, owned by `postgres`, use an empty `search_path`, allow `authenticated` execution, and deny `anon` execution. Their existing active-admin checks remain inside the implementation bodies.
- The previous active-admin authorization checks, NULL-safe account-status check, and last-active-admin guard remain in the moved implementation definitions.
- Browser end-to-end testing has not yet been performed.
