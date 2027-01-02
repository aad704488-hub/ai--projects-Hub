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
const missing = [...new Set(lookups)].filter((id) => !htmlIds.has(id));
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

console.log("AI Projects Hub smoke checks passed: " + ids.length + " unique HTML ids, " + new Set(lookups).size + " DOM lookups, local scripts and security guards.");
