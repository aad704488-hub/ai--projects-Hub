#!/usr/bin/env node
/**
 * AI Projects Hub — dependency-free repository smoke checks.
 * Run from the repository root: node scripts/smoke-check.mjs
 */
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";

const root = process.cwd();
const read = path => readFile(resolve(root, path), "utf8");
const failures = [];
let passed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log("✓ " + name);
  } catch (error) {
    failures.push({ name, message: error.message });
    console.error("✗ " + name + ": " + error.message);
  }
}

const [html, app, attachments, config, readme, css, repairAuditMigration, repairOperationAuditMigration, adminOperationAuditMigration, deviceFreshnessMigration, projectVersionMigration, projectBackupMigration, clientPrivilegeMigration, activeAdminNotificationMigration, accountStatusHelperMigration] = await Promise.all([
  read("index.html"),
  read("app.js"),
  read("attachments.js"),
  read("supabase-config.js"),
  read("README.md"),
  read("styles.css"),
  read("supabase/migrations/20270102140214_admin_sync_repair_decision_audit.sql"),
  read("supabase/migrations/20270102162000_sync_operation_audit.sql"),
  read("supabase/migrations/20270102213000_admin_sync_operation_audit_overview.sql"),
  read("supabase/migrations/20270102220000_admin_sync_device_freshness_metrics.sql"),
  read("supabase/migrations/20270101234329_add_project_sync_versions.sql"),
  read("supabase/migrations/20270102010000_add_project_version_backups.sql"),
  read("supabase/migrations/20270102205858_revoke_unneeded_client_table_privileges.sql"),
  read("supabase/migrations/20270102210227_require_active_admin_for_notifications.sql"),
  read("supabase/migrations/20270102210338_limit_account_status_helper_to_internal_calls.sql")
]);

await check("JavaScript files parse without syntax errors", () => {
  new vm.Script(app, { filename: "app.js" });
  new vm.Script(attachments, { filename: "attachments.js" });
  new vm.Script(config, { filename: "supabase-config.js" });
});

await check("HTML contains no duplicate IDs", () => {
  const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]);
  const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
  assert.deepEqual([...new Set(duplicates)], [], "Duplicate IDs: " + [...new Set(duplicates)].join(", "));
});

await check("Core account, sync, activity, and attachment controls exist", () => {
  const required = [
    "authEmail", "authPassword", "signInBtn", "signUpBtn", "syncNowBtn",
    "activityFilter", "activitySearch", "exportActivityBtn",
    "cloudStoragePanel", "openAttachmentTrashBtn", "attachmentTrashDialog",
    "syncMonitorPanel", "syncMonitorEventsList", "refreshSyncMonitorBtn",
    "syncDeviceSessionsList", "syncDeviceSessionsSummary",
    "projectBackupsDialog", "backupPreviewDialog"
  ];
  const missing = required.filter(id => !html.includes('id="' + id + '"') && !html.includes("id='" + id + "'"));
  assert.deepEqual(missing, [], "Missing HTML IDs: " + missing.join(", "));
});

await check("Application handlers cover the visible activity and recycle-bin controls", () => {
  for (const id of ["activityFilter", "activitySearch", "exportActivityBtn"]) {
    assert.ok(app.includes('$("#' + id + '")') || app.includes("$(\"" + id + "\")"), "Missing app handler reference: " + id);
  }
  for (const id of ["openAttachmentTrashBtn", "attachmentTrashClose", "attachmentTrashList"]) {
    assert.ok(attachments.includes('$("#' + id + '")') || attachments.includes("$(\"" + id + "\")"), "Missing attachment handler reference: " + id);
  }
  for (const fn of ["openTrash", "restoreTrash", "permanentlyDeleteTrash"]) {
    assert.ok(attachments.includes("function " + fn), "Missing recycle-bin function: " + fn);
  }
});

await check("Sync health panel reports state, recovery counts, and last successful sync", () => {
  for (const id of ["syncHealthPanel", "syncHealthState", "projectRealtimeStatus", "syncLocalCount", "syncTrashCount", "syncConflictCount", "syncLastSuccess"]) {
    assert.ok(html.includes('id="' + id + '"'), "Missing sync health element: " + id);
  }
  assert.match(app, /function renderSyncHealth\(\)/);
  assert.match(app, /syncHealthState="syncing"/);
  assert.match(app, /syncLastSuccessAt=new Date\(\)\.toISOString\(\)/);
  assert.match(app, /syncHealthState="error"/);
  assert.match(app, /renderSyncHealth\(\);renderSyncQueue\(\);\s*if\(syncPending\)/);
  assert.ok(html.includes('id="syncReconcileAlert"'), "Persistent reconciliation failures must have a dedicated accessible alert");
  assert.match(app, /projectReconcileFailureCount>=3/, "The alert must escalate after three consecutive failed checks");
  assert.match(app, /projectReconcileFailureCount=0;\s*projectReconcileLastError="";\s*projectReconcileLastAttemptAt=null/, "Reconciliation state must reset when the account scope starts again");
});

await check("Self-healing sync retries transient failures safely without overwriting newer cloud versions", () => {
  assert.match(app, /function isRetryableSyncError\(error\)/);
  assert.match(app, /status===401\|\|status===403/);
  assert.match(app, /status===408\|\|status===429\|\|status>=500/);
  assert.match(app, /const SYNC_RETRY_MAX_ATTEMPTS = 5/);
  assert.match(app, /Math\.min\(30000,1000\*Math\.pow\(2,syncRetryAttempt\)\)/);
  assert.match(app, /0\.8\+Math\.random\(\)\*0\.4/);
  assert.match(app, /function scheduleSyncRetry\(owner,error\)/);
  assert.match(app, /function resumeSyncRetry\(\)/);
  assert.match(app, /!navigator\.onLine\|\|document\.visibilityState!=="visible"/);
  assert.match(app, /scheduleSyncRetry\(owner,error\)/);
  assert.match(app, /document\.visibilityState!=="visible"\)return;[\s\S]*?resumeSyncRetry\(\)/);
  assert.match(app, /if\(syncRetryOwnerId===authUser\.id\)resumeSyncRetry\(\)/);
  assert.match(app, /if\(syncInProgress\)syncPending=true;[\s\S]*?else if\(syncRetryOwnerId!==authUser\.id&&readSyncQueue\(\)\.length\)scheduleQueuedSync\(\)/, "Foreground recovery must resume a pending queue or request a follow-up sync");
  assert.match(app, /window\.addEventListener\("online",\(\)=>\{[\s\S]*?if\(syncInProgress\)syncPending=true;[\s\S]*?else if\(syncRetryOwnerId===authUser\.id\)resumeSyncRetry\(\)/, "Network recovery must mark an active sync for a follow-up pass");

  assert.match(app, /syncHealthState="success";\s*clearSyncQueue\(owner\.id,queueRevision\);\s*clearSyncRetryState\(\)/);
  assert.match(app, /\.eq\("version",expected\)/, "Cloud writes must remain guarded by optimistic version checks");
  assert.match(app, /recordSyncConflict\(project,row/);
  assert.match(app, /syncConflicts\.some\(item=>item\.id===project\.id\)/, "Conflicted local edits must not be auto-retried over cloud data");
  assert.match(app, /function switchStorageScope\(user\)\{\s*clearSyncRetryState\(\)/);
  assert.match(app, /let syncOwnerEpoch = 0/);
  assert.match(app, /syncOwnerEpoch\+\+/);
  assert.match(app, /function isCurrentSyncOwner\(owner,epoch\)/);
  assert.match(app, /syncOneProject\(project,owner,ownerEpoch\)/);
  assert.match(app, /if\(!isCurrentSyncOwner\(owner,ownerEpoch\)\)return/);
  assert.match(app, /localStorage\.setItem\(KEY\+":user:"\+owner\.id,JSON\.stringify\(projects\)\)/, "Stale sync responses must not write into the newly selected account scope");
assert.match(app, /const ownerId=authUser\.id,ownerEpoch=syncOwnerEpoch;syncQueueTimer=setTimeout/);
  assert.match(app, /authUser\?\.id===ownerId&&syncOwnerEpoch===ownerEpoch&&cloudReady/);
  assert.match(app, /async function refreshProjectsFromRealtime\(ownerId\)\{[\s\S]*?const owner=authUser,ownerEpoch=syncOwnerEpoch;[\s\S]*?if\(!isCurrentSyncOwner\(owner,ownerEpoch\)\)return;/);
  assert.match(app, /let projectReconcileRunToken = 0/);
  assert.match(app, /runToken===projectReconcileRunToken/);
  assert.match(app, /stopProjectRealtime\(\);\s*projectReconcileRunToken\+\+;\s*projectReconcileInProgress=false/);
  assert.match(app, /syncOwnerEpoch!==ownerEpoch/);
});

await check("Realtime reconciliation rejects replayed events and stale cloud snapshots", () => {
  const refreshStart = app.indexOf("async function refreshProjectsFromRealtime(ownerId)");
  const refreshEnd = app.indexOf("let networkRecoveryTimer", refreshStart);
  assert.ok(refreshStart >= 0 && refreshEnd > refreshStart, "Realtime reconciliation function must be present");
  const refresh = app.slice(refreshStart, refreshEnd);
  assert.match(refresh, /const knownVersion=Math\.max\(seenVersion,[\s\S]*?tombVersion\)/,
    "Reconciliation must compare cloud versions against both active and tombstoned local versions");
  assert.match(refresh, /cloudVersion<knownVersion\)continue/,
    "An older delayed snapshot must be ignored before it can mutate local state");
  assert.match(refresh, /const hasPendingLocal=queuedIds\.has\(id\)/);
  assert.match(refresh, /if\(hasPendingLocal\)[\s\S]*?recordSyncConflict\(local,row/,
    "A newer cloud snapshot must not overwrite a locally queued edit");
  assert.match(refresh, /if\(row\.deleted_at\)[\s\S]*?if\(hasPendingLocal&&local\)[\s\S]*?recordSyncConflict\(local,row/,
    "A cloud tombstone must preserve local edits as a conflict instead of silently deleting them");
  assert.match(refresh, /if\(tomb\)[\s\S]*?tomb\.deletedAt=row\.deleted_at[\s\S]*?tomb\._cloudVersion=cloudVersion/,
    "A newer tombstone must advance the stored cloud version");
  assert.match(app, /const previous=projectRealtimeSeenVersions\.get\(String\(projectId\)\)\|\|0;\s*if\(version<=previous\)return;/,
    "Duplicate or out-of-order Realtime events must not schedule redundant reconciliation");
});

await check("Database project versions and automatic backups preserve the pre-change state", () => {
  assert.match(projectVersionMigration,/new\.user_id is distinct from old\.user_id[\s\S]*?PROJECT_OWNER_IMMUTABLE/,
    "Project owner must remain immutable");
  assert.match(projectVersionMigration,/new\.version := old\.version \+ 1/);
  assert.match(projectVersionMigration,/new\.updated_at := pg_catalog\.clock_timestamp\(\)/);
  assert.match(projectVersionMigration,/before update on public\.projects[\s\S]*?execute function public\.projects_guard_version\(\)/i);
  assert.match(projectBackupMigration,/create table if not exists public\.project_backups/);
  assert.match(projectBackupMigration,/source_version bigint not null default 1/);
  assert.match(projectBackupMigration,/backup_reason in \('project_updated','project_deleted','project_restored','project_removed'\)/);
  assert.match(projectBackupMigration,/after update of data, deleted_at or delete on public\.projects/i);
  assert.match(projectBackupMigration,/old\.data is distinct from new\.data[\s\S]*?old\.deleted_at is distinct from new\.deleted_at/);
  assert.match(projectBackupMigration,/greatest\(coalesce\(old\.version, 1\), 1\)/);
  assert.match(projectBackupMigration,/order by created_at desc, id desc[\s\S]*?offset 20/i);
  assert.match(projectBackupMigration,/revoke insert, update, delete, truncate, references, trigger on public\.project_backups from anon, authenticated/i);
  assert.match(projectBackupMigration,/grant select on public\.project_backups to authenticated/i);
});

await check("Browser roles cannot TRUNCATE protected user tables or create triggers/references", () => {
  const sql=clientPrivilegeMigration.toLowerCase();
  for(const table of ["account_backup_settings","project_attachment_trash","sync_device_sessions","sync_monitor_events"]) {
    assert.ok(sql.includes("public."+table), "Missing protected table: "+table);
  }
  assert.match(sql,/revoke\s+truncate,\s*references,\s*trigger[\s\S]*?from\s+public,\s*anon,\s*authenticated/i,
    "The migration must revoke RLS-bypassing and unnecessary table privileges from every browser role");
  assert.doesNotMatch(sql,/grant\s+(?:all|truncate|references|trigger)/i,
    "The migration must not re-grant broad browser privileges");
});

await check("Privileged notification RPC requires an active administrator", () => {
  const sql=activeAdminNotificationMigration.toLowerCase();
  assert.match(sql,/create or replace function private\.admin_send_notification_impl/);
  assert.match(sql,/where p\.id\s*=\s*auth\.uid\(\)[\s\S]*?p\.role\s*=\s*'admin'[\s\S]*?p\.account_status\s*=\s*'active'/,
    "The actor must be both an administrator and an active account");
  assert.match(sql,/security definer[\s\S]*?set search_path to ''/,
    "The privileged implementation must keep its hardened search_path");
  assert.match(sql,/target account is unavailable or suspended/,
    "Notification delivery must continue to reject unavailable target accounts");
});

await check("Account status helper cannot be used to probe other users through the Data API", () => {
  const sql=accountStatusHelperMigration.toLowerCase();
  assert.match(sql,/create or replace function private\.current_account_is_active\(\)/);
  assert.match(sql,/auth\.uid\(\) is not null[\s\S]*?private\.account_is_active\(auth\.uid\(\)\)/,
    "The exposed RLS helper must be scoped to the caller identity");
  assert.match(sql,/revoke all on function private\.account_is_active\(uuid\) from public, anon, authenticated/);
  assert.match(sql,/grant execute on function private\.current_account_is_active\(\) to authenticated/);
  assert.equal((sql.match(/alter policy /g)||[]).length,11,"All 11 account/project/notification RLS policies must use the caller-scoped helper");
  assert.doesNotMatch(sql,/private\.account_is_active\(\(select auth\.uid\(\)\)\)/,
    "RLS policies must not expose the parameterized helper");
});

await check("Project backup restoration is isolated from account switches and concurrent local edits", () => {
  const start = app.indexOf("async function restoreProjectBackup()");
  const end = app.indexOf("function isRetryableSyncError", start + 10);
  assert.ok(start >= 0 && end > start, "Project backup restore handler must be present");
  const restore = app.slice(start, end);
  assert.match(restore, /const owner=authUser,ownerId=owner\.id,ownerEpoch=syncOwnerEpoch/);
  assert.match(restore, /syncArchiveRestoreInProgress=true/);
  assert.match(restore, /if\(!isCurrentSyncOwner\(owner,ownerEpoch\)\)return/g, "Every awaited cloud boundary must revalidate the account epoch");
  assert.match(restore, /backupProjectFingerprint\(localBeforeWrite\)!==localFingerprintAtStart/, "Local edits during backup lookup must abort before changing cloud data");
  assert.match(restore, /\.eq\("version",Number\(row\.version\)\)/, "Restore must use an optimistic version guard");
  assert.match(restore, /localStorage\.setItem\(KEY\+":user:"\+ownerId/);
  assert.match(restore, /finally\{syncArchiveRestoreInProgress=false;button\.disabled=false;\}/);
  const postWrite = restore.slice(restore.indexOf("const localNow="));
  assert.match(postWrite, /syncInProgress\|\|syncPending\|\|syncQueueTimer\|\|readSyncQueue\(ownerId\)\.length/, "Changes queued while the cloud update is in flight must be retained as a conflict");
});

await check("Sync conflict resolution revalidates the cloud version before applying a user choice", () => {
  const start = app.indexOf("function resolveSyncConflict");
  const end = app.indexOf("\\n  function ", start + 10);
  const resolver = app.slice(start, end > start ? end : start + 10000);
  assert.ok(start >= 0, "Conflict resolver must be present");
  assert.match(resolver, /Number\(row\.version\)!==Number\(conflict\.cloudVersion\)/,
    "Conflict choices must be rejected if the cloud row changed after the conflict was recorded");
  assert.match(resolver, /\.eq\("version",Number\(row\.version\)\)/,
    "A local-wins resolution must use a conditional version update");
  assert.match(resolver, /recordSyncConflict/,
    "A failed conditional update must preserve the competing versions for review");
});

await check("Admin cloud activity monitor is aggregate-only and role-protected", async () => {
  for (const id of ["adminSyncActiveUsers", "adminSyncActiveProjects", "adminSyncDeletedProjects", "adminSyncProjects24h", "adminSyncAccounts15m", "adminSyncStaleAccounts", "adminSyncActiveDevices", "adminSyncUsersWithDevices", "adminSyncUnreadNotifications", "adminSyncNotifications24h", "adminSyncEvents24h", "adminSyncFailures24h", "adminSyncConflicts24h", "adminSyncLastUpdate", "refreshAdminSyncHealthBtn"]) {
    assert.ok(html.includes('id="' + id + '"'), "Missing admin sync monitor element: " + id);
  }
  assert.match(app, /async function loadAdminSyncHealth\(\)/);
  assert.match(app, /rpc\("admin_sync_health_overview"\)/);
  assert.match(app, /const latencyStartedAt=performance\.now\(\)/);
  assert.match(app, /const ADMIN_SYNC_LATENCY_HISTORY_KEY=/);
  assert.match(app, /function readAdminSyncLatencyHistory\(\)/);
  assert.match(app, /function renderAdminSyncLatencyHistory\(\)/);
  assert.match(app, /function getAdminSyncLatencyAlert\(rows\)/);
  assert.match(app, /function readAdminSyncLatencyAlertHistory/);
  assert.match(app, /function recordAdminSyncLatencyAlertTransition/);
  assert.match(app, /function renderAdminSyncLatencyAlertHistory/);
  assert.match(app, /function exportAdminSyncLatencyAlertHistory/);
  assert.match(app, /ADMIN_SYNC_LATENCY_ALERT_HISTORY_KEY/);
  assert.match(app, /previous!=="slow"/);
  assert.match(app, /previous==="slow"/);
  assert.ok(app.includes("ai-projects-hub-sync-alerts.csv"));
  assert.match(app, /exportAdminSyncLatencyAlertHistoryBtn.*exportAdminSyncLatencyAlertHistory/);
  assert.match(html, /id="adminSyncLatencyAlertHistory"/);
  assert.match(html, /id="exportAdminSyncLatencyAlertHistoryBtn"/);
  assert.ok(css.includes('.admin-sync-alert-history-list li[data-state="recovered"]'));
  assert.match(app, /rows\.length<9/);
  assert.match(app, /rows\.slice\(-9,-3\)/);
  assert.match(app, /rows\.slice\(-3\)/);
  assert.match(app, /Math\.max\(800,baseline\*1\.75\)/);
  assert.match(app, /consecutiveSlow&&recentAverage>=threshold/);
  assert.match(app, /adminSyncLatencyAlert/);
  assert.match(html, /id="adminSyncLatencyAlert"/);
  assert.match(css, /\.admin-sync-latency-alert\[data-state="slow"\]/);

  assert.match(app, /function recordAdminSyncLatencySample\(ms\)/);
  assert.match(app, /function exportAdminSyncLatencyHistory\(\)/);
  assert.match(app, /ai-projects-hub-sync-latency\.csv/);
  assert.match(app, /exportAdminSyncLatencyHistoryBtn.*exportAdminSyncLatencyHistory/);
  assert.match(html, /id="exportAdminSyncLatencyHistoryBtn"/);

  assert.match(app, /localStorage\.setItem\(ADMIN_SYNC_LATENCY_HISTORY_KEY/);
  assert.match(app, /rows\.slice\(-60\)/);
  assert.match(app, /recordAdminSyncLatencySample\(roundTripMs\)/);
  for (const id of ["adminSyncLatencyHistoryChart", "adminSyncLatencyHistorySummary"]) {
    assert.ok(html.includes('id="' + id + '"'), "Missing local latency history element: " + id);
  }
  assert.match(html, /آخر 10 قياسات · محفوظة على هذا المتصفح فقط/);
  assert.match(css, /\.admin-sync-latency-chart/);

  assert.match(app, /performance\.now\(\)-latencyStartedAt/);
  assert.match(app, /adminSyncHealthLatency/);
  assert.match(html, /id="adminSyncHealthLatency"/);
  assert.match(html, /زمن استجابة استعلام الصحة \(ذهاب وعودة\)/);
  assert.match(app, /function startAdminSyncHealthAutoRefresh\(\)/);
  assert.match(app, /adminSyncHealthRefreshTimer=setInterval\([\s\S]*?\},60000\)/, "Admin health metrics should refresh every 60 seconds");
  assert.match(app, /document\.visibilityState!=="visible"\|\|!navigator\.onLine/, "Background tabs and offline clients must skip refreshes");
  assert.match(app, /if\(!authenticatedReady\)stopAdminSyncHealthAutoRefresh\(\)/, "Auto refresh must stop when authentication is unavailable");
  const migration = await read("supabase/migrations/20270102050000_admin_sync_health_overview.sql");
  assert.match(migration, /p\.role = 'admin'/);
  assert.match(migration, /p\.account_status = 'active'/);
  assert.match(migration, /security definer/i);
  assert.match(migration, /revoke all on function public\.admin_sync_health_overview\(\) from public, anon/i);
  assert.doesNotMatch(migration, /project_data|entity_name|\x27email\x27|\x27user_id\x27/i, "Aggregate health RPC must not expose project payloads or per-user identifiers");
  for (const id of ["adminSyncAlertsList", "adminSyncAlertsFeedback", "refreshAdminSyncAlertsBtn"]) {
    assert.ok(html.includes('id="' + id + '"'), "Missing smart sync alert control: " + id);
  }
  assert.match(app, /rpc\("admin_sync_alerts_overview"\)/);
  assert.match(app, /repeated_failures/);
  assert.match(app, /repeated_conflicts/);
  assert.match(app, /unresolved_offline/);
  assert.match(app, /loadAdminSyncAlerts\(\)\.catch/);
  for (const id of ["runAdminSyncDiagnosticsBtn", "adminSyncDiagnosticsList", "adminSyncDiagnosticsFeedback"]) {
    assert.ok(html.includes('id="' + id + '"'), "Missing sync diagnostics control: " + id);
  }
  assert.match(app, /function renderAdminSyncDiagnostics\(\)/);
  assert.match(app, /async function runAdminSyncDiagnostics\(\)/);
  assert.match(app, /Promise\.allSettled\(\[loadAdminSyncHealth\(\),loadAdminSyncAlerts\(\)\]\)/);
  assert.match(app, /repeated_failures|sync_failures_24h/);
  assert.match(app, /تعارضات بيانات تحتاج مراجعة/);
  assert.match(app, /لا تفرض الكتابة فوق النسخة الأخرى تلقائياً/);
  assert.match(html, /لا ينفذ إصلاحات تلقائية/);
  assert.doesNotMatch(app.slice(app.indexOf("function renderAdminSyncDiagnostics"), app.indexOf("async function loadAdminDashboard")), /\.from\(["'](?:profiles|projects|sync_device_sessions|user_notifications)["']\)/, "Diagnostics must use aggregate RPC summaries only");
  const smartAlertsMigration = await read("supabase/migrations/20270102012000_admin_sync_smart_alerts.sql");
  assert.match(smartAlertsMigration, /p\.role = 'admin'/);
  assert.match(smartAlertsMigration, /p\.account_status = 'active'/);
  assert.match(smartAlertsMigration, /security definer/i);
  assert.match(smartAlertsMigration, /interval '30 minutes'/);
  assert.match(smartAlertsMigration, /interval '60 minutes'/);
  assert.match(smartAlertsMigration, /interval '15 minutes'/);
  assert.doesNotMatch(smartAlertsMigration, /project_data|email|device_label/i, "Smart alerts must expose aggregate counts only");
  const unifiedMigration = await read("supabase/migrations/20270102104822_admin_sync_health_unified_metrics.sql");
  assert.match(unifiedMigration, /active_device_sessions/);
  assert.match(unifiedMigration, /users_with_active_devices/);
  assert.match(unifiedMigration, /unread_notifications/);
  assert.match(unifiedMigration, /notifications_created_24h/);
  assert.match(unifiedMigration, /sync_events_24h/);
  assert.match(unifiedMigration, /sync_failures_24h/);
  assert.match(unifiedMigration, /sync_conflicts_24h/);
  assert.match(unifiedMigration, /p\.role = 'admin'/);
  assert.match(unifiedMigration, /p\.account_status = 'active'/);
  assert.match(unifiedMigration, /interval '2 minutes'/);
  assert.doesNotMatch(unifiedMigration, /device_label|email|project_data|entity_name/i, "Unified metrics must remain aggregate-only");
  for (const [id, field] of [["adminSyncActiveDevices","active_device_sessions"],["adminSyncUsersWithDevices","users_with_active_devices"],["adminSyncUnreadNotifications","unread_notifications"],["adminSyncNotifications24h","notifications_created_24h"],["adminSyncEvents24h","sync_events_24h"],["adminSyncFailures24h","sync_failures_24h"],["adminSyncConflicts24h","sync_conflicts_24h"]]) {
    assert.ok(app.includes(id + ":summary." + field), "Missing dashboard binding for " + field);
  }
});

await check("Account-wide cloud backups use guarded RPCs and optimistic restore checks", async () => {
  for (const id of ["accountBackupBtn", "accountBackupsDialog", "createAccountBackupBtn", "accountBackupsList", "accountBackupsFeedback"]) {
    assert.ok(html.includes('id="' + id + '"'), "Missing account backup control: " + id);
  }
  assert.match(app, /rpc\("create_account_backup"\)/);
  assert.match(app, /rpc\("account_backup_state_token"\)/);
  assert.match(app, /rpc\("restore_account_backup"/);
  assert.match(app, /ACCOUNT_BACKUP_CONFLICT/);
  const migration = await read("supabase/migrations/20270102060000_account_wide_cloud_backups.sql");
  assert.match(migration, /auth\.uid\(\)/);
  assert.match(migration, /private\.account_is_active/);
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /p_expected_state_token/);
  assert.match(migration, /version=projects\.version\+1/);
  assert.match(migration, /offset 10/i);
  assert.match(migration, /revoke all privileges on table public\.account_backups from public,\s*anon,\s*authenticated/i);
  assert.match(migration, /grant select on table public\.account_backups to authenticated/i);
  const grants = await read("supabase/migrations/20270102061000_grant_account_backup_rpc_execution.sql");
  assert.match(grants, /to authenticated/i);
  const locking = await read("supabase/migrations/20270102062000_lock_account_backup_restore_state.sql");
  assert.match(locking, /lock table public\.projects in share mode/i);
  assert.match(locking, /lock table public\.projects in share row exclusive mode/i);
});

await check("Daily and weekly account backup schedules are opt-in and database scheduled", async () => {
  for (const id of ["dailyBackupEnabled", "weeklyBackupEnabled", "saveBackupScheduleBtn", "backupScheduleFeedback"]) {
    assert.ok(html.includes('id="' + id + '"'), "Missing schedule control: " + id);
  }
  assert.match(app, /from\("account_backup_settings"\)/);
  assert.match(app, /daily_enabled/);
  assert.match(app, /weekly_enabled/);
  assert.match(app, /backup_type/);
  const migration = await read("supabase/migrations/20270102064000_account_backup_schedules.sql");
  assert.match(migration, /create extension if not exists pg_cron/i);
  assert.match(migration, /cron\.schedule/);
  assert.match(migration, /'15 2 \* \* \*'/);
  assert.match(migration, /when 'daily' then 14 when 'weekly' then 8 else 10/i);
  assert.match(migration, /account_backup_settings enable row level security/i);
  const schedulerLockFix = await read("supabase/migrations/20270102065000_remove_scheduler_project_table_lock.sql");
  assert.doesNotMatch(schedulerLockFix, /lock table public\\.projects/i);
  const quotaFix = await read("supabase/migrations/20270102063000_restore_backup_quota_safe_order.sql");
  assert.ok(quotaFix.indexOf("update public.projects p set deleted_at") < quotaFix.indexOf("for v_item in select value"));
});


await check("Account backup integrity verification and audit history are owner-scoped", async () => {
  assert.ok(html.includes('id="accountBackupEventsList"'));
  assert.match(app, /rpc\("verify_account_backup"/);
  assert.match(app, /from\("account_backup_events"\)/);
  assert.match(app, /data-account-backup-verify/);
  const migration = await read("supabase/migrations/20270102066000_account_backup_integrity_and_audit.sql");
  assert.match(migration, /snapshot_checksum/);
  assert.match(migration, /md5\(v_backup\.projects_snapshot::text\)/);
  assert.match(migration, /ACCOUNT_BACKUP_CORRUPT/);
  assert.match(migration, /account_backup_events enable row level security/i);
  assert.match(migration, /Users read own backup events/);
});

await check("Single-project backup restore is isolated, previewed, and quota guarded", async () => {
  assert.ok(html.includes('id="accountBackupProjectRestoreDialog"'));
  assert.match(app, /rpc\("list_account_backup_projects"/);
  assert.match(app, /rpc\("preview_account_backup_project"/);
  assert.match(app, /rpc\("restore_account_backup_project"/);
  assert.match(app, /data-account-backup-projects/);
  assert.ok(html.includes('id="accountBackupProjectDiff"'), "Restore preview must show a comparison summary");
  assert.match(app, /function stableBackupValue\(value\)/);
  assert.match(app, /function backupProjectFingerprint\(value\)/);
  assert.match(app, /الحقول المختلفة بين الحالة الحالية والنسخة/);
  assert.match(app, /يلزم اتصال سحابي نشط لمقارنة النسخة الحالية قبل الاستعادة/);
  assert.match(app, /selectedBackupProjectLocalFingerprint!==backupProjectFingerprint\(currentLocalBackupProject\(selectedBackupProjectId\)\)/, "Local edits made after preview must block restore");
  assert.match(app, /تغيرت البيانات المحلية بعد المعاينة/);
  const migration = await read("supabase/migrations/20270102067000_account_backup_single_project_restore.sql");
  assert.match(migration, /PROJECT_QUOTA_EXCEEDED/);
  assert.match(migration, /ACCOUNT_BACKUP_CONFLICT/);
  assert.match(migration, /snapshot_checksum/);
  assert.match(migration, /project_restore_succeeded/);
  assert.match(migration, /where p\.user_id=auth\.uid\(\)/);
  const permissions = await read("supabase/migrations/20270102068000_secure_single_project_backup_restore_rpc.sql");
  assert.match(permissions, /revoke all on function public\.restore_account_backup_project/);
  assert.match(permissions, /grant execute on function public\.restore_account_backup_project\(uuid,uuid,text\) to authenticated/);
});
await check("Sync monitoring stores private per-account events and receives realtime updates", async () => {
  assert.match(app, /from\("sync_monitor_events"\)/);
  assert.match(app, /function startSyncMonitorRealtime\(\)/);
  assert.match(app, /appendSyncMonitorEvent\("sync_succeeded"/);
  assert.match(app, /appendSyncMonitorEvent\("network_offline"/);
  assert.match(app, /appendSyncMonitorEvent\(conflict\?"conflict_detected":"sync_failed"/);
  assert.match(app, /syncMonitorQueueKey\(ownerId\)/);
  const migration = await read("supabase/migrations/20270102069000_sync_monitor_event_history.sql");
  assert.match(migration, /enable row level security/i);
  assert.match(migration, /Users read own sync monitor events/i);
  assert.match(migration, /Users insert own sync monitor events/i);
  assert.match(migration, /alter publication supabase_realtime add table public\.sync_monitor_events/i);
  assert.match(migration, /revoke all on public\.sync_monitor_events from anon, public/i);
});
await check("Realtime reconciliation ignores stale snapshots before applying deletes or restores", () => {
  const start = app.indexOf("async function refreshProjectsFromRealtime(ownerId){");
  const end = app.indexOf("let networkRecoveryTimer=null;", start);
  assert.ok(start >= 0 && end > start, "Realtime reconciliation function must exist");
  const reconcile = app.slice(start, end);
  const guard = reconcile.indexOf("const knownVersion=Math.max(seenVersion,Number.isFinite(knownLocalVersion)?knownLocalVersion:0,Number.isFinite(tombVersion)?tombVersion:0)");
  const staleCheck = reconcile.indexOf("if(Number.isFinite(cloudVersion)&&cloudVersion<knownVersion)continue;");
  const deleteBranch = reconcile.indexOf("if(row.deleted_at){");
  assert.ok(guard >= 0 && staleCheck > guard && deleteBranch > staleCheck, "Stale version guard must run before deleted/restored state is applied");
  assert.match(reconcile,/const knownLocalVersion=Number\(local\?\._cloudVersion\),tombVersion=Number\(tomb\?\._cloudVersion\)/);
  assert.match(reconcile,/projectRealtimeSeenVersions\.set\(id,cloudVersion\)/);
  assert.match(reconcile,/if\(Number\.isFinite\(localVersion\)&&Number\.isFinite\(cloudVersion\)&&cloudVersion<localVersion\)continue/);
});

await check("Device heartbeat is account-scoped, privacy-minimizing, and expires stale sessions", async () => {
  assert.match(app, /from\("sync_device_sessions"\)\.update/);
  assert.match(app, /\.is\("ended_at",null\)\.select\("session_id"\)/);
  assert.match(app, /from\("sync_device_sessions"\)\.insert/);
  assert.doesNotMatch(app, /from\("sync_device_sessions"\)\.upsert/);
  assert.match(app, /setInterval\(sendSyncDeviceHeartbeat,30000\)/);
  assert.match(app, /now-Date\.parse\(item\.last_seen_at\)<=90000/);
  assert.match(app, /endSyncDeviceSession\(\)/);
  assert.match(app, /terminateOtherSyncDeviceSession\(targetSessionId,button\)/);
  assert.match(app, /targetSessionId===syncDeviceSessionId/);
  assert.match(app, /\.eq\("session_id",targetSessionId\)\.is\("ended_at",null\)/);
  assert.match(app, /signOut\(\{scope:"local"\}\)/);
  assert.match(app, /data-end-sync-session=/);
  assert.match(app, /لا يمكن إنهاء هذه الجلسة من هنا/);
  assert.match(app, /table:"sync_device_sessions",filter:"user_id=eq\."\+ownerId/);
  assert.doesNotMatch(app, /navigator\.userAgent|screen\.width|device_fingerprint/i);
  const migration = await read("supabase/migrations/20270102070000_sync_device_heartbeat_sessions.sql");
  assert.match(migration, /enable row level security/i);
  assert.match(migration, /Users read own device sessions/i);
  assert.match(migration, /Users update own device sessions/i);
  assert.match(migration, /revoke all on public\.sync_device_sessions from anon, public/i);
  assert.match(migration, /alter publication supabase_realtime add table public\.sync_device_sessions/i);
  const labels = await read("supabase/migrations/20270102071000_allow_coarse_device_labels.sql");
  assert.match(labels, /drop constraint if exists sync_device_sessions_device_label_check/i);
  assert.match(labels, /char_length\(device_label\) between 1 and 48/i);
});
await check("Personal activity history Realtime rejects stale account generations and loads", () => {
  assert.ok(app.includes('table:"activity_logs",filter:"user_id=eq."+ownerId'));
  assert.ok(app.includes("function startAccountActivityRealtime()"));
  assert.ok(app.includes("function stopAccountActivityRealtime()"));
  assert.ok(app.includes("let accountActivityLoadToken = 0"));
  assert.ok(app.includes("const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch,loadToken=++accountActivityLoadToken"));
  assert.ok(app.includes("!isCurrentSyncOwner(owner,ownerEpoch)||loadToken!==accountActivityLoadToken"));
  assert.ok(app.includes("if(isCurrentSyncOwner(owner,ownerEpoch))loadAccountActivity()"));
  const stopActivity=app.slice(app.indexOf("function stopAccountActivityRealtime()"),app.indexOf("function startAccountActivityRealtime()"));
  assert.ok(stopActivity.includes("accountActivityLoadToken++"));
  assert.ok(stopActivity.includes("clearTimeout(accountActivityRealtimeTimer)"));
  assert.ok(stopActivity.includes("removeChannel(accountActivityChannel)"));
  assert.match(readme, /20270102040000_enable_account_activity_realtime\.sql/);
});
await check("Notification Realtime and mutations reject stale account generations", () => {
  assert.ok(app.includes("let notificationLoadToken = 0"));
  assert.ok(app.includes("const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch,loadToken=++notificationLoadToken"));
  assert.ok(app.includes("!isCurrentSyncOwner(owner,ownerEpoch)||loadToken!==notificationLoadToken"));
  assert.ok(app.includes("if(isCurrentSyncOwner(owner,ownerEpoch))setNotificationFeedback"));
  assert.ok(app.includes("notificationLoadToken++;"));
  assert.ok(app.includes("const owner=authUser,ownerEpoch=syncOwnerEpoch;"));
  assert.ok(app.includes("if(!isCurrentSyncOwner(owner,ownerEpoch))return;"));
  assert.ok(app.includes("await loadNotifications()"));
});
await check("Sync monitor Realtime ignores stale account callbacks and debounces event bursts", () => {
  assert.ok(app.includes("let syncMonitorLoadToken = 0"));
  assert.ok(app.includes("let syncMonitorRealtimeTimer = null"));
  assert.ok(app.includes("const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch,loadToken=++syncMonitorLoadToken"));
  assert.ok(app.includes("!isCurrentSyncOwner(owner,ownerEpoch)||loadToken!==syncMonitorLoadToken"));
  assert.ok(app.includes("if(isCurrentSyncOwner(owner,ownerEpoch))loadSyncMonitorEvents()"));
  assert.ok(app.includes("syncMonitorRealtimeTimer=setTimeout"));
  assert.ok(app.includes("syncMonitorLoadToken++;"));
});
await check("Account scope changes stop the previous device heartbeat before the next account starts", () => {
  const start=app.indexOf("function switchStorageScope(user)");
  const end=app.indexOf("function persist()",start);
  const scope=app.slice(start,end);
  assert.ok(scope.includes("syncOwnerEpoch++;"));
  assert.ok(scope.includes("stopSyncDeviceHeartbeat();"));
  assert.ok(scope.includes("syncDeviceSessionsLoadToken++;"));
  assert.ok(scope.indexOf("stopSyncDeviceHeartbeat();")<scope.indexOf("storageKey = nextStorageKey;"));
  const stop=app.slice(app.indexOf("function stopSyncDeviceHeartbeat()"),app.indexOf("function startSyncDeviceHeartbeat()"));
  assert.ok(stop.includes("clearInterval(syncDeviceHeartbeatTimer)"));
  assert.ok(stop.includes("syncDeviceHeartbeatOwnerId=null"));
  assert.ok(stop.includes("syncDeviceSessionId=null"));
  assert.ok(stop.includes("syncDeviceHeartbeatInProgress=false"));
});

await check("Device session loads reject stale account generations", () => {
  assert.ok(app.includes("let syncDeviceSessionsLoadToken = 0"));
  assert.ok(app.includes("const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch,loadToken=++syncDeviceSessionsLoadToken"));
  assert.ok(app.includes("!isCurrentSyncOwner(owner,ownerEpoch)||loadToken!==syncDeviceSessionsLoadToken"));
  assert.ok(app.includes("syncDeviceSessionsLoadToken++;"));
});

await check("Device heartbeat and session termination stop acting on stale account context", () => {
  assert.ok(app.includes("const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch,sessionId=getSyncDeviceSessionId(ownerId)"));
  assert.ok(app.includes("if(!isCurrentSyncOwner(owner,ownerEpoch))return;"));
  assert.ok(app.includes("finally{if(isCurrentSyncOwner(owner,ownerEpoch))syncDeviceHeartbeatInProgress=false;}"));
  assert.ok(app.includes("const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch;"));
  assert.ok(app.includes("if(!isCurrentSyncOwner(owner,ownerEpoch))return;\n      if(error)throw error;"));
});


await check("Account quota UI matches the effective database-enforced per-user quota", () => {
  assert.ok(app.includes("async function loadAccountQuota()"));
  assert.ok(app.includes('from("user_project_quotas")'));
  assert.ok(app.includes("await loadAccountQuota();"), "Plan refresh must reload the effective account quota");
  assert.ok(!app.includes("accountProjectLimit=Number(isCurrent?plan?.max_projects"), "Plan display must not override the enforced account quota");
  assert.ok(app.includes('rpc("admin_set_project_quota"'));
  assert.ok(app.includes("value<1||value>500"), "Admin quota input must enforce the 1–500 range");
  assert.ok(html.includes('id="adminUsersBody"'), "Admin user quota controls must remain available");
  assert.ok(app.includes("data-admin-quota-save"));
});

await check("Supabase browser configuration contains no privileged key", () => {
  assert.match(config, /publishableKey\s*:/);
  assert.doesNotMatch(config, /["'](?:service_role|sb_secret_)[^"']+["']/i, "A privileged key value appears in browser config");
  assert.doesNotMatch(config, /eyJ[A-Za-z0-9_-]{30,}\./, "A JWT-like secret appears in browser config");
});

await check("Security and cloud-recovery migrations are present", async () => {
  const dir = resolve(root, "supabase/migrations");
  const files = await readdir(dir);
  for (const prefix of [
    "20270102010000_add_project_version_backups.sql",
    "20270102012000_lock_down_project_backup_access.sql",
    "20270102020000_add_project_attachment_trash.sql",
    "20270102030000_secure_admin_account_events_rls.sql",
    "20270102040000_enable_account_activity_realtime.sql",
    "20270102050000_admin_sync_health_overview.sql",
    "20270102060000_account_wide_cloud_backups.sql",
    "20270102061000_grant_account_backup_rpc_execution.sql",
    "20270102062000_lock_account_backup_restore_state.sql",
    "20270102063000_restore_backup_quota_safe_order.sql",
    "20270102064000_account_backup_schedules.sql",
    "20270102065000_remove_scheduler_project_table_lock.sql",
    "20270102066000_account_backup_integrity_and_audit.sql",
    "20270102067000_account_backup_single_project_restore.sql",
    "20270102068000_secure_single_project_backup_restore_rpc.sql",
    "20270102071000_allow_coarse_device_labels.sql"
  ]) {
    assert.ok(files.includes(prefix), "Missing migration: " + prefix);
  }
});

await check("Activity Realtime migration is idempotent and preserves existing RLS isolation", async () => {
  const migration = await read("supabase/migrations/20270102040000_enable_account_activity_realtime.sql");
  assert.match(migration, /to_regclass\('public\.activity_logs'\)/);
  assert.match(migration, /pg_publication_tables/);
  assert.match(migration, /alter publication supabase_realtime add table public\.activity_logs/i);
  assert.doesNotMatch(migration, /disable row level security|drop policy|create policy/i);
});

await check("README documents local-only operation and avoids automatic deployment", () => {
  assert.match(readme, /الموقع غير منشور/);
  assert.match(readme, /لا تنفّذ نشر Netlify/);
});

await check("Cross-device Realtime preserves pending local edits and protects cloud tombstones", () => {
  assert.match(app, /filter:"user_id=eq\."\+ownerId/);
  assert.match(app, /const queuedIds=new Set\(readSyncQueue\(ownerId\)\)/);
  assert.match(app, /if\(hasPendingLocal\)\{/);
  assert.match(app, /لم تُستبدل البيانات المحلية/);
  assert.match(app, /حُذف المشروع سحابياً بينما توجد تعديلات محلية لم تُرسل/);
  assert.match(app, /recordSyncConflict\(local,row/);
  assert.match(app, /row\.deleted_at/);
  assert.match(app, /tomb\.restoreRequested\)\{await syncAllProjects\(\);if\(!isCurrentSyncOwner\(owner,ownerEpoch\)\)return;return;\}/);
});

await check("Cross-device Realtime ignores stale versions and deduplicates repeated events", () => {
  assert.match(app, /const projectRealtimeSeenVersions = new Map\(\)/);
  assert.match(app, /if\(version<=previous\)return/);
  assert.match(app, /cloudVersion<localVersion/);
  assert.match(app, /projectRealtimeSeenVersions\.set\(id,cloudVersion\)/);
  assert.match(app, /filter:"user_id=eq\."\+ownerId/);
});

await check("Project Realtime channel reconnects with bounded backoff and cleans up timers", () => {
  assert.match(app, /function scheduleProjectRealtimeReconnect\(ownerId,ownerEpoch=syncOwnerEpoch\)/);
  assert.match(app, /authUser\.id!==ownerId\|\|syncOwnerEpoch!==ownerEpoch\|\|!supabaseClient\|\|!cloudReady/);
  assert.match(app, /const ownerEpoch=syncOwnerEpoch;\s*projectRecoveryWatchdogTimer=setInterval\(\(\)=>\{\s*if\(!authUser\|\|authUser\.id!==ownerId\|\|syncOwnerEpoch!==ownerEpoch\)/);
  assert.match(app, /Math\.min\(30000,1000\*Math\.pow\(2,projectRealtimeReconnectAttempt\)\)/);
  assert.match(app, /status==="CHANNEL_ERROR"\|\|status==="TIMED_OUT"\|\|status==="CLOSED"/);
  assert.match(app, /status==="SUBSCRIBED"/);
  assert.match(app, /clearTimeout\(projectRealtimeReconnectTimer\)/);
  assert.match(app, /function stopProjectRealtime\(\)/);
  assert.match(app, /removeChannel\(projectRealtimeChannel\)/);
  assert.match(app, /authUser\.id!==ownerId/);
});

await check("Realtime diagnostics never log project payloads or personal project data", () => {
  const realtimeStart = app.indexOf("function startProjectRealtime()");
  const realtimeEnd = app.indexOf("function renderAdminNotificationTargets()", realtimeStart);
  const realtime = app.slice(realtimeStart, realtimeEnd);
  assert.doesNotMatch(realtime, /console\.(log|info|debug)\([^)]*(payload|record|row\.data)/i);
  assert.doesNotMatch(realtime, /JSON\.stringify\(payload/);
});


await check("Conflict merge previews before saving and archives both sides before any resolution", () => {
  assert.match(app, /function archiveSyncConflict\(conflict,choice\)/);
  assert.match(app, /syncConflictArchiveKey\(\)/);
  assert.match(app, /data-merge-preview-content/);
  assert.match(app, /data-confirm-merge/);
  assert.match(app, /previewSyncConflictMerge\(m\.dataset\.mergeConflict/);
  assert.match(app, /resolveSyncConflict\(confirmMerge\.dataset\.confirmMerge,"merge",collectConflictMergeChoices\(confirmMerge\.dataset\.confirmMerge\),true\)/);
  assert.match(app, /try\{archiveSyncConflict\(conflict,choice\);\}catch/);
  assert.match(app, /ستُؤرشف النسخة المحلية والسحابية الحاليتان/);
  assert.match(app, /ستُؤرشف النسختان أولاً/);
  const resolveStart=app.indexOf("async function resolveSyncConflict");
  const cloudChoice=app.slice(app.indexOf('if(choice==="cloud"){',resolveStart),app.indexOf('if(choice==="merge"||choice==="local")',resolveStart));
  assert.ok(cloudChoice.indexOf("archiveSyncConflict(conflict,choice)")<cloudChoice.indexOf("projects=projects.map"),"Archive both conflict sides before replacing local data with cloud copy");
  const write=app.indexOf('from("projects").update({data:resolved})',resolveStart);
  assert.ok(app.lastIndexOf("archiveSyncConflict(conflict,choice)",write)>resolveStart,"Archive conflict before cloud update");
});

await check("Field-level conflict merge filters sensitive fields and requires explicit confirmation", () => {
  assert.match(app, /function conflictMergeableKeys\(local,cloud\)/);
  assert.match(app, /CONFLICT_SENSITIVE_KEY/);
  assert.match(app, /function containsSensitiveConflictData\(value\)/);
  assert.match(app, /function sanitizeConflictData\(value\)/);
  assert.match(app, /!containsSensitiveConflictData\(local\?\.\[key\]\)/);
  assert.match(app, /data-merge-choice/);
  assert.match(app, /data-merge-conflict/);
  assert.match(app, /choice==="merge"&&!previewConfirmed/);
  assert.match(app, /if\(!window\.confirm\(confirmationText\)\)return/);
  assert.match(app, /Number\(row\.version\)!==Number\(conflict\.cloudVersion\)/);
  assert.match(app, /\.eq\("version",Number\(row\.version\)\)/);
  assert.match(app, /if\(!row\|\|row\.deleted_at\)/);
  assert.match(app, /النسخة السابقة حُفظت ضمن سجل النسخ/);
  assert.match(app, /from\("project_backups"\)\.select\("id",\{count:"exact",head:true\}\)/);
  assert.match(app, /Number\(count\|\|0\)>=20/);
  assert.match(app, /تغيّر الإصدار السحابي/);
});

await check("Sync refuses to overwrite cloud data when the local cloud version is unknown", () => {
  const start=app.indexOf("async function syncOneProject(");
  const end=app.indexOf("async function syncAllProjects()",start);
  const fn=app.slice(start,end);
  assert.ok(fn.includes("hasKnownVersion=project._cloudVersion!==undefined&&project._cloudVersion!==null&&project._cloudVersion!==\"\""));
  assert.ok(fn.includes("backupProjectFingerprint(cloudData)===backupProjectFingerprint(row.data||{})"));
  assert.ok(fn.includes("لا يحمل المشروع المحلي إصداراً سحابياً موثوقاً"));
  assert.ok(fn.includes("لا يمكن إثبات أساس الإصدار المحلي بأمان"));
  assert.ok(fn.indexOf("if(!hasKnownVersion)")<fn.indexOf('.from("projects").update({data:cloudData})'));
  assert.ok(fn.includes("if(!Number.isFinite(expected)||expected!==current)"));
});

await check("Conflict resolution rejects local edits made after the comparison was opened", () => {
  assert.match(app, /if\(choice!==\"cloud\"\)/);
  assert.match(app, /backupProjectFingerprint\(currentLocal\)!==backupProjectFingerprint\(conflict\.local\|\|\{\}\)/);
  assert.match(app, /تغيّرت النسخة المحلية بعد فتح مقارنة التعارض/);
  assert.match(app, /لم نحفظ الدمج/);
  assert.ok(app.includes("if(!currentLocal||backupProjectFingerprint(currentLocal)!==backupProjectFingerprint(conflict.local||{})){"), "Conflict resolution must reject missing or changed local state");
});

await check("Device sessions show only coarse platform and browser labels", () => {
  assert.match(app, /function getSyncDeviceLabel\(\)/);
  assert.match(app, /navigator\.platform/);
  assert.match(app, /device_label:getSyncDeviceLabel\(\)/);
  assert.match(app, /item\.device_label\|\|"متصفح ويب"/);
});

await check("Sync retry exhaustion is visible and requires a deliberate manual restart", () => {
  assert.match(app, /retryStopped=retryOwnerMatches&&syncRetryAttempt>=SYNC_RETRY_MAX_ATTEMPTS/);
  assert.match(app, /توقفت المحاولات التلقائية بعد /);
  assert.match(app, /syncRetryAttempt>=SYNC_RETRY_MAX_ATTEMPTS\|\|syncRetryTimer/);
  const manualSync=app.slice(app.indexOf('$("syncNowBtn").addEventListener("click"'),app.indexOf('window.addEventListener("offline"'));
  assert.match(manualSync, /clearSyncRetryState\(\)/);
  assert.ok(manualSync.indexOf("clearSyncRetryState()") < manualSync.indexOf("await syncAllProjects()"), "Manual retry must reset an exhausted retry budget before starting");
});

await check("Offline-first sync queue is durable, coalesced, and account-scoped", () => {
  assert.ok(html.includes('id="syncQueueCount"'));
  assert.ok(html.includes('id="syncQueueState"'));
  assert.match(app, /function syncQueueStorageKey\(ownerId=authUser\?\.id\)/);
  assert.match(app, /function enqueueSyncQueue\(ids\)/);
  assert.match(app, /new Set\(\[\.\.\.current,\.\.\.ids\.map\(String\)\]\)/);
  assert.match(app, /SYNC_QUEUE_DEBOUNCE_MS=800/);
  assert.match(app, /function clearSyncQueue\(ownerId,revision\)/);
  assert.match(app, /revision!==syncQueueRevision/);
  assert.match(app, /enqueueSyncQueue\(projects\.map\(project=>project\.id\)\)/);
  assert.match(app, /authUser\?\.id===ownerId&&syncOwnerEpoch===ownerEpoch&&cloudReady&&navigator\.onLine\)syncAllProjects\(\)/);
  assert.match(app, /renderSyncQueue\(\)/);
  assert.match(app, /stopQueuedSync\(\)/);
});


await check("Attachment uploads use Supabase TUS resumable transport with bounded chunks", () => {
  assert.match(attachments, /TUS_CHUNK_SIZE=6\*1024\*1024/);
  assert.match(attachments, /storage\.supabase\.co\/storage\/v1\/upload\/resumable/);
  assert.match(attachments, /method:"POST"/);
  assert.match(attachments, /"Upload-Length":String\(job\.size\)/);
  assert.match(attachments, /"Upload-Metadata":metadata/);
  assert.match(attachments, /method:"PATCH"/);
  assert.match(attachments, /"Upload-Offset":String\(offset\)/);
  assert.match(attachments, /application\/offset\+octet-stream/);
  assert.match(attachments, /method:"HEAD"/);
});

await check("Interrupted attachment uploads persist per-user project resume state", () => {
  assert.match(attachments, /function uploadQueueKey\(\)/);
  assert.match(attachments, /resumable-uploads:/);
  assert.match(attachments, /function readUploadQueue\(\)/);
  assert.match(attachments, /function saveUploadJob\(job\)/);
  assert.match(attachments, /const \{file,\.\.\.stored\}=job/);
  assert.match(attachments, /job\.uploadUrl=uploadUrl;job\.offset=0;saveUploadJob\(job\)/);
  assert.match(attachments, /job\.offset=offset;saveUploadJob\(job\)/);
  assert.match(attachments, /job\.uploaded=true;job\.offset=job\.size/);
  assert.match(attachments, /pending=readUploadQueue\(\)\.map\(job=>\(\{\.\.\.job,file:null\}\)\)/);
  assert.match(attachments, /Number\(job\.lastModified\|\|0\)===Number\(file\.lastModified\|\|0\)/);
});

await check("Attachment resume preserves completed uploads and avoids restarting from zero", () => {
  assert.match(attachments, /if\(offset>job\.size\)/);
  assert.match(attachments, /if\(response\.status===404\|\|response\.status===410\)/);
  assert.match(attachments, /const latestOffset=Number\(latest\.headers\.get\("Upload-Offset"\)\)/);
  assert.match(attachments, /job\.uploaded\?/);
  assert.match(attachments, /pending\.forEach\(job=>removeUploadJob\(job\.path\)\)/);
  assert.match(attachments, /navigator\.onLine/);
  assert.match(attachments, /احتُفظ بجلسة الرفع والملفات المكتملة/);
});

await check("Attachment uploads remain private, account-scoped, and do not expose service credentials", () => {
  assert.match(attachments, /user\.id\+"\/"\+projectId\+"\/"\+crypto\.randomUUID/);
  assert.match(attachments, /authorization:"Bearer "\+token/);
  assert.match(attachments, /apikey:cfg\.publishableKey/);
  assert.doesNotMatch(attachments, /service_role|sb_secret_/i);
  assert.match(attachments, /client\.auth\.getSession\(\)/);
});

await check("Attachment UI explains resuming and displays per-file progress", () => {
  assert.match(html, /أعد اختيار الملف نفسه/);
  assert.match(attachments, /<progress max="100" value="/);
});


await check("Remote project refresh notifies the attachment manager without adding a second Realtime channel", () => {
  assert.match(app, /aihub:remote-projects-updated/);
  assert.match(app, /window\.dispatchEvent\(new CustomEvent\("aihub:remote-projects-updated",\{detail:\{ownerId\}\}\)\)/);
  assert.match(app, /\.on\("postgres_changes",\{event:"\*",schema:"public",table:"projects",filter:"user_id=eq\."\+ownerId\}/);
  assert.match(attachments, /window\.addEventListener\("aihub:remote-projects-updated"/);
  assert.match(attachments, /event\.detail\?\.ownerId!==user\.id/);
});

await check("Remote attachment metadata refresh preserves local removal edits", () => {
  assert.match(attachments, /if\(removed\.length\)/);
  assert.match(attachments, /وصلت تغييرات من جهاز آخر/);
  assert.match(attachments, /existing=Array\.isArray\(project\.attachments\)/);
  assert.match(attachments, /تم تحديث قائمة المرفقات من جهاز آخر تلقائياً/);
});

await check("Private attachments preview and download use authenticated Storage SDK methods", () => {
  assert.match(attachments, /storage\.from\(BUCKET\)\.download\(item\.path\)/);
  assert.match(attachments, /URL\.createObjectURL\(data\)/);
  assert.match(attachments, /URL\.revokeObjectURL/);
  assert.match(attachments, /attachmentPreviewDialog/);
  assert.doesNotMatch(attachments, /getPublicUrl\(/);
  assert.match(html, /id="attachmentPreviewDialog"/);
  assert.match(html, /id="attachmentPreviewDownload"/);
  assert.match(attachments, /data-preview-existing/);
  assert.match(attachments, /data-download-existing/);
});

await check("Attachment preview revokes temporary object URLs when closed", () => {
  assert.match(attachments, /function closeAttachmentPreview\(\)/);
  assert.match(attachments, /attachmentPreviewDialog"\)\.addEventListener\("close"/);
  assert.match(attachments, /if\(previewObjectUrl\)\{URL\.revokeObjectURL\(previewObjectUrl\);previewObjectUrl=null;\}/);
});


await check("Attachment versions are grouped by stable IDs and keep every stored file", () => {
  assert.match(attachments, /function versionGroups\(\)/);
  assert.match(attachments, /versionGroupId/);
  assert.match(attachments, /versionNumber/);
  assert.match(attachments, /existing\.concat\(uploaded\)/);
  assert.match(attachments, /versions:versions\.sort/);
  assert.match(attachments, /data-version-history/);
});

await check("Users can upload a new version without overwriting the previous object", () => {
  assert.match(html, /id="attachmentVersionPicker"/);
  assert.match(attachments, /data-new-version/);
  assert.match(attachments, /nextVersion:Math\.max/);
  assert.match(attachments, /crypto\.randomUUID\(\)\+"-"\+safeName\(file\.name\)/);
  assert.match(attachments, /إصدار جديد رقم/);
  assert.match(attachments, /versionGroupId:job\.versionGroupId/);
});

await check("Previous attachment versions can be selected as current and removed as a group", () => {
  assert.match(attachments, /data-activate-version/);
  assert.match(attachments, /activeVersion:selected\.versionNumber/);
  assert.match(attachments, /data-remove-existing/);
  assert.match(attachments, /removed\.push\(\.\.\.group\)/);
});

await check("Attachment version history respects logical file and account storage limits", () => {
  assert.match(attachments, /versionGroups\(\)\.length\+pending\.filter\(job=>!job\.versionGroupId\)\.length>=10/);
  assert.match(attachments, /storageUsage\(\)\+trashBytes\+pending\.reduce/);
  assert.match(html, /الإصدارات السابقة تبقى محفوظة/);
});

await check("Project Realtime diagnostics and network recovery are wired", () => {
  assert.match(app, /let projectRealtimeStatus = "idle"/);
  assert.match(app, /function renderProjectRealtimeStatus\(\)/);
  assert.match(app, /setProjectRealtimeStatus\("connected"\)/);
  assert.match(app, /window\.addEventListener\("offline",\(\)=>\{\s*setProjectRealtimeStatus\("offline"\)/);
  assert.match(app, /window\.addEventListener\("online",\(\)=>\{[\s\S]*?scheduleRealtimeRecoveryAfterNetworkOnline\(\)/);
  const recoveryStart=app.indexOf("function scheduleRealtimeRecoveryAfterNetworkOnline()");
  const recoveryEnd=app.indexOf("function startProjectRealtime()",recoveryStart);
  assert.ok(app.slice(recoveryStart,recoveryEnd).includes("startProjectRealtime()"), "Network recovery must restart the project channel through the guarded recovery routine");
  assert.match(app, /if\(!navigator\.onLine\)\{setProjectRealtimeStatus\("offline"\);return;\}/);
  assert.match(html, /id="projectRealtimeStatus"/);
  assert.match(css, /\.project-realtime-status\[data-state="connected"\]/);
  assert.match(app, /let syncLastFailureAt = null/);
  assert.match(app, /storageKey\+":last-sync-failure"/);
  assert.match(app, /syncLastFailureMessage=conflict\?/);
  assert.match(app, /renderSyncHealth\(\);\s*appendSyncMonitorEvent\(conflict\?/);
  assert.match(html, /id="syncLastFailure"/);
  assert.match(css, /\.sync-last-failure/);
  const syncStart=app.indexOf("async function syncAllProjects()");
  const syncEnd=app.indexOf("async function loadAccountProjects(",syncStart);
  const syncBody=app.slice(syncStart,syncEnd);
  assert.ok(syncBody.indexOf("for(const project of snapshot)") < syncBody.indexOf("syncLastSuccessAt=new Date().toISOString()"), "Last success must be recorded after every project sync completes");
  assert.ok(!html.includes("\\n        <p id=\"projectRealtimeStatus\""), "HTML must contain real line breaks");
  assert.ok(!css.includes("\\n.project-realtime-status"), "CSS must contain real line breaks");
  assert.match(app, /let projectReconcileTimer = null/);
  assert.match(app, /async function runProjectReconciliation\(ownerId=authUser\?\.id\)/);
  assert.match(app, /projectReconcileInProgress\)return/);
  assert.match(app, /await refreshProjectsFromRealtime\(ownerId\)/);
  assert.match(app, /function startProjectReconciliation\(ownerId=authUser\?\.id,options=\{\}\)/);
  assert.match(app, /setInterval\(\(\)=>\{[\s\S]*?\},60000\)/);
  assert.match(app, /function stopProjectReconciliation\(\)/);
  assert.match(app, /stopProjectReconciliation\(\);\s*if\(projectRealtimeTimer\)/);
  assert.match(app, /startProjectReconciliation\(ownerId\)/);
  assert.match(app, /document\.visibilityState!=="visible"\)return;[\s\S]*?runProjectReconciliation\(authUser\.id\)/);
  assert.match(app, /آخر فحص اتساق/);
  assert.match(app, /let projectReconcileLastAttemptAt = null/);
  assert.match(app, /let projectReconcileFailureCount = 0/);
  assert.match(app, /projectReconcileFailureCount\+\+/);
  assert.match(app, /projectReconcileFailureCount=0/);
  assert.match(app, /projectReconcileLastLoggedState/);
  assert.match(app, /نجح فحص الاتساق السحابي/);
  assert.match(app, /فشل فحص الاتساق السحابي/);
  assert.match(app, /appendSyncMonitorEvent\("sync_succeeded"/);
  assert.match(app, /appendSyncMonitorEvent\("sync_failed"/);
  assert.match(app, /const failures=syncMonitorRows\.filter\(x=>x\.event_type==="sync_failed"\)\.length/);
  assert.match(app, /const conflicts=syncMonitorRows\.filter\(x=>x\.event_type==="conflict_detected"\)\.length/);
  assert.match(app, /const networkEvents=syncMonitorRows\.filter/);
  assert.match(app, /أحدث حدث: \"\+latestLabel/);
  assert.match(app, /فحص الاتساق متأخر عن موعده/);
  assert.match(app, /آخر فحص اتساق ناجح/);
  const realtimeStart=app.indexOf("function startProjectRealtime()");
  const realtimeBody=app.slice(realtimeStart,app.indexOf("function renderAdminNotificationTargets()",realtimeStart));
  assert.ok(realtimeBody.indexOf("startProjectReconciliation(ownerId)") < realtimeBody.indexOf("supabaseClient.channel("), "Reconciliation must start even if Realtime subscription fails");
});

await check("Local conflict archive centre is account-scoped, read-only, comparable, and exportable", () => {
  assert.match(app, /function syncConflictArchiveKey\(\)\{return storageKey\+":sync-conflict-archives";\}/);
  assert.match(app, /function readSyncConflictArchives\(\)/);
  assert.match(app, /function renderSyncConflictArchives\(\)/);
  assert.match(app, /panel\.innerHTML=conflictsHtml\+renderSyncConflictArchives\(\)/);
  assert.match(app, /data-export-conflict-archives/);
  assert.match(app, /data-export-conflict-archive=/);
  assert.match(app, /function exportSyncConflictArchives\(index=null\)/);
  assert.match(app, /URL\.createObjectURL\(blob\)/);
  assert.match(app, /sanitizeConflictData\(local\)/);
  assert.match(app, /sanitizeConflictData\(cloud\)/);
  assert.match(app, /conflict-archive-diff/);
  assert.match(app, /لا تُحذف النسخ تلقائياً/);
  assert.match(app, /الاستعادة تتطلب اتصالاً سحابياً/);
  assert.match(app, /localStorage\.getItem\(syncConflictArchiveKey\(\)\)/);
  assert.doesNotMatch(app.slice(app.indexOf("function exportSyncConflictArchives"),app.indexOf("function renderSyncConflictArchives")), /localStorage\.removeItem|localStorage\.setItem/);
  assert.match(html, /id="syncConflictPanel"/);
  assert.match(css, /\.sync-conflict-archives/);
  assert.match(css, /\.conflict-archive-diff/);
});

await check("Archived conflict restore requires preview, fresh cloud version, local fingerprint, and pre-restore backups", () => {
  assert.match(app, /const syncArchiveRestorePreviews = new Map\(\)/);
  assert.match(app, /async function prepareSyncArchiveRestore\(index,source,button\)/);
  assert.match(app, /async function confirmSyncArchiveRestore\(index,source,button\)/);
  assert.match(app, /data-prepare-archive-restore=/);
  assert.match(app, /data-confirm-archive-restore=/);
  assert.match(app, /Number\(row\.version\)!==preview\.cloudVersion/);
  assert.match(app, /backupProjectFingerprint\(currentLocal\|\|\{\}\)!==preview\.localFingerprint/);
  assert.match(app, /archiveSyncConflict\(\{id:preview\.projectId,reason:/);
  assert.match(app, /from\("project_backups"\)/);
  assert.match(app, /\.eq\("version",Number\(row\.version\)\)/);
  assert.match(app, /\.is\("deleted_at",null\)\.select\("version"\)/);
  assert.match(app, /if\(!updated\|\|updated\.length!==1\)/);
  assert.match(app, /localStorage\.setItem\(ownerStorageKey,JSON\.stringify\(nextProjects\)\)/);
  assert.match(app, /localStorage\.setItem\(ownerStorageKey,previousLocalRaw\)/);
  assert.match(app, /syncArchiveRestorePreviews\.clear\(\)/);
  assert.match(app, /if\(syncArchiveRestoreInProgress\|\|!ownerId\|\|!authUser/);
  assert.match(app, /if\(syncArchiveRestoreInProgress\|\|!authUser\|\|authUser\.id!==ownerId/);
  assert.match(app, /cloudUpdated=false/);
  assert.match(app, /value\.every\(item=>item&&typeof item==="object"&&!Array\.isArray\(item\)\)/);
  assert.match(css, /\.conflict-archive-restore-preview/);
});
await check("Sync monitor event details are safely rendered and provide event-specific guidance", () => {
  assert.match(app, /data-open-sync-event=/);
  assert.match(app, /syncMonitorRows\.find\(item=>String\(item\.id\)===button\.dataset\.openSyncEvent\)/);
  assert.match(app, /syncEventDetailMessage"\)\.textContent=row\.message/);
  assert.match(app, /syncEventDetailGuidance"\)\.textContent=guidance\[row\.event_type\]/);
  assert.match(app, /syncEventDetailDialog"\)\.showModal\(\)/);
  assert.match(html, /id="syncEventDetailDialog"/);
  assert.match(html, /id="syncEventDetailMessage"/);
  assert.match(html, /لا تعرض محتوى المشاريع أو مفاتيح الحساب/);
  assert.match(css, /\.sync-event-detail-list/);
});

await check("Sync monitor event filters update the visible timeline and retain accessible selection state", () => {
  assert.match(app, /let syncMonitorFilter="all"/);
  assert.match(app, /const syncMonitorFilterTypes=/);
  assert.match(app, /const visibleRows=allowed\?syncMonitorRows\.filter/);
  assert.ok(app.includes("button.dataset.syncMonitorFilter===syncMonitorFilter"), "Filter buttons must expose the active selection state");
  assert.match(app, /syncMonitorFilters/);
  assert.match(app, /event\.target\.closest\("\[data-sync-monitor-filter\]"\)/);
  assert.match(app, /syncMonitorFilter=button\.dataset\.syncMonitorFilter/);
  assert.match(html, /data-sync-monitor-filter="failures"/);
  assert.match(html, /data-sync-monitor-filter="conflicts"/);
  assert.match(html, /data-sync-monitor-filter="network"/);
  assert.match(html, /data-sync-monitor-filter="success"/);
  assert.match(html, /aria-pressed="true"/);
  assert.match(css, /\.sync-monitor-filter:focus-visible/);
  assert.match(app, /لا توجد أحداث تطابق عامل التصفية المحدد/);
});

await check("Smart sync alerts classify conflicts and repeated failures, summarize network recovery, and link to filters", () => {
  assert.match(app, /function renderSyncSmartAlerts\(\)/);
  assert.match(app, /تعارضات تحتاج مراجعتك/);
  assert.match(app, /failures\.length>=2/);
  assert.match(app, /المزامنة تنتظر الاتصال/);
  assert.match(app, /لا توجد تنبيهات تتطلب الانتباه حالياً/);
  assert.match(app, /data-smart-alert-filter=/);
  assert.match(app, /renderSyncSmartAlerts\(\)/);
  assert.match(html, /id="syncSmartAlerts"/);
  assert.match(html, /التنبيهات الذكية/);
  assert.match(css, /\.sync-smart-alert\.is-critical/);
  assert.match(css, /\.sync-smart-alert-action:focus-visible/);
});

await check("Smart sync alert review state is persisted per account and resets for a new latest event", () => {
  assert.match(app, /function syncSmartAlertStorageKey\(ownerId=authUser\?\.id\)/);
  assert.match(app, /function readSyncSmartAlertStates\(\)/);
  assert.match(app, /function setSyncSmartAlertReviewed\(key,latestId,reviewed\)/);
  assert.match(app, /state\.latestId===latestId&&state\.reviewed/);
  assert.match(app, /data-smart-alert-review=/);
  assert.match(app, /إعادة فتح التنبيه/);
  assert.match(app, /تمت المراجعة/);
  assert.match(css, /\.sync-smart-alert\.is-reviewed/);
  assert.match(html, /حالة المراجعة تحفظ على هذا الجهاز/);
});

await check("Notification center filters read state and synchronizes read/unread changes", () => {
  assert.match(app, /let notificationFilter = "all"/);
  assert.match(app, /notificationFilter==="unread"/);
  assert.match(app, /notificationFilter==="read"/);
  assert.match(app, /function setNotificationReadState\(id,read\)/);
  assert.match(app, /data-notification-toggle=/);
  assert.ok(app.includes('event:"*",schema:"public",table:"user_notifications"'), "Notification Realtime must subscribe to row changes");
  assert.match(html, /id="notificationFilters"/);
  assert.match(html, /data-notification-filter="unread"/);
  assert.match(html, /حالات القراءة محفوظة في حسابك/);
  assert.match(css, /\.notification-filters button\[aria-pressed="true"\]/);
});



await check("New sync failures and conflicts create account-scoped notifications exactly once", () => {
  assert.match(app, /async function notifyNewSyncMonitorEvents\(rows,ownerId,previousIds\)/);
  assert.match(app, /\["conflict_detected","sync_failed"\]\.includes\(item\.event_type\)/);
  assert.match(app, /dedupe_key:"sync-monitor:"\+String\(item\.id\)/);
  assert.match(app, /metadata:\{dedupe_key:/);
  assert.match(app, /error\.code!=="23505"/);
  assert.match(app, /syncMonitorKnownEventIds=new Set\(rows\.map/);
  assert.match(app, /if\(!firstLoad&&isCurrentSyncOwner\(owner,ownerEpoch\)\)await notifyNewSyncMonitorEvents/);
  assert.match(app, /await loadSyncMonitorEvents\(\)/);
  assert.match(app, /syncMonitorKnownOwnerId=null/);
});



await check("New device sessions and explicit session termination create deduplicated account notifications", () => {
  assert.match(app, /async function createDeviceSessionNotification\(ownerId,sessionId,eventType,deviceLabel\)/);
  assert.match(app, /device-session:\"?\+eventType\+\":\"?\+String\(sessionId\)/);
  assert.match(app, /event_type:eventType,session_id:String\(sessionId\)/);
  assert.match(app, /await createDeviceSessionNotification\(ownerId,sessionId,\"session_started\",getSyncDeviceLabel\(\)\)/);
  assert.match(app, /await createDeviceSessionNotification\(ownerId,targetSessionId,\"session_ended\",target\.device_label\)/);
  assert.match(app, /if\(error&&error\.code!==\"23505\"\)/);
  assert.match(app, /if\(existingSession\)\{/);
});




await check("Personal security timeline combines account-scoped session notifications with safe event labels and filters", () => {
  assert.match(app, /function renderMySecurityTimeline\(\)/);
  assert.match(app, /item\.metadata\?\.event_type/);
  assert.match(app, /\["session_started","session_ended"\]/);
  assert.match(app, /select\("id,title,body,category,metadata,created_at,read_at"\)/);
  assert.match(app, /data-security-timeline-filter/);
  assert.match(html, /id="mySecurityTimeline"/);
  assert.match(html, /id="mySecurityTimelineFilters"/);
  assert.match(css, /\.security-timeline-list/);
  assert.match(app, /escapeHTML\(item\.body\|\|item\.title/);
});


await check("Per-user Auth audit feed calls a no-argument RPC and presents events without guessing login outcomes", () => {
  assert.match(app, /async function loadMyAuthAuditEvents\(\)/);
  assert.match(app, /if\(storageKey!==nextStorageKey\)\{\s*syncOwnerEpoch\+\+;[\s\S]*?myAuthAuditRows=\[\];mySecuritySessionRows=\[\];notificationRows=\[\]/, "Sync generation and security data must reset when account scope changes");
  assert.match(app, /rpc\("list_my_auth_audit_events"\)/);
  assert.match(app, /event_action/);
  assert.match(app, /event_user_agent/);
  assert.match(app, /recentLoginEvents/);
  assert.match(app, /أحداث login لا تثبت فشل كلمة المرور/);
  assert.match(app, /Password Verification Hook غير متاحة في باقة Supabase Free/);
  assert.match(app, /لا يحدد السجل نجاح المحاولة أو فشلها/);
  assert.match(html, /id="myAuthAuditEvents"/);
  assert.match(html, /في باقة Free لا تتوفر Password Verification Hook/);
  assert.match(html, /id="refreshMyAuthAuditBtn"/);
  assert.match(css, /\.security-auth-audit-list/);
});

await check("Admin sync device freshness metrics are aggregate-only and role-gated", () => {
  const migration=deviceFreshnessMigration.toLowerCase();
  for (const key of ["device_sessions_live_90s","device_sessions_stale_90s_15m","device_sessions_dormant_15m","accounts_with_stale_device_sessions","device_sessions_ended_24h","device_sessions_total"]) assert.ok(migration.includes("'" + key + "'"), "Missing aggregate field: " + key);
  for (const clause of ["security definer","set search_path = ''","auth.uid()","p.role = 'admin'","p.account_status = 'active'"]) assert.ok(migration.includes(clause.toLowerCase()), "Missing admin RPC guard: " + clause);
  assert.match(migration,/from public\.sync_device_sessions s[\s\S]*?last_seen_at >= now\(\) - interval '90 seconds'/);
  assert.match(migration,/last_seen_at < now\(\) - interval '90 seconds'[\s\S]*?last_seen_at >= now\(\) - interval '15 minutes'/);
  assert.match(migration,/last_seen_at < now\(\) - interval '15 minutes'/);
  assert.doesNotMatch(migration,/jsonb_build_object\([^)]*'user_id'|'session_id'|'device_label'/i,"Admin device summary must not expose device/account identifiers");
  for (const id of ["adminSyncDeviceSessionsLive90s","adminSyncDeviceSessionsStale90s15m","adminSyncDeviceSessionsDormant15m","adminSyncAccountsWithStaleDevices","adminSyncDeviceSessionsEnded24h","adminSyncDeviceSessionsTotal"]) assert.ok(html.includes('id="' + id + '"'), "Missing admin device freshness metric UI: " + id);
  assert.match(app,/adminSyncDeviceSessionsLive90s:summary\.device_sessions_live_90s/);
  assert.match(app,/adminSyncDeviceSessionsStale90s15m:summary\.device_sessions_stale_90s_15m/);
  assert.match(app,/adminSyncDeviceSessionsDormant15m:summary\.device_sessions_dormant_15m/);
});

await check("Admin sync operation audit summary is role-gated and aggregate-only", () => {
  assert.match(app,/async function loadAdminSyncOperationAuditSummary\(\)/);
  assert.match(app,/rpc\("admin_sync_operation_audit_overview"\)/);
  assert.match(app,/renderAdminSyncOperationAuditSummary\(\)/);
  assert.match(app,/loadAdminSyncOperationAuditSummary\(\)/);
  for(const id of ["adminSyncAuditOperations24h","adminSyncAuditAccounts24h","adminSyncAuditOperations7d","adminSyncAuditTotalOperations","adminSyncAuditCloud24h","adminSyncAuditLocal24h","adminSyncAuditMerges24h","adminSyncAuditRestores24h","adminSyncAuditTrend","adminSyncAuditFeedback"]) assert.ok(html.includes('id="'+id+'"'),"Missing audit metric UI: "+id);
  const migration=adminOperationAuditMigration.toLowerCase();
  for(const clause of ["security definer","set search_path = ''","auth.uid()","p.role = 'admin'","p.account_status = 'active'","revoke all on function private.admin_sync_operation_audit_overview_impl() from public, anon, authenticated","grant execute on function private.admin_sync_operation_audit_overview_impl() to authenticated","security invoker","revoke all on function public.admin_sync_operation_audit_overview() from public, anon"]) assert.ok(migration.includes(clause.toLowerCase()),"Missing admin audit RPC protection: "+clause);
  assert.doesNotMatch(migration,/jsonb_build_object\([^)]*'user_id'|'project_key'|'event_key'/i,"Admin RPC must not expose account or project identifiers");
  assert.match(migration,/'daily_trend'/);
});

await check("Sync operation audit history is owner-scoped, filtered, read-only and excludes project payloads", () => {
  assert.match(app,/function renderSyncOperationAudit\(\)/);
  assert.match(app,/async function loadSyncOperationAudit\(\)/);
  assert.match(app,/\.eq\("user_id",owner\.id\)\.order\("created_at",\{ascending:false\}\)\.limit\(50\)/);
  assert.match(app,/select\("id,event_type,source,previous_version,new_version,result,reason_code,created_at"\)/);
  assert.match(app,/syncOperationAuditFilter/);
  assert.match(app,/syncOperationAuditRows\.filter\(row=>row\.event_type===selected\)/);
  assert.match(app,/isCurrentSyncOwner\(owner,ownerEpoch\)/);
  assert.match(app,/syncOperationAuditLabels/);
  assert.match(app,/السجل للقراءة فقط ولا يتضمن محتوى المشاريع/);
  assert.doesNotMatch(app,/syncOperationAuditList[\\s\\S]{0,1200}\.textContent\s*=\s*JSON\.stringify\(projects/i);
});

await check("Sync recovery operations write payload-free, owner-scoped, idempotent audit events", () => {
  assert.match(app,/async function appendSyncOperationAudit\(\{owner,ownerEpoch=syncOwnerEpoch,projectId,eventType,source,previousVersion,newVersion,reasonCode\}\)/);
  assert.match(app,/from\("sync_operation_audit"\)\.upsert/);
  assert.match(app,/onConflict:"user_id,event_key",ignoreDuplicates:true/);
  assert.match(app,/event_key:eventKey,project_key:projectKey,event_type:eventType,source/);
  assert.match(app,/result:"success",reason_code:reasonCode/);
  assert.match(app,/eventType:"conflict_cloud"/);
  assert.match(app,/eventType:choice==="merge"\?"conflict_merge":"conflict_local"/);
  assert.match(app,/eventType:"archive_restore"/);
  assert.match(app,/previousVersion:row\.version,newVersion:updated\[0\]\.version/);
  const migration=repairOperationAuditMigration.toLowerCase();
  for(const clause of ["create table public.sync_operation_audit","unique (user_id,event_key)","enable row level security","user_id = (select auth.uid())","before update or delete","raise exception 'sync_operation_audit is append-only'","revoke all on table public.sync_operation_audit from public, anon, authenticated"]) {
    assert.ok(migration.includes(clause.toLowerCase()),"Missing sync operation audit protection: "+clause);
  }
  assert.doesNotMatch(migration,/project_data|description|payload jsonb/i,"Audit records must not store project content or payloads");
});

await check("Conflict archive records carry stable identifiers and verified source fingerprints while preserving legacy entries", () => {
  assert.match(app, /archiveSchemaVersion:2,archiveId/);
  assert.match(app, /localFingerprint:backupProjectFingerprint\(local\),cloudFingerprint:backupProjectFingerprint\(cloud\)/);
  const start=app.indexOf("function readSyncConflictArchives()");
  const end=app.indexOf("function downloadSyncConflictArchive()",start);
  const reader=app.slice(start,end);
  assert.match(reader, /item\.archiveSchemaVersion===2/);
  assert.match(reader, /item\.integrity\.localFingerprint!==backupProjectFingerprint/);
  assert.match(reader, /item\.integrity\.cloudFingerprint!==backupProjectFingerprint/);
  assert.match(reader, /return value;/);
  assert.doesNotMatch(reader, /archiveSchemaVersion!==2/, "Legacy archives without schema metadata must remain readable");
});

await check("Conflict resolution aborts stale async work after account scope changes", () => {
  const start=app.indexOf("async function resolveSyncConflict(");
  const end=app.indexOf("function renderTrash()",start);
  const fn=app.slice(start,end);
  assert.ok(fn.includes("const owner=authUser,ownerId=owner.id,ownerEpoch=syncOwnerEpoch"));
  assert.match(fn,/await supabaseClient\.from\("projects"\)\.select[\s\S]*?if\(!isCurrentSyncOwner\(owner,ownerEpoch\)\)return;\s*if\(error\)throw error;/);
  assert.match(fn,/if\(!isCurrentSyncOwner\(owner,ownerEpoch\)\)return;\s*if\(backupCountError\)throw backupCountError;/);
  assert.match(fn,/if\(!isCurrentSyncOwner\(owner,ownerEpoch\)\)return;\s*try\{archiveSyncConflict/);
  assert.match(fn,/if\(!isCurrentSyncOwner\(owner,ownerEpoch\)\)return;\s*if\(updateError\)throw updateError;/);
  assert.match(fn,/if\(!isCurrentSyncOwner\(owner,ownerEpoch\)\)return;\s*if\(latest&&!latest\.deleted_at\)/);
});

await check("Archived restore failure paths and concurrency guards are covered by static regression checks", () => {
  const prepareStart=app.indexOf("async function prepareSyncArchiveRestore");
  const confirmStart=app.indexOf("async function confirmSyncArchiveRestore");
  const mergeStart=app.indexOf("function collectConflictMergeChoices",confirmStart);
  assert.ok(prepareStart>=0&&confirmStart>prepareStart&&mergeStart>confirmStart,"Restore functions must remain independently identifiable");
  const prepare=app.slice(prepareStart,confirmStart);
  const restore=app.slice(confirmStart,mergeStart);
  assert.match(prepare,/!navigator\.onLine\|\|!cloudReady/,"Preview must refuse offline or unavailable cloud state");
  assert.match(prepare,/if\(!authUser\|\|authUser\.id!==ownerId\|\|storageKey!==ownerStorageKey\)return/,"Preview must discard results after account scope changes");
  assert.match(prepare,/if\(!row\|\|row\.deleted_at\)/,"Preview must reject missing or deleted cloud projects");
  assert.match(restore,/if\(authUser\.id!==preview\.ownerId\|\|storageKey!==preview\.ownerStorageKey\)/,"Confirmation must reject account switches");
  assert.match(restore,/if\(!row\|\|row\.deleted_at\)/,"Confirmation must recheck missing or deleted cloud projects");
  assert.match(restore,/if\(Number\(row\.version\)!==preview\.cloudVersion\)/,"Confirmation must reject cloud version drift");
  assert.match(restore,/backupProjectFingerprint\(currentLocal\|\|\{\}\)!==preview\.localFingerprint/,"Confirmation must reject local edits made after preview");
  assert.match(restore,/if\(backupCountError\)throw backupCountError/,"Backup count query failures must stop before writes");
  assert.match(restore,/if\(Number\(count\|\|0\)>=20\)/,"Restore must enforce the cloud backup cap");
  assert.ok(restore.indexOf("archiveSyncConflict(")<restore.indexOf("localStorage.setItem(ownerStorageKey,JSON.stringify(nextProjects))"),"Current state must be archived before local prewrite");
  assert.ok(restore.indexOf("localStorage.setItem(ownerStorageKey,JSON.stringify(nextProjects))")<restore.indexOf(".eq(\"version\",Number(row.version))"),"Local prewrite must precede the conditional cloud update so rollback can restore it");
  assert.match(restore,/\.eq\("version",Number\(row\.version\)\)\.is\("deleted_at",null\)\.select\("version"\)/,"Cloud write must use compare-and-swap and reject deleted rows");
  assert.match(restore,/if\(!updated\|\|updated\.length!==1\)/,"Zero-row CAS updates must fail safely");
  assert.match(restore,/if\(localPrewritten\)\{\s*try\{if\(previousLocalRaw===null\)localStorage\.removeItem\(ownerStorageKey\);else localStorage\.setItem\(ownerStorageKey,previousLocalRaw\)/,"A failed cloud update must roll back the local prewrite");
  assert.match(restore,/if\(cloudUpdated\)\{/,"A post-cloud local-storage failure must be reported as cloud success requiring local reload");
  assert.match(restore,/finally\{syncArchiveRestoreInProgress=false;button\.disabled=false;\}/,"Restore lock and button state must always be released");
  const syncStart=app.indexOf("async function syncAllProjects()");
  const realtimeStart=app.indexOf("async function refreshProjectsFromRealtime(ownerId)");
  const reconcileStart=app.indexOf("async function runProjectReconciliation(ownerId=authUser\?\.id)");
  assert.match(app.slice(syncStart,syncStart+220),/if\(syncArchiveRestoreInProgress\)return/,"Background sync must pause during restore");
  assert.match(app.slice(realtimeStart,realtimeStart+240),/if\(syncArchiveRestoreInProgress/,"Realtime refresh must pause during restore");
  assert.match(app.slice(reconcileStart,reconcileStart+260),/if\(syncArchiveRestoreInProgress/,"Scheduled reconciliation must pause during restore");
});

await check("Realtime diagnostics expose local reconnect, outage and reconciliation timing without remote telemetry", () => {
  assert.match(app, /let projectRealtimeReconnectCount=0/);
  assert.match(app, /let projectRealtimeLastDisconnectAt=null/);
  assert.match(app, /let projectReconcileLastDurationMs=null/);
  assert.match(app, /projectRealtimeReconnectCount\+\+/);
  assert.match(app, /performance\.now\(\)-reconcileStartedAt/);
  assert.match(app, /function setProjectRealtimeStatus\(state\)[\s\S]*?projectRealtimeLastOutageDurationMs=Math\.max/);
  assert.match(app, /setMetric\("projectRealtimeReconnectCount"/);
  assert.match(html, /id="projectRealtimeReconnectCount"/);
  assert.match(html, /id="projectRealtimeOutageDuration"/);
  assert.match(html, /id="projectReconcileDuration"/);
  assert.match(html, /id="projectRealtimeStateAge"/);
  assert.match(css, /\.project-realtime-diagnostics/);
});

await check("Aggregate sync trend history stores only bounded numeric snapshots and is included in diagnostics export", () => {
  for (const expected of [
    'const ADMIN_SYNC_TREND_HISTORY_KEY="aiProjectsHub.adminSyncTrendHistory.v1"',
    "function readAdminSyncTrendHistory()",
    "function recordAdminSyncTrendSnapshot(summary)",
    "recordAdminSyncTrendSnapshot(summary)",
    "function buildAdminSyncTrendSummary()",
    "trend:buildAdminSyncTrendSummary()"
  ]) assert.ok(app.includes(expected), "Missing trend implementation: " + expected);
  assert.ok(app.includes("slice(-30)"), "Trend history must be bounded to 30 samples");
  assert.ok(html.includes('id="adminSyncTrendSummary"'));
  assert.ok(html.includes('id="adminSyncTrendList"'));
  assert.ok(css.includes(".admin-sync-trend-grid"));
  assert.ok(readme.includes("الاتجاه الزمني لأعطال المزامنة"));
});

await check("Sustained sync degradation detector requires repeated samples, records local transitions and is included in diagnostics", () => {
  for (const expected of [
    'const ADMIN_SYNC_DEGRADATION_HISTORY_KEY="aiProjectsHub.adminSyncDegradationAlertHistory.v1"',
    "function getAdminSyncDegradationAlert(rows=readAdminSyncTrendHistory(),now=Date.now())",
    "samples.length<5",
    "const baselineRows=samples.slice(0,2),recentRows=samples.slice(2)",
    "spanMs<base.quality.minSpanMs",
    "latestAgeMs>base.quality.maxAgeMs",
    "row.at<=samples[index-1].at",
    "تحتاج المقارنة إلى خمس عينات على الأقل",
    "العينات متقاربة زمنياً",
    "أحدث عينة قديمة",
    'state:"insufficient"',
    'state:reasons.length?"degrading":"normal"',
    "function recordAdminSyncDegradationTransition(alert)",
    "ADMIN_SYNC_DEGRADATION_STATE_KEY",
    "degradation:getAdminSyncDegradationAlert()",
    "degradationAlertHistory:readAdminSyncDegradationAlertHistory()"
  ]) assert.ok(app.includes(expected), "Missing degradation detector behavior: " + expected);
  assert.ok(app.includes("recentRows.every(row=>row[key]>=baseline[key]+minimumIncrease)"), "Alert must require sustained elevated values across all recent samples");
  assert.ok(app.includes("minSpanMs:600000")&&app.includes("maxAgeMs:86400000"), "Alert must require a 10-minute observation span and data no older than 24 hours");
  assert.ok(app.includes("لا يُفسر نقص جودة العينة على أنه سلامة أو عطل"), "Insufficient data must not be presented as a healthy or failed state");
  assert.ok(app.includes("history.slice(-30)"), "Degradation transition history must be bounded");
  assert.ok(html.includes('id="adminSyncDegradationAlert"'));
  assert.ok(css.includes(".admin-sync-degradation-alert"));
  assert.ok(readme.includes("كشف التدهور التدريجي للمزامنة"));
  assert.ok(readme.includes("لا تُرسل"));
});

await check("Sync root-cause assessment uses local evidence, gives safe guidance and is included in diagnostics export", () => {
  for (const expected of [
    "function buildAdminSyncRootCauseAssessment()",
    'if(!navigator.onLine)',
    'projectRealtimeStatus==="offline"||projectRealtimeStatus==="reconnecting"',
    "projectReconcileFailureCount>=3",
    "projectReconcileLastError",
    "getAdminSyncLatencyAlert(readAdminSyncLatencyHistory())",
    "getAdminSyncDegradationAlert()",
    "buildAdminSyncRootCauseAssessment().forEach",
    "rootCauseAssessment:buildAdminSyncRootCauseAssessment()"
  ]) assert.ok(app.includes(expected), "Missing root-cause assessment behavior: " + expected);
  assert.ok(app.includes("لا تمسح التخزين المحلي"), "Recommendations must protect local user data");
  assert.ok(app.includes("لا تعتبر البطء وحده دليلاً على خلل قاعدة البيانات"), "Latency must not be misrepresented as database root cause");
  assert.ok(app.includes("priorityScore:metadata.priorityScore")&&app.includes("confidence:metadata.confidence"), "Root cause findings must expose evidence strength and ranking metadata");
  assert.ok(app.includes("findings.sort((a,b)=>rank[a.level]-rank[b.level]||b.priorityScore-a.priorityScore)"), "Root cause findings must be ordered by severity then inspection priority");
  assert.ok(app.includes("أولوية الفحص الأولى")&&app.includes("قوة الرصد:"), "Diagnostics UI must identify the first inspection priority and confidence");
  assert.ok(app.includes("مرتفعة لرصد انقطاع هذا الجهاز فقط"), "Offline diagnosis must not imply server outage");
  assert.ok(readme.includes("تقييم السبب المحتمل وإجراءات المعالجة الآمنة"));
  assert.ok(readme.includes("لا ينفذ إصلاحاً تلقائياً"));
});
await check("Unified sync diagnostics export is admin-only, local and excludes project payloads", () => {
  const reportStart = app.indexOf("function buildAdminSyncDiagnosticsReport()");
  const reportEnd = app.indexOf("function exportAdminSyncDiagnosticsReport()", reportStart);
  assert.ok(reportStart >= 0 && reportEnd > reportStart);
  const reportBuilder = app.slice(reportStart, reportEnd);
  assert.match(reportBuilder, /if\(!authUser\|\|\$\("accountRole"\)\.textContent!=="مدير"\)return null/);
  for (const source of ["navigator.onLine", "projectRealtimeStatus", "projectRealtimeReconnectCount", "projectReconcileFailureCount", "syncConflicts.length", "readAdminSyncLatencyHistory()", "readAdminSyncLatencyAlertHistory()"]) {
    assert.ok(reportBuilder.includes(source), "Missing diagnostics source: " + source);
  }
  assert.doesNotMatch(reportBuilder, /JSON\.stringify\(projects|JSON\.stringify\(syncConflicts|\.map\(.*\.local|\.map\(.*\.cloud/);
  assert.match(reportBuilder, /detailsIncluded:false/);
  assert.match(app, /ai-projects-hub-sync-diagnostics\.json/);
  assert.match(app, /exportAdminSyncDiagnosticsReportBtn.*exportAdminSyncDiagnosticsReport/);
  assert.match(html, /id="exportAdminSyncDiagnosticsReportBtn"/);
  assert.match(html, /id="adminSyncDiagnosticsReportSummary"/);
  assert.match(css, /\.admin-sync-diagnostics-report/);
  assert.match(readme, /تقرير تشخيص المزامنة الموحد/);
});

await check("Admin sync timeline is admin-only, timestamp-grounded, chronological, read-only and aggregate-only", () => {
  const start=app.indexOf("function buildAdminSyncTimelineReport()");
  const end=app.indexOf("function renderAdminSyncTimelineReport()",start);
  assert.ok(start>=0&&end>start,"Timeline report builder must exist");
  const builder=app.slice(start,end);
  assert.match(builder,/if\(!authUser\|\|\$\("accountRole"\)\.textContent!=="مدير"\)return null/);
  for(const source of ["readAdminSyncLatencyHistory()","readAdminSyncLatencyAlertHistory()","readAdminSyncTrendHistory()","readAdminSyncDegradationAlertHistory()","projectReconcileLastAttemptAt","projectReconcileLastAt","buildAdminSyncRootCauseAssessment()"]) assert.ok(builder.includes(source),"Missing timeline source: "+source);
  assert.match(builder,/const toIso=value=>/);
  assert.match(builder,/events\.sort\(\(a,b\)=>a\.at&&b\.at\?/);
  assert.match(builder,/timestampAvailable:false/);
  assert.match(builder,/readOnly:true/);
  assert.match(builder,/containsUserIds:false/);
  assert.match(builder,/containsEmails:false/);
  assert.match(builder,/containsProjectIds:false/);
  assert.match(builder,/containsProjectPayloads:false/);
  assert.match(builder,/if\(!at\|\|!Number\.isFinite\(row\?\.ms\)/);
  assert.match(builder,/تم استبعاد لقطة اتجاه مجمّع غير صالحة/);
  assert.doesNotMatch(builder,/\.id\b|\.email\b|\.user_id\b|projects\b|syncConflicts\b/,"Timeline must not serialize identities or project/conflict records");
  assert.match(app,/function exportAdminSyncTimelineReport\(\)/);
  assert.match(app,/ai-projects-hub-sync-timeline\.json/);
  assert.match(app,/exportAdminSyncTimelineReportBtn.*exportAdminSyncTimelineReport/);
  assert.match(app,/renderAdminSyncTimelineReport\(\)/);
  assert.match(html,/id="exportAdminSyncTimelineReportBtn"/);
  assert.match(html,/id="adminSyncTimelineList"/);
  assert.match(html,/id="adminSyncTimelineSummary"/);
  assert.match(css,/\.admin-sync-timeline-item/);
  assert.ok(readme.includes("التسلسل الزمني لتشخيص المزامنة"));
  assert.ok(readme.includes("لا يُنشئ النظام أوقاتاً اصطناعية"));
});
await check("Admin sync risk forecast is sample-gated, timestamp-validated, explainable and read-only", () => {
  const start=app.indexOf("function buildAdminSyncRiskForecast(");
  const end=app.indexOf("function renderAdminSyncRiskForecast()",start);
  assert.ok(start>=0&&end>start,"Risk forecast builder must exist");
  const builder=app.slice(start,end);
  assert.match(builder,/rows=readAdminSyncTrendHistory\(\),now=Date\.now\(\)/);
  assert.match(builder,/samples\.length<5/);
  assert.match(builder,/samples\.some\(\(row,index\)=>index>0&&row\.at<=samples\[index-1\]\.at\)/);
  assert.match(builder,/spanMs<600000/);
  assert.match(builder,/ageMs>86400000/);
  assert.match(builder,/scoreMeaning:"مؤشر إرشادي وليس احتمالاً إحصائياً"/);
  assert.match(builder,/confidence=spanMs>=1800000&&ageMs<=7200000\?"متوسطة":\s*"محدودة"/);
  assert.match(builder,/result\.factors=components\.filter/);
  assert.match(builder,/result\.state=score>=65&&sustained>=2\?"high":score>=30&&sustained>=1\?"elevated":"low"/);
  assert.match(builder,/ليست احتمالاً أو تنبؤاً معايراً إحصائياً/);
  assert.doesNotMatch(builder,/localStorage\.setItem|supabaseClient|\.rpc\(/,"Forecast calculation must not write to storage or call remote actions");
  assert.match(app,/function renderAdminSyncRiskForecast\(\)/);
  assert.match(app,/renderAdminSyncRiskForecast\(\);/);
  assert.match(html,/id="adminSyncRiskForecast"/);
  assert.match(html,/id="adminSyncRiskForecastSummary"/);
  assert.match(css,/\.admin-sync-risk-forecast-result/);
  assert.ok(readme.includes("تقدير مخاطر التدهور القادم"));
  assert.ok(readme.includes("ليست احتمالاً إحصائياً"));
});
await check("Self-healing watchdog restarts missing reconciliation timers and schedules realtime reconnects without resetting user failure history", () => {
  assert.match(app, /function startProjectRecoveryWatchdog\(ownerId=authUser\?\.id\)/);
  assert.match(app, /projectRecoveryWatchdogTimer=setInterval\(\(\)=>\{/);
  assert.match(app, /startProjectReconciliation\(ownerId,\{preserveState:true\}\)/);
  assert.match(app, /if\(projectRealtimeChannel&&projectRealtimeUserId===authUser\.id\)\{startProjectRecoveryWatchdog\(authUser\.id\);return;\}[\s\S]*?if\(projectRealtimeChannel&&projectRealtimeUserId!==authUser\.id\)stopProjectRealtime\(\);\s*const ownerId=authUser\.id,ownerEpoch=syncOwnerEpoch;\s*startProjectRecoveryWatchdog\(ownerId\)/, "Watchdog must start after stale account channels are cleaned up");
  assert.match(app, /!projectRealtimeChannel&&!projectRealtimeReconnectTimer/);
  assert.match(app, /scheduleProjectRealtimeReconnect\(ownerId,ownerEpoch\)/);
  assert.match(app, /function stopProjectRecoveryWatchdog\(\)/);
  assert.match(app, /stopProjectRecoveryWatchdog\(\);\s*stopProjectReconciliation\(\)/);
  assert.match(app, /function startProjectReconciliation\(ownerId=authUser\?\.id,options=\{\}\)/);
  assert.match(app, /if\(!options\.preserveState\)\{\s*projectReconcileFailureCount=0/);
  assert.match(app, /syncArchiveRestoreInProgress\)return/);
});

await check("Safe sync repair plan is dry-run only, admin guarded and non-destructive", () => {
  for (const expected of [
    "function buildAdminSyncRepairPlan(",
    "function renderAdminSyncRepairPlan()",
    "function exportAdminSyncRepairPlan()",
    'mode:"dry-run"',
    "executionEnabled:false",
    "backupVerified:false",
    "automated:false",
    "manualOnly:true",
    "requiresApproval:",
    "aggregate.sync_failures_24h",
    "aggregate.sync_conflicts_24h",
    "syncConflicts.length",
    "repairPlan:buildAdminSyncRepairPlan()",
    "ai-projects-hub-sync-repair-plan.json"
  ]) assert.ok(app.includes(expected), "Missing safe repair-plan behavior: " + expected);
  const start=app.indexOf("function exportAdminSyncRepairPlan()");
  const end=app.indexOf("function renderAdminSyncDiagnostics()",start);
  const exporter=app.slice(start,end);
  assert.ok(exporter.includes('if(!authUser||$("accountRole").textContent!=="مدير")return'));
  assert.ok(!exporter.includes("supabaseClient"));
  assert.ok(!exporter.includes("localStorage.clear"));
  assert.ok(!exporter.includes(".from("));
  assert.ok(html.includes('id="adminSyncRepairPlanSummary"'));
  assert.ok(html.includes('id="adminSyncRepairPlanList"'));
  assert.ok(html.includes('id="exportAdminSyncRepairPlanBtn"'));
  assert.ok(css.includes(".admin-sync-repair-plan"));
  assert.ok(readme.includes("خطة الإصلاح الذكي الآمن"));
  assert.ok(readme.includes("backupVerified:false"));
});

await check("Pending sync queue diagnostics deduplicate safely and never auto-delete suspicious entries", () => {
  for (const expected of [
    "function inspectSyncQueue(ownerId=authUser?.id)",
    "duplicateCount++",
    "invalidCount++",
    "orphanCount=queue.filter",
    "function readSyncQueue(ownerId=authUser?.id){return inspectSyncQueue(ownerId).queue;}",
    "لم تُحذف بياناتها المحفوظة",
    "لم تُحذف تلقائياً",
    "راجعها قبل أي تنظيف"
  ]) assert.ok(app.includes(expected), "Missing queue integrity safeguard: " + expected);
  const inspector=app.slice(app.indexOf("function inspectSyncQueue("),app.indexOf("function renderSyncQueue()",app.indexOf("function inspectSyncQueue(")));
  assert.ok(!inspector.includes("localStorage.removeItem"));
  assert.ok(!inspector.includes("localStorage.setItem"));
  assert.ok(readme.includes("تشخيص سلامة طابور المزامنة"));
});

await check("Network recovery restores active realtime channels with account-generation guards", () => {
  for (const expected of [
    "function scheduleRealtimeRecoveryAfterNetworkOnline()",
    "const owner=authUser,ownerEpoch=syncOwnerEpoch,token=++networkRecoveryToken",
    "token!==networkRecoveryToken||!isCurrentSyncOwner(owner,ownerEpoch)",
    "const restoreActivity=Boolean(accountActivityChannel)",
    "const restoreNotifications=Boolean(notificationChannel)",
    "const restoreMonitor=Boolean(syncMonitorChannel)",
    "stopProjectRealtime();",
    "startProjectRealtime();",
    "startAccountActivityRealtime();",
    "startNotificationRealtime();",
    "startSyncMonitorRealtime();",
    'if(cloudReady)scheduleRealtimeRecoveryAfterNetworkOnline();'
  ]) assert.ok(app.includes(expected), "Missing network recovery behavior: " + expected);
  assert.ok(readme.includes("استعادة قنوات Realtime بعد عودة الاتصال"));
});

await check("Orphaned sync queue review compares owner-scoped cloud rows without mutating data", () => {
  for (const expected of ["async function reviewOrphanedSyncQueue()","from(\"projects\").select(\"data,deleted_at\").eq(\"user_id\",owner.id)","activeCloud","archivedCloud","missingEverywhere","automaticChanges:0","token!==syncQueueReviewToken","isCurrentSyncOwner(owner,ownerEpoch)"]) assert.ok(app.includes(expected), "Missing safe orphan review behavior: "+expected);
  const start=app.indexOf("async function reviewOrphanedSyncQueue()");
  const end=app.indexOf("function enqueueSyncQueue(",start);
  const review=app.slice(start,end);
  assert.ok(!review.includes(".insert(")&&!review.includes(".update(")&&!review.includes(".delete("));
  assert.ok(!review.includes("localStorage.setItem")&&!review.includes("localStorage.removeItem"));
  assert.ok(html.includes('id="reviewSyncQueueBtn"')&&html.includes('id="syncQueueReviewResult"'));
  assert.ok(readme.includes("مراجعة المراجع اليتيمة"));
});

await check("Orphaned sync queue review exports an owner-bound read-only JSON report", () => {
  for (const expected of ["function exportSyncQueueReviewReport()","report.ownerId!==authUser.id","report.readOnly!==true","ai-projects-hub-sync-queue-review.json","target.dataset.report=JSON.stringify(report)"]) assert.ok(app.includes(expected), "Missing safe review export behavior: "+expected);
  assert.ok(html.includes('id="exportSyncQueueReviewBtn"'));
  const start=app.indexOf("function exportSyncQueueReviewReport()");
  const end=app.indexOf("function enqueueSyncQueue(",start);
  const exporter=app.slice(start,end);
  assert.ok(!exporter.includes("supabaseClient")&&!exporter.includes("localStorage.setItem")&&!exporter.includes("localStorage.removeItem"));
  assert.ok(readme.includes("تصدير تقرير مراجعة المراجع اليتيمة"));
});

await check("Orphaned sync review history is owner-scoped, capped, and compares status snapshots", () => {
  for (const expected of [
    'function syncQueueReviewHistoryStorageKey(){return storageKey+":sync-queue-review-history";}',
    "function readSyncQueueReviewHistory(ownerId=authUser?.id)",
    "item.ownerId===ownerId",
    ".slice(0,20)",
    "function saveSyncQueueReviewHistory(report)",
    'target.dataset.reviewed="false";delete target.dataset.report;',
    "changes.statusChanged++",
    "changes.appeared++",
    "changes.disappeared++",
    "localStorage.setItem(syncQueueReviewHistoryStorageKey(),JSON.stringify(history))",
    "saveSyncQueueReviewHistory(report)"
  ]) assert.ok(app.includes(expected), "Missing review history behavior: "+expected);
  const start=app.indexOf("function saveSyncQueueReviewHistory(report)");
  const end=app.indexOf("async function reviewOrphanedSyncQueue()",start);
  const recorder=app.slice(start,end);
  assert.ok(recorder.indexOf("if(!isCurrentSyncOwner(authUser,syncOwnerEpoch))return;")<recorder.indexOf("localStorage.setItem("));
  assert.ok(!recorder.includes(".from(")&&!recorder.includes(".insert(")&&!recorder.includes(".update(")&&!recorder.includes(".delete("));
  assert.ok(html.includes('id="syncQueueReviewHistory"')&&html.includes("سجل المراجعات السابقة"));
  assert.ok(readme.includes("سجل تاريخي محلي لمراجعات المراجع اليتيمة"));
});

await check("Sync review history records detailed transitions and exports only the current owner's history", () => {
  for (const expected of [
    'transitions.push({id,kind:"appeared",from,to})',
    'transitions.push({id,kind:"disappeared",from,to})',
    'transitions.push({id,kind:"status_changed",from,to})',
    "function exportSyncQueueReviewHistory()",
    "reviewCount:history.length",
    "ai-projects-hub-sync-review-history.json"
  ]) assert.ok(app.includes(expected), "Missing detailed review history behavior: "+expected);
  assert.ok(html.includes('id="exportSyncQueueReviewHistoryBtn"'));
  const start=app.indexOf("function exportSyncQueueReviewHistory()");
  const end=app.indexOf("function saveSyncQueueReviewHistory(",start);
  const exporter=app.slice(start,end);
  assert.ok(exporter.includes("readSyncQueueReviewHistory(authUser.id)"));
  assert.ok(!exporter.includes("supabaseClient")&&!exporter.includes("localStorage.setItem")&&!exporter.includes("localStorage.removeItem"));
  assert.ok(readme.includes("تصدير السجل التاريخي الكامل"));
});

await check("Sync review analytics use only the current owner's local history and render latest five snapshots", () => {
  for (const expected of [
    "function renderSyncQueueReviewAnalytics()",
    'readSyncQueueReviewHistory(authUser.id)',
    'const latest=history[0],recent=history.slice(0,5)',
    "التغييرات في آخر 5 مراجعات",
    "sync-review-analytics-trend",
    'id="syncQueueReviewAnalytics"',
    "لا تمثل إجمالي مشاريع الحساب"
  ]) assert.ok(app.includes(expected)||html.includes(expected), "Missing sync review analytics behavior: "+expected);
  const start=app.indexOf("function renderSyncQueueReviewAnalytics()");
  const end=app.indexOf("function renderSyncQueueReviewHistory()",start);
  const analytics=app.slice(start,end);
  assert.ok(!analytics.includes("supabaseClient")&&!analytics.includes(".from("));
  assert.ok(!analytics.includes("localStorage.setItem")&&!analytics.includes("localStorage.removeItem"));
  assert.ok(analytics.includes("readSyncQueueReviewHistory(authUser.id)"));
  assert.ok(analytics.includes("history.slice(0,5)"));
  assert.ok(readme.includes("لوحة تحليل سجل مراجعات المزامنة"));
});

await check("Sync review early warnings are derived from owner-scoped local snapshots without side effects", () => {
  const start=app.indexOf("function renderSyncQueueReviewAnalytics()");
  const end=app.indexOf("function renderSyncQueueReviewHistory()",start);
  const analytics=app.slice(start,end);
  for (const expected of [
    "const previous=history[1]||null",
    "missingDelta=missingNow-missingBefore",
    "totalDelta=totalNow-totalBefore",
    'level:rising&&missingDelta>=2?"high":"warning"',
    'title:"ارتفاع ملحوظ في إجمالي المراجع اليتيمة"',
    'className="sync-review-alerts"',
    "ليست تشخيصاً نهائياً لخلل"
  ]) assert.ok(analytics.includes(expected), "Missing early warning rule: "+expected);
  assert.ok(!analytics.includes("supabaseClient")&&!analytics.includes(".from("));
  assert.ok(!analytics.includes("localStorage.setItem")&&!analytics.includes("localStorage.removeItem"));
  assert.ok(analytics.includes("readSyncQueueReviewHistory(authUser.id)"));
  assert.ok(readme.includes("الإنذار المبكر لمراجعات المزامنة"));
  assert.ok(css.includes(".sync-review-alert-item.is-high"));
});

await check("Sync review decision center is owner-scoped, advisory-only and read-only", () => {
  const start=app.indexOf("function renderSyncQueueReviewAnalytics()");
  const end=app.indexOf("function renderSyncQueueReviewHistory()",start);
  const analytics=app.slice(start,end);
  for(const expected of ["readSyncQueueReviewHistory(authUser.id)","sync-review-decision-center","sync-review-decision-item","التحقق من المراجع المفقودة","إيقاف أي معالجة آلية مؤقتاً","مراجعة سجل الانتقالات","لا يلزم إجراء حالياً","يتطلب أي إصلاح لاحق موافقة بشرية صريحة","لا توجد أزرار تنفيذ"]) assert.ok(analytics.includes(expected),"Missing safe recommendation: "+expected);
  assert.ok(!analytics.includes("supabaseClient")&&!analytics.includes(".from("));
  assert.ok(!analytics.includes("localStorage.setItem")&&!analytics.includes("localStorage.removeItem"));
  assert.ok(!analytics.includes(".insert(")&&!analytics.includes(".update(")&&!analytics.includes(".delete("));
  assert.ok(!analytics.includes("executeSyncRepair")&&!analytics.includes("restoreSync"));
  assert.ok(html.includes("syncQueueReviewAnalytics"));
  assert.ok(css.includes(".sync-review-decision-center")&&css.includes(".sync-review-decision-item.is-high"));
  assert.ok(readme.includes("مركز قرارات المزامنة"));
});

await check("Sync review priority scoring is bounded, explainable and read-only", () => {
  const start=app.indexOf("function buildSyncReviewPriorityAssessment(history)");
  const end=app.indexOf("function renderSyncQueueReviewAnalytics()",start);
  const scorer=app.slice(start,end);
  for(const expected of ["history.slice(0,5)","Math.min(100,score)","score>=70?\"critical\":score>=50?\"high\":score>=25?\"medium\":\"low\"","factors.push","missingPersistence"]) assert.ok(scorer.includes(expected),"Missing scoring rule: "+expected);
  assert.ok(!scorer.includes("supabaseClient")&&!scorer.includes("localStorage")&&!scorer.includes(".from("));
  const rs=app.indexOf("function renderSyncQueueReviewAnalytics()"),re=app.indexOf("function renderSyncQueueReviewHistory()",rs),render=app.slice(rs,re);
  assert.ok(render.includes("buildSyncReviewPriorityAssessment(history)")&&render.includes("sync-review-priority-card"));
  assert.ok(css.includes(".sync-review-priority-card.is-critical")&&readme.includes("تقييم أولوية المخاطر"));
});

await check("Sync review priority trend compares bounded historical scores without writes", () => {
  const start=app.indexOf("function buildSyncReviewPriorityTrend(history)");
  const end=app.indexOf("function renderSyncQueueReviewAnalytics()",start);
  const trend=app.slice(start,end);
  for(const expected of ["history.slice(0,5)","buildSyncReviewPriorityAssessment(samples.slice(index))","delta>=10","delta<=-10","sampleCount"]) assert.ok(trend.includes(expected),"Missing priority trend behavior: "+expected);
  assert.ok(!trend.includes("supabaseClient")&&!trend.includes("localStorage")&&!trend.includes(".from("));
  const rs=app.indexOf("function renderSyncQueueReviewAnalytics()"),re=app.indexOf("function renderSyncQueueReviewHistory()",rs),render=app.slice(rs,re);
  assert.ok(render.includes("buildSyncReviewPriorityTrend(history)")&&render.includes("sync-review-priority-trend"));
  assert.ok(css.includes(".sync-review-priority-trend-row")&&readme.includes("اتجاه درجة المخاطر"));
});

await check("Sync review pattern assessment separates isolated and recurring signals", () => {
  const start=app.indexOf("function buildSyncReviewPatternAssessment(history)");
  const end=app.indexOf("function renderSyncQueueReviewAnalytics()",start);
  const analyzer=app.slice(start,end);
  for(const expected of ["history.slice(0,5)","missingReviews>=2","surgeReviews>=2","transitionReviews>=3","persistent\":\"isolated"]) assert.ok(analyzer.includes(expected),"Missing recurrence rule: "+expected);
  assert.ok(!analyzer.includes("supabaseClient")&&!analyzer.includes("localStorage")&&!analyzer.includes(".from("));
  const rs=app.indexOf("function renderSyncQueueReviewAnalytics()"),re=app.indexOf("function renderSyncQueueReviewHistory()",rs),render=app.slice(rs,re);
  assert.ok(render.includes("buildSyncReviewPatternAssessment(history)")&&render.includes("sync-review-pattern-assessment"));
  assert.ok(css.includes(".sync-review-pattern-item.is-persistent")&&readme.includes("تمييز الإشارات العابرة"));
});

await check("Sync risk summary export is aggregate-only, owner-scoped and read-only", () => {
  const start=app.indexOf("function exportSyncReviewRiskReport()");
  const end=app.indexOf("function renderSyncQueueReviewAnalytics()",start);
  const exporter=app.slice(start,end);
  for(const expected of ["readSyncQueueReviewHistory(authUser.id).slice(0,5)","buildSyncReviewPriorityAssessment(history)","buildSyncReviewPriorityTrend(history)","buildSyncReviewPatternAssessment(history)","scope:\"aggregate-only; current account local review history\"","ai-projects-hub-sync-risk-summary.json","readOnly:true"]) assert.ok(exporter.includes(expected),"Missing safe risk export field: "+expected);
  assert.ok(!exporter.includes("ownerId:")&&!exporter.includes("states:")&&!exporter.includes("transitions:")&&!exporter.includes("supabaseClient")&&!exporter.includes("localStorage.setItem"));
  assert.ok(app.includes("exportRiskButton.addEventListener(\"click\",exportSyncReviewRiskReport)"));
  assert.ok(css.includes(".sync-review-export-risk-btn"));
  assert.ok(readme.includes("تصدير ملخص المخاطر"));
});

await check("Unified admin operations overview aggregates health and alerts without exposing account identities", () => {
  const start=app.indexOf("function renderAdminOperationsOverview()");
  const end=app.indexOf("async function loadAdminSyncHealth()",start);
  const renderer=app.slice(start,end);
  for(const expected of ["adminSyncHealthSummary","adminSyncAlertSummary","sync_failures_24h","sync_conflicts_24h","accounts_with_stale_projects_24h","total_affected_accounts","admin-operations-grid"]) assert.ok(renderer.includes(expected),"Missing unified operations field: "+expected);
  assert.ok(!renderer.includes("user_id")&&!renderer.includes("email")&&!renderer.includes("from(")&&!renderer.includes("localStorage.setItem"));
  assert.ok(app.includes("renderAdminOperationsOverview();"));
  assert.ok(html.includes('id="adminOperationsOverview"')&&html.includes("بيانات مجمّعة للمدير"));
  assert.ok(html.includes('id="adminSyncDiagnosticsList"'));
  assert.ok(css.includes(".admin-operations-overview")&&css.includes(".admin-operations-grid"));
  assert.ok(readme.includes("مركز العمليات الموحد"));
});

await check("Sync repair decisions use a central append-only admin audit table with RLS", () => {
  for (const expected of [
    'from("admin_sync_repair_decisions")',
    'actor_user_id:actorId',
    "function loadAdminSyncRepairDecisionHistory()",
    "function recordAdminSyncRepairDecision(",
    "function renderAdminSyncRepairDecisionHistory()",
    "function exportAdminSyncRepairDecisionHistory()",
    "executionEnabled:false",
    "ai-projects-hub-sync-repair-decisions.json"
  ]) assert.ok(app.includes(expected), "Missing central repair audit behavior: " + expected);
  const recorderStart=app.indexOf("async function recordAdminSyncRepairDecision(");
  const recorderEnd=app.indexOf("async function exportAdminSyncRepairDecisionHistory()",recorderStart);
  const recorder=app.slice(recorderStart,recorderEnd);
  assert.ok(recorder.includes('if(!authUser||!supabaseClient||$("accountRole").textContent!=="مدير")'));
  assert.ok(recorder.includes('from("admin_sync_repair_decisions").insert'));
  assert.ok(!recorder.includes("localStorage.setItem"));
  assert.ok(!app.includes("executeAdminSyncRepair"));
  assert.ok(readme.includes("سجل التدقيق المركزي لقرارات الإصلاح"));
  assert.ok(readme.includes("admin_sync_repair_decisions"));
  assert.ok(readme.includes("RLS"));
  assert.ok(html.includes("السجل مركزي في Supabase"));
  for (const id of ["adminSyncRepairDecisionHistory","adminSyncRepairDecisionSummary","exportAdminSyncRepairDecisionHistoryBtn"]) assert.ok(html.includes('id="'+id+'"'));
  assert.ok(css.includes(".admin-sync-repair-decision-history"));
  for (const expected of [
    "create table public.admin_sync_repair_decisions",
    "enable row level security",
    "Active admins can read sync repair decisions",
    "Active admins can record their own sync repair decisions",
    "actor_user_id = (select auth.uid())",
    "p.role = 'admin'",
    "p.account_status = 'active'",
    "revoke update, delete, truncate"
  ]) assert.ok(repairAuditMigration.toLowerCase().includes(expected.toLowerCase()), "Missing secure audit migration clause: " + expected);
});

await check("Admin sync repair audit review filters and CSV export remain admin-only and local", () => {
  for (const id of ["adminSyncDecisionFilter","adminSyncRiskFilter","adminSyncDecisionSearch","adminSyncDecisionActorFilter","adminSyncDecisionDateFrom","adminSyncDecisionDateTo","resetAdminSyncDecisionFiltersBtn","exportFilteredAdminSyncRepairDecisionsCsvBtn","loadMoreAdminSyncRepairDecisionsBtn"]) assert.ok(html.includes('id="'+id+'"'), "Missing audit review control: "+id);
  for (const expected of ["function getFilteredAdminSyncRepairDecisions()","function exportFilteredAdminSyncRepairDecisionsCsv()","adminSyncRepairDecisionRows.filter","adminSyncRepairDecisionOffset","adminSyncRepairDecisionHasMore","ai-projects-hub-sync-repair-decisions-filtered.csv","مدير • "]) assert.ok(app.includes(expected), "Missing audit review behavior: "+expected);
  const exporter=app.slice(app.indexOf("function exportFilteredAdminSyncRepairDecisionsCsv()"),app.indexOf("async function recordAdminSyncRepairDecision("));
  assert.ok(exporter.includes('if(!authUser||$("accountRole").textContent!=="مدير")return'));
  assert.ok(!exporter.includes("supabaseClient"));
  assert.ok(css.includes(".admin-sync-decision-filters"));
  assert.ok(readme.includes("مركز مراجعة سجل التدقيق"));
});

await check("Admin sync decision period report compares bounded periods and exports a local JSON snapshot", () => {
  for (const id of ["adminSyncDecisionPeriod","adminSyncDecisionPeriodReport","exportAdminSyncDecisionPeriodReportBtn"]) assert.ok(html.includes('id="'+id+'"'), "Missing period report control: "+id);
  for (const expected of ["function buildAdminSyncDecisionPeriodReport(","function renderAdminSyncDecisionPeriodReport()","function exportAdminSyncDecisionPeriodReport()","completeHistory:false","القرارات المحمّلة في هذه الجلسة فقط","ai-projects-hub-sync-decision-period-report.json"]) assert.ok(app.includes(expected), "Missing period report behavior: "+expected);
  assert.ok(app.includes('addEventListener("change",renderAdminSyncDecisionPeriodReport)'));
  assert.ok(css.includes(".admin-sync-period-grid"));
  assert.ok(readme.includes("التقرير الدوري ومقارنة الفترات"));
});

await check("Admin sync decision risk alert is sample-gated, threshold-based and included in export", () => {
  assert.ok(html.includes('id="adminSyncDecisionRiskAlert"'));
  for (const expected of ["function getAdminSyncDecisionRiskAlert(report)","minimumSample:10","rejectionRate:40","highRiskRate:20","rejectionRate:60","highRiskRate:35","report.riskAlert=getAdminSyncDecisionRiskAlert(report)"]) assert.ok(app.includes(expected), "Missing risk alert behavior: "+expected);
  assert.ok(app.includes('alertTarget.dataset.state=state'));
  assert.ok(css.includes(".admin-sync-decision-risk-alert"));
  assert.ok(readme.includes("إنذار مخاطر قرارات التدقيق"));
});

await check("Unified admin alert center aggregates sync and decision alerts with local transition history and CSV export", () => {
  for (const expected of ["function buildAdminSyncUnifiedAlertSnapshot()","function recordAdminSyncUnifiedAlertTransition(snapshot","function renderAdminSyncUnifiedAlerts()","function exportAdminSyncUnifiedAlertHistory()","ADMIN_SYNC_UNIFIED_ALERT_HISTORY_KEY","renderAdminSyncUnifiedAlerts();","exportAdminSyncUnifiedAlertHistory"]) assert.ok(app.includes(expected), "Missing unified alert behavior: "+expected);
  for (const id of ["adminSyncUnifiedAlerts","adminSyncUnifiedAlertSummary","adminSyncUnifiedAlertHistory","exportAdminSyncUnifiedAlertHistoryBtn"]) assert.ok(html.includes('id="'+id+'"'), "Missing UI element "+id);
  assert.ok(css.includes(".admin-sync-unified-alerts"));
  assert.ok(readme.includes("مركز التنبيهات الموحد"));
  assert.ok(app.includes("slice(-40)"));
  for (const id of ["adminSyncUnifiedAlertStateFilter","adminSyncUnifiedAlertSourceFilter","adminSyncUnifiedAlertSearch","adminSyncUnifiedAlertDateFrom","adminSyncUnifiedAlertDateTo","resetAdminSyncUnifiedAlertFiltersBtn"]) assert.ok(html.includes('id="'+id+'"'), "Missing unified alert filter: "+id);
  for (const expected of ["function getFilteredAdminSyncUnifiedAlertHistory()","adminSyncUnifiedAlertStateFilter","adminSyncUnifiedAlertSourceFilter","adminSyncUnifiedAlertSearch","adminSyncUnifiedAlertDateFrom","adminSyncUnifiedAlertDateTo","ai-projects-hub-unified-alert-history-filtered.csv"]) assert.ok(app.includes(expected), "Missing filtered alert history behavior: "+expected);
  assert.ok(app.includes('addEventListener("input",renderAdminSyncUnifiedAlerts)'));
  assert.ok(css.includes(".admin-sync-unified-alert-filters"));
  for (const expected of ["latestSignature","alreadyRecorded","signature,alerts:","admin-sync-alert-event-detail","الحالة السابقة:","عدد التنبيهات عند التسجيل"]) assert.ok(app.includes(expected)||css.includes(expected), "Missing transition detail or duplicate guard: "+expected);
  assert.ok(app.includes("<details><summary>"));
  assert.ok(css.includes(".admin-sync-unified-alert-history summary:focus-visible"));
});

console.log("\n" + passed + " checks passed; " + failures.length + " failed.");
if (failures.length) process.exitCode = 1;

