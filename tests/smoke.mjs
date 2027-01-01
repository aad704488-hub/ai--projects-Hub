import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const html = read("../index.html");
const app = read("../app.js");
const attachments = read("../attachments.js");
const config = read("../supabase-config.js");
const schema = read("../supabase/schema.sql");

// Every HTML id must be unique.
const ids = [...html.matchAll(/\\bid=["']([^"']+)["']/g)].map((m) => m[1]);
assert.equal(ids.length, new Set(ids).size, "Duplicate HTML id attributes found");

// Every literal element lookup in the application must resolve to an HTML id.
const htmlIds = new Set(ids);
const lookups = [...app.matchAll(/\\$\\(["']([^"']+)["']\\)/g), ...attachments.matchAll(/\\$\\(["']([^"']+)["']\\)/g)].map((m) => m[1]);
const missing = [...new Set(lookups)].filter((id) => !htmlIds.has(id));
assert.deepEqual(missing, [], "JavaScript references missing HTML elements");

// Local scripts referenced by the page must exist.
for (const [, src] of html.matchAll(/<script\\b[^>]*src=["']([^"']+)["']/gi)) {
  if (!/^https?:\\/\\//i.test(src)) assert.ok(existsSync(join(process.cwd(), src)), `Missing local script: ${src}`);
}

// Configuration must use only a browser-safe publishable key.
assert.match(config, /sb_publishable_/);
assert.doesNotMatch(config, /service_role|sb_secret_/i);

// Core database protections must remain present.
assert.match(schema, /enable row level security/i);
assert.match(schema, /public\\.admin_list_users[\\s\\S]*?Administrator access required/i);
assert.match(schema, /public\\.admin_set_user_role[\\s\\S]*?Administrator access required/i);
assert.match(schema, /'project-attachments',[\\s\\S]*?false,[\\s\\S]*?10485760/i);

console.log(`AI Projects Hub smoke checks passed: ${ids.length} unique HTML ids, ${new Set(lookups).size} DOM lookups, local scripts and security guards.`);
