# Project cloud sync and concurrency

## Ownership and isolation
The `public.projects` table uses RLS policies for authenticated active users. Select, insert, update, and delete are scoped to `auth.uid() = user_id`. The update policy checks ownership both before and after the update, preventing a client from transferring a project to another account. A unique index on `(user_id, data->>'id')` prevents duplicate local project IDs per owner.

## Optimistic concurrency
Migration `20270101234329_add_project_sync_versions.sql` adds a monotonically increasing `version` column. A database trigger increments it for every update and refreshes `updated_at`. It also rejects changes to `user_id`.

The client stores the last acknowledged cloud version as local-only `_cloudVersion` metadata (it is stripped before writing the JSON project payload). Cloud updates include the expected version in the update predicate. If another device has already advanced the row, the update affects no row and the client reports a sync conflict rather than silently overwriting the newer cloud copy. On account load, a local baseline version that differs from the cloud version is treated as a conflict.

## Current limitations
- Conflict detection is implemented; a user-facing compare/keep-local/keep-cloud resolution workflow is still pending.
- Project deletion is still a hard delete. A durable tombstone and restore workflow have not yet been implemented. Until then, do not treat cross-device deletion recovery as available.
- Offline edits remain in local storage and are retried when connectivity returns, but this is not yet a durable per-operation queue.
- No two-account or real multi-device browser test has been performed. The Supabase project currently has no project rows, and only one real Auth user is available for isolation testing.

## Verification performed
- Confirmed the version column and trigger are present in the live Supabase database.
- Confirmed the trigger function cannot be executed directly by `anon` or `authenticated`; only `service_role` has direct EXECUTE.
- Confirmed the existing project RLS policies remain owner-scoped.
- Static source review only; no browser end-to-end test has been run.
