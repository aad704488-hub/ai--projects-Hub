import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const html = read("../index.html");
const app = read("../app.js");
const attachments = read("../attachments.js");
const config = read("../supabase-config.js");
const schema = read("../supabase/schema.sql");

const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]);
assert.equal(ids.length, new Set(ids).size, "Duplicate HTML id attributes found");

const htmlIds = new Set(ids);
assert.ok(htmlIds.has("adminSyncDegradationAlert"), "Missing sync degradation alert UI");
assert.ok(htmlIds.has("adminSyncRepairPlanSummary"), "Missing safe sync repair plan summary");
assert.ok(htmlIds.has("adminSyncRepairPlanList"), "Missing safe sync repair plan list");
assert.ok(htmlIds.has("exportAdminSyncRepairPlanBtn"), "Missing safe sync repair plan export button");
assert.ok(htmlIds.has("adminSyncRepairDecisionHistory"), "Missing repair decision history");
assert.ok(htmlIds.has("adminSyncRepairDecisionSummary"), "Missing repair decision summary");
assert.ok(htmlIds.has("exportAdminSyncRepairDecisionHistoryBtn"), "Missing repair decision export button");
const lookups = [...app.matchAll(/\$\(["']([^"']+)["']\)/g), ...attachments.matchAll(/\$\(["']([^"']+)["']\)/g)].map((m) => m[1]);
const dynamicallyRenderedIds = new Set([
  "syncOperationAuditFilter",
  "refreshSyncOperationAudit",
  "syncOperationAuditList",
  "syncOperationAuditSummary",
]);
for (const id of dynamicallyRenderedIds) {
  assert.ok(app.includes('id="' + id + '"'), "Missing dynamically rendered sync audit element: " + id);
}
const missing = [...new Set(lookups)].filter((id) => !htmlIds.has(id) && !dynamicallyRenderedIds.has(id));
assert.deepEqual(missing, [], "JavaScript references missing HTML elements");

for (const [, src] of html.matchAll(/<script\b[^>]*src=["']([^"']+)["']/gi)) {
  if (!/^https?:\/\//i.test(src)) assert.ok(existsSync(join(process.cwd(), src)), "Missing local script: " + src);
}

assert.match(config, /sb_publishable_/);
assert.doesNotMatch(config, /(?:publishableKey|key)\s*:\s*["'][^"']*(?:service_role|sb_secret_)/i);

assert.match(schema, /enable row level security/i);
assert.match(schema, /public\.admin_list_users[\s\S]*?Administrator access required/i);
assert.match(schema, /public\.admin_set_user_role[\s\S]*?Administrator access required/i);
assert.match(schema, /'project-attachments',[\s\S]*?false,[\s\S]*?10485760/i);


const authAuditMigration = read("../supabase/migrations/20270102150749_move_auth_audit_reader_private.sql");
const backupRlsMigration = read("../supabase/migrations/20270102150823_optimize_account_backup_rls_initplans.sql");
const deviceSessionMigration = read("../supabase/migrations/20270102151034_protect_sync_device_session_lifecycle.sql");
const backupEventsIndexMigration = read("../supabase/migrations/20270102151257_index_account_backup_events_owner_history.sql");
const backupProjectRestoreMigration = read("../supabase/migrations/20270102067000_account_backup_single_project_restore.sql");

assert.match(app, /async function syncOneProject[\s\S]*?\.eq\("version",expected\)[\s\S]*?SYNC_CONFLICT/);
assert.ok(app.includes("syncQueueTimer||readSyncQueue(authUser.id).length"), "single-project restore must reject pending sync queue work");
assert.ok(app.includes("queueRevisionAtStart=syncQueueRevision,localFingerprintAtStart=selectedBackupProjectLocalFingerprint"), "single-project restore must capture queue revision and local fingerprint");
assert.ok(app.includes("syncQueueRevision!==queueRevisionAtStart||readSyncQueue(ownerId).length||backupProjectFingerprint(localNow)!==localFingerprintAtStart"), "single-project restore must recheck concurrent local changes");
assert.ok(app.includes("تغيّرت البيانات المحلية أو قائمة المزامنة أثناء استعادة النسخة السحابية"), "single-project restore must preserve local changes and report conflict");
assert.ok(app.includes("recordSyncConflict({...localNow.data,id:selectedBackupProjectId}"), "restore race conflict must store the actual project shape and id");
assert.ok(app.includes("async function restoreProjectBackup()"), "project-level backup restore handler must exist");
assert.ok(app.includes("syncQueueTimer||readSyncQueue(ownerId).length||syncConflicts.some(item=>item.id===backupProjectId)"), "project-level restore must reject pending sync work and project conflicts");
assert.ok(app.includes("backupProjectFingerprint(localNow)!==localFingerprintAtStart"), "project-level restore must recheck the local project fingerprint after cloud restore");
assert.ok(app.includes("تغيّرت البيانات المحلية أثناء استعادة نسخة المشروع"), "project-level restore must preserve local changes and report a conflict");


assert.match(app, /function startProjectRealtime[\s\S]*?table:"projects",filter:"user_id=eq\."\+ownerId/);
assert.match(app, /async function refreshProjectsFromRealtime[\s\S]*?const queuedIds=new Set\(readSyncQueue\(ownerId\)\)/);
assert.match(app, /if\(row\.deleted_at\)\{[\s\S]*?if\(hasPendingLocal&&local\)\{[\s\S]*?recordSyncConflict\(local,row/);
assert.match(app, /if\(tomb\.restoreRequested\)\{[\s\S]*?expected!==Number\(row\.version\)[\s\S]*?\.eq\("version",expected\)[\s\S]*?\.not\("deleted_at","is",null\)/);
assert.match(app, /const expected=Number\(tomb\._cloudVersion\)[\s\S]*?expected!==Number\(row\.version\)[\s\S]*?\.update\(\{deleted_at:deletedAt\}\)[\s\S]*?\.eq\("version",expected\)[\s\S]*?\.is\("deleted_at",null\)/);
assert.match(app, /async function syncOneProject[\s\S]*?if\(row\.deleted_at\)\{const e=new Error\("SYNC_CONFLICT: المشروع موجود في سلة المحذوفات السحابية\."/);

assert.match(app, /function resolveSyncConflict[\s\S]*?if\(Number\(row\.version\)!==Number\(conflict\.cloudVersion\)\)/);
assert.match(app, /async function sendSyncDeviceHeartbeat[\s\S]*?eq\("session_id",sessionId\)[\s\S]*?is\("ended_at",null\)/);
assert.match(app, /if\(existingSession\.ended_at\)[\s\S]*?auth\.signOut\(\{scope:"local"\}\)/);
assert.match(app, /document\.addEventListener\("visibilitychange",\(\)=>\{[\s\S]*?if\(syncInProgress\)syncPending=true;[\s\S]*?else if\(syncRetryOwnerId!==authUser\.id&&readSyncQueue\(\)\.length\)scheduleQueuedSync\(\)/);
assert.match(app, /window\.addEventListener\("online",\(\)=>\{[\s\S]*?if\(syncInProgress\)syncPending=true;[\s\S]*?else if\(syncRetryOwnerId===authUser\.id\)resumeSyncRetry\(\)[\s\S]*?else if\(readSyncQueue\(\)\.length\)scheduleQueuedSync\(\)/);
assert.match(app, /let syncOwnerEpoch = 0/);
assert.match(app, /syncOwnerEpoch\+\+/);
assert.match(app, /function isCurrentSyncOwner\(owner,epoch\)/);
assert.match(app, /syncOneProject\(project,owner,ownerEpoch\)/);
assert.match(app, /if\(!isCurrentSyncOwner\(owner,ownerEpoch\)\)return/);
assert.match(app, /localStorage\.setItem\(KEY\+":user:"\+owner\.id,JSON\.stringify\(projects\)\)/, "A stale sync must never write into the newly selected account storage scope");
assert.match(app, /const ownerId=authUser\.id,ownerEpoch=syncOwnerEpoch;syncQueueTimer=setTimeout/);
assert.match(app, /authUser\?\.id===ownerId&&syncOwnerEpoch===ownerEpoch&&cloudReady/);
assert.match(app, /async function refreshProjectsFromRealtime\(ownerId\)\{[\s\S]*?const owner=authUser,ownerEpoch=syncOwnerEpoch;[\s\S]*?if\(!isCurrentSyncOwner\(owner,ownerEpoch\)\)return;/);
assert.match(app, /localStorage\.setItem\(KEY\+":user:"\+owner\.id,JSON\.stringify\(projects\)\)/);
assert.match(app, /let projectReconcileRunToken = 0/);
assert.match(app, /runToken===projectReconcileRunToken/);
assert.match(app, /stopProjectRealtime\(\);\s*projectReconcileRunToken\+\+;\s*projectReconcileInProgress=false/);
assert.match(app, /syncOwnerEpoch!==ownerEpoch/);
assert.match(app, /function scheduleProjectRealtimeReconnect\(ownerId,ownerEpoch=syncOwnerEpoch\)/);
assert.match(app, /authUser\.id!==ownerId\|\|syncOwnerEpoch!==ownerEpoch\|\|!supabaseClient\|\|!cloudReady/);
assert.match(app, /const ownerEpoch=syncOwnerEpoch;\s*projectRecoveryWatchdogTimer=setInterval\(\(\)=>\{\s*if\(!authUser\|\|authUser\.id!==ownerId\|\|syncOwnerEpoch!==ownerEpoch\)/);


assert.match(authAuditMigration, /alter function public\.list_my_auth_audit_events\(\) set schema private/i);
assert.match(authAuditMigration, /security invoker/i);
assert.match(authAuditMigration, /grant execute on function public\.list_my_auth_audit_events\(\) to authenticated, service_role/i);
assert.match(authAuditMigration, /revoke all on function public\.list_my_auth_audit_events\(\) from public, anon/i);

for (const table of ["account_backup_events", "account_backup_settings", "account_backups", "project_backups"]) {
  assert.match(backupRlsMigration, new RegExp("on public\\." + table + "\\b", "i"), "Missing RLS optimization for " + table);
}
assert.match(backupRlsMigration, /\(select auth\.uid\(\)\)/);
assert.match(backupRlsMigration, /private\.account_is_active/);
assert.match(deviceSessionMigration, /before update on public\.sync_device_sessions/i);
assert.match(deviceSessionMigration, /old\.ended_at is not null and new\.ended_at is distinct from old\.ended_at/i);
assert.match(deviceSessionMigration, /sync device session identity fields are immutable/i);
assert.match(deviceSessionMigration, /new\.last_seen_at < old\.last_seen_at/i);


assert.match(backupProjectRestoreMigration, /md5\(coalesce\(jsonb_agg\(jsonb_build_object\('id',p\.id,'data',p\.data,'deleted_at',p\.deleted_at\) order by p\.id\)::text,'\[\]'\)\)/);
assert.match(backupProjectRestoreMigration, /if v_token is distinct from p_expected_state_token then[\s\S]*?ACCOUNT_BACKUP_CONFLICT/);
assert.match(backupProjectRestoreMigration, /perform pg_advisory_xact_lock\(hashtextextended\(auth\.uid\(\)::text,0\)\);lock table public\.projects in share row exclusive mode/i);
assert.match(backupProjectRestoreMigration, /from public\.account_backups where id=p_backup_id and user_id=auth\.uid\(\) for update/i);
assert.match(backupProjectRestoreMigration, /PROJECT_QUOTA_EXCEEDED/);
assert.match(backupProjectRestoreMigration, /snapshot_checksum[\s\S]*?size_bytes/);

console.log("AI Projects Hub smoke checks passed: " + ids.length + " unique HTML ids, " + new Set(lookups).size + " DOM lookups, local scripts and security guards.");
