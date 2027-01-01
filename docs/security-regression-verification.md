# Security regression verification

Date: 2027-01-02

This document records database-side checks performed after moving administrative RPC implementations into the `private` schema.

## Verified against the connected Supabase project

- All 12 ordinary tables in the exposed `public` schema have Row Level Security enabled.
- All 16 public `admin_*` RPC wrappers are `SECURITY INVOKER`, use an empty `search_path`, deny EXECUTE to `anon`, and grant EXECUTE to `authenticated`.
- The corresponding privileged implementations are in the `private` schema and are `SECURITY DEFINER`.
- The 16 private administrative implementations deny EXECUTE to `anon`; their authenticated execution is guarded by the administrative authorization checks in the function bodies.
- A SQL call to `public.admin_dashboard_summary()` under the `authenticated` role with a non-existent user UUID was rejected with `Administrator access required`.
- The authenticated role has SELECT access to profile fields, but UPDATE privilege is limited to `profiles.full_name`; it does not have column UPDATE privilege for `role`, `account_status`, or suspension metadata.
- The sole profile currently present in the project is an active administrator. There is no non-admin account available for a positive/negative two-user isolation test.
- The authenticated role has no table-level UPDATE privilege on support tickets, support messages, payment records, subscription records, quotas, profiles, or notifications. Project updates are permitted only subject to the existing ownership RLS policy.

## Support-message role spoofing fix

A review found that the insert policy on `support_ticket_messages` checked the sender identity and ticket access but did not constrain `sender_role`. A user could therefore label a message on their own ticket as an administrator reply.

The policy was updated so `sender_role` must match the result of the database-side administrator check: `admin` for an administrator and `user` otherwise. Ticket ownership/access and open-ticket restrictions remain in place.

- Migration: `supabase/migrations/20270102000700_prevent_support_message_role_spoofing.sql`
- The updated policy definition was read back from PostgreSQL and confirmed.
- A rollback-only SQL test using the existing administrator identity successfully exercised the legitimate administrator-message path. A non-administrator spoof attempt could not be executed end-to-end because the project currently has no second Auth user; the policy expression itself now explicitly rejects the mismatch.

## MFA application-flow review

Static review of `app.js` confirms that the application checks the current and next Authenticator Assurance Levels before loading the profile or cloud projects. When AAL2 is required but not yet reached, the UI displays the TOTP gate and holds the authenticated account UI behind `mfaAuthPending`. Challenge/verify errors do not clear the gate. A failed AAL lookup also leaves the gate active and exposes retry. A successful verification rechecks the session assurance level before loading the profile and projects.

The following still require a real browser and user-controlled test account:
- Successful TOTP login and invalid-code handling.
- MFA enrollment/recovery experience and sign-out from the MFA gate.
- Login with no verified TOTP factor, including the recovery route.
- Full UI behavior across refresh, token refresh, and network failure.
- Cross-account RLS isolation using at least two real users.
- A non-administrator support-message spoof test using a second real Auth user.

## Remaining project-level advisories

- `auth_leaked_password_protection` is disabled. Enable leaked-password protection in Supabase Authentication → Password security if available on the current plan.
- `public.admin_account_events` has RLS enabled and no direct policies. This is intentional for the current design, where access is through protected administrative RPCs; do not add broad direct table policies.

## Scope and limitations

These are database metadata checks, a SQL authorization-denial test, a rollback-only administrator-path test, and a static source review. They are not an end-to-end browser test and do not prove every UI state or user-to-user data-isolation scenario. No production deployment was performed.
