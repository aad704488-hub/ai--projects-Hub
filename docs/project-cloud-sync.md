# Project cloud sync, concurrency, and recovery

## Ownership and isolation
The public.projects table uses owner-scoped RLS for authenticated active accounts. Project rows remain owned by the same user. The unique index on (user_id, data->>'id') prevents duplicate local project IDs per owner.

## Optimistic concurrency
The version column is incremented by the database trigger on every update. The client stores the acknowledged cloud version as local-only _cloudVersion metadata and includes it in update predicates. A mismatch is reported as a sync conflict rather than silently overwriting a newer cloud copy.

## Soft deletion and restore
Migration 20270101234511_add_project_cloud_tombstones.sql adds nullable deleted_at and an index on (user_id, deleted_at). Deletion updates the existing row with the expected version; it does not physically delete the row or its Storage attachments. Deleted rows are excluded from active project loading and remain available in the recycle bin.

Restore clears deleted_at using the tombstone's expected version. A concurrent update causes a conflict and leaves the cloud copy unchanged. Tombstones and pending restore requests are stored locally per account, allowing retries after connectivity returns. Missing local projects are no longer interpreted as a request to delete cloud rows.

## Retention and attachments
Attachments are intentionally retained on deletion so a restored project can continue to reference them. No automatic permanent deletion or retention cleanup is enabled. A future cleanup process must use an explicit retention period and re-check ownership and tombstone state before deleting Storage objects.

## Verification and limitations
- Database column and index were verified in the live Supabase project.
- The existing version trigger increments the version on tombstone and restore updates.
- Client-side source changes were statically reviewed; no browser end-to-end test was run.
- A second real Auth user and multi-device browser test are still unavailable.
- No Netlify deployment was performed.


## Conflict review and resolution
Pending project conflicts are stored per signed-in account in local storage. The conflict view displays key fields and the full JSON for local and cloud payloads. Choosing the cloud copy replaces the local copy. Choosing the local copy performs an UPDATE constrained by the freshly re-read cloud version and owner ID; if the version changes again, no overwrite occurs and the conflict is refreshed for review. Projects with pending conflicts are skipped by automatic synchronization until an explicit choice is made. A rollback-only database test confirmed that an update using a stale version affects zero rows, while an update using the current version affects exactly one row; the transaction was rolled back.
