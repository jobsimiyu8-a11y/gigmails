import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const DB_PATH = path.resolve(process.cwd(), process.argv[2] || "data/gigmails.db");
const OUT_PATH = path.resolve(process.cwd(), process.argv[3] || "migration-dump.sql");

if (!fs.existsSync(DB_PATH)) {
  console.error(`Source database not found at: ${DB_PATH}`);
  process.exit(1);
}

const db = new DatabaseSync(DB_PATH, { readOnly: true });

// Parent tables first so foreign key constraints always hold during import
const TABLE_ORDER = [
  "users",
  "gigs",
  "sessions",
  "user_gig_flags",
  "applications",
  "messages",
  "drafts",
  "user_contacts",
  "transactions",
  "payments",
  "notifications",
  "custom_gig_types",
  "verified_employers",
  "system_settings",
  "gig_translations",
  "auth_rate_limits",
];

function sqlLiteral(val) {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "number") return Number.isFinite(val) ? String(val) : "NULL";
  if (typeof val === "bigint") return String(val);
  if (val instanceof Uint8Array) {
    return `X'${Buffer.from(val).toString("hex")}'`;
  }
  const s = String(val);
  if (!/[\r\n\0]/.test(s)) {
    return `'${s.replace(/'/g, "''")}'`;
  }
  const parts = [];
  let buf = "";
  for (const ch of s) {
    if (ch === "\n") {
      if (buf) {
        parts.push(`'${buf.replace(/'/g, "''")}'`);
        buf = "";
      }
      parts.push("char(10)");
    } else if (ch === "\r") {
      if (buf) {
        parts.push(`'${buf.replace(/'/g, "''")}'`);
        buf = "";
      }
      parts.push("char(13)");
    } else if (ch === "\0") {
      if (buf) {
        parts.push(`'${buf.replace(/'/g, "''")}'`);
        buf = "";
      }
      parts.push("char(0)");
    } else {
      buf += ch;
    }
  }
  if (buf) parts.push(`'${buf.replace(/'/g, "''")}'`);
  return parts.join(" || ");
}

const schemaRows = db
  .prepare(
    `SELECT type, name, sql FROM sqlite_master
     WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
     ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, name`
  )
  .all();

const existingTables = new Set(
  schemaRows.filter((r) => r.type === "table").map((r) => String(r.name))
);

const orderedTables = [
  ...TABLE_ORDER.filter((t) => existingTables.has(t)),
  ...[...existingTables].filter((t) => !TABLE_ORDER.includes(t)),
];

const lines = [
  "-- GM Gigmails one-time SQLite schema + data dump",
  `-- Generated at ${new Date().toISOString()} from ${path.basename(DB_PATH)}`,
  "",
];

for (const row of schemaRows) {
  let stmt = String(row.sql).trim();
  if (row.type === "table") {
    stmt = stmt.replace(/^CREATE TABLE\s+/i, "CREATE TABLE IF NOT EXISTS ");
  } else if (row.type === "index") {
    stmt = stmt.replace(/^CREATE INDEX\s+/i, "CREATE INDEX IF NOT EXISTS ");
    stmt = stmt.replace(/^CREATE UNIQUE INDEX\s+/i, "CREATE UNIQUE INDEX IF NOT EXISTS ");
  }
  lines.push(`${stmt};`);
}

lines.push("");

let totalRows = 0;
for (const table of orderedTables) {
  const cols = db
    .prepare(`PRAGMA table_info("${table}")`)
    .all()
    .map((c) => String(c.name));
  const rows = db.prepare(`SELECT * FROM "${table}"`).all();
  if (rows.length === 0) continue;

  const colList = cols.map((c) => `"${c}"`).join(", ");
  for (const r of rows) {
    const vals = cols.map((c) => sqlLiteral(r[c])).join(", ");
    lines.push(`INSERT OR REPLACE INTO "${table}" (${colList}) VALUES (${vals});`);
    totalRows += 1;
  }
}

fs.writeFileSync(OUT_PATH, lines.join("\n") + "\n", "utf8");
console.log(`Wrote ${totalRows} rows across ${orderedTables.length} tables to ${OUT_PATH}`);
