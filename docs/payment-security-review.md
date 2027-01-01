# Payment and subscription security review

Date: 2027-01-02

## Database controls verified against the connected Supabase project

- Row Level Security is enabled on `subscription_payments`, `user_subscriptions`, `subscription_plans`, and `plan_upgrade_requests`.
- Authenticated users can read only their own payment history and subscription, and can read active plans.
- Authenticated users can insert only their own plan-upgrade requests, with `status = 'pending'` and no reviewer identity/timestamp.
- The authenticated role has no direct INSERT/UPDATE privilege on payment records or subscriptions, and no UPDATE privilege on plan-upgrade requests.
- Payment status is constrained to `pending`, `paid`, `failed`, `canceled`, or `expired`; provider is constrained to `chargily`.
- `provider_checkout_id` and `provider_event_id` each have unique constraints, preventing duplicate checkout and event identifiers.
- A user can have only one subscription row, enforced by a unique constraint on `user_subscriptions.user_id`.
- `process_chargily_payment` is `SECURITY DEFINER`, has an empty `search_path`, and is executable by `service_role` only. SQL privilege checks confirmed that neither `anon` nor `authenticated` can execute it.
- Payment activation is performed in one database function/transaction: it locks the matching payment row, validates amount/currency for paid events, marks the payment paid, upserts the subscription and updates the project quota. The row lock and unique provider identifiers provide concurrency/idempotency protection.
- Administrative subscription assignment and plan-request review implementations are in the `private` schema and check that the caller is an active administrator. Plan-request review locks the request row and rejects already-reviewed requests.

## Edge Function source review

### Checkout creation

The repository source for `supabase/functions/chargily-create-checkout/index.ts`:
- Requires a bearer token and validates it with Supabase Auth `getUser`.
- Restricts checkout to the `pro` and `business` plans and reads amount/period from the active database plan rather than trusting a client-supplied amount.
- Uses server-side Chargily and Supabase secrets; no secret is embedded in the browser source.
- Restricts browser origins using `APP_ALLOWED_ORIGINS` or `APP_BASE_URL`.
- Limits recent pending attempts per user.
- Stores a pending payment before creating the provider checkout and records the provider checkout ID and URL after a successful response.

### Webhook

The repository source for `supabase/functions/chargily-webhook/index.ts`:
- Verifies the HMAC-SHA256 signature over the raw request body using the server-side Chargily secret before parsing or processing the event.
- Rejects malformed signatures and payloads.
- Maps only supported checkout event types to payment states.
- Calls the service-role-only database function; the database function independently checks payment amount and currency before activation.
- Returns an error when the payment reference cannot be matched or the event cannot be processed, allowing provider retry behavior.

## Limitations and follow-up

- This was a source and database configuration review, not a live Chargily integration test. No payment was created, no provider request was sent, and no webhook was replayed.
- The configured Edge Function secrets and deployed Edge Function versions cannot be verified from SQL metadata or repository source. Confirm that `CHARGILY_SECRET_KEY`, `CHARGILY_MODE`, `APP_BASE_URL`, and (if used) `APP_ALLOWED_ORIGINS` are correctly configured in the Supabase Edge Function environment. Never place these values in GitHub or browser code.
- Confirm that the deployed `chargily-create-checkout` and `chargily-webhook` functions match the reviewed repository source before enabling live payments.
- The checkout function validates the Auth token but does not independently query `profiles.account_status`. If a suspended user's previously issued access token remains valid, the user may still be able to create a checkout until that token expires. This does not grant direct access to change payment or subscription rows, and it does not bypass the database's payment verification, but the checkout function should also reject non-active profiles in a subsequent hardening change.
- The Supabase Security Advisor currently reports only the previously known intentional RLS-without-policy INFO on `public.admin_account_events` and the disabled leaked-password protection warning. No new payment-related advisor finding was returned.

## Conclusion

No direct client-side path to mark a payment as paid or assign a subscription was found. The reviewed webhook path requires a valid HMAC signature and routes activation through the atomic, service-role-only database function. Live payment readiness still depends on verifying the deployed Edge Function versions and server-side secrets, then performing a controlled provider sandbox integration test.


## Follow-up: checkout and Storage security

Date: 2027-01-02

### Checkout account-status enforcement

The `chargily-create-checkout` Edge Function now checks `profiles.account_status` after validating the bearer token with Supabase Auth and before reading the plan or creating a payment record.

- Only a profile with `account_status = 'active'` can initiate checkout.
- Missing profiles and non-active statuses are rejected with HTTP 403.
- Profile lookup errors fail closed through the function's error handler.
- This covers still-valid access tokens after an administrator suspends or blocks an account.
- The updated function was committed to GitHub and deployed to Supabase.
- Supabase reports the function as ACTIVE, version 2, with JWT verification enabled. The deployed source was read back and the account-status check was confirmed.

### Storage bucket configuration

The connected project currently has one bucket:

- Bucket: `project-attachments`
- Visibility: private
- Maximum object size: 10 MiB
- Allowed types: PDF, PNG, JPEG, WebP, plain text, CSV, DOC/DOCX, XLS/XLSX, PPT/PPTX.

### Storage object policies

Four policies exist on `storage.objects`, all scoped to the `authenticated` role:

- INSERT: upload only into a first-level folder matching the caller's `auth.uid()`.
- SELECT: read only objects whose first-level folder matches the caller's `auth.uid()`.
- UPDATE: both the existing object and resulting object must remain in the caller's folder.
- DELETE: delete only objects in the caller's folder.

There are no policies for `anon`. Although standard Storage object table grants include privileges for `anon`, RLS has no anonymous policy permitting access to this private bucket. The bucket's private setting also prevents public object URLs from exposing files.

The application source scan found deletion of attachment paths only when they begin with the authenticated user's UUID and the selected project ID. It did not identify a complete upload/download UI path in the current `app.js` scan, so a full client-side attachment lifecycle review remains open.

### Verification limits and remaining work

- Storage configuration and policy definitions were read directly from PostgreSQL metadata.
- No real second user was available to run cross-account Storage access tests. A positive/negative two-user test should be completed after creating a separate non-admin test account.
- No files were uploaded, downloaded, or deleted during this review.
- No Netlify deployment was performed.
- Remaining work: inspect and test the actual attachment upload/download workflow when present, then run cross-user Storage isolation tests with two real accounts. Keep the bucket private; do not add public read policies.
