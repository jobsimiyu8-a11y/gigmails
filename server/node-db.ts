import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { setDatabase, type SyncDatabaseAdapter } from "./db.ts";

const DATA_DIR = path.resolve(process.cwd(), "data");
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.resolve(DATA_DIR, "gigmails.db");
const nodeSqlite = new DatabaseSync(DB_PATH);

nodeSqlite.exec("PRAGMA journal_mode = WAL;");
nodeSqlite.exec("PRAGMA foreign_keys = ON;");

const adapter: SyncDatabaseAdapter = {
  supportsVacuum: true,
  exec(sql: string) {
    nodeSqlite.exec(sql);
  },
  prepare(sql: string) {
    const stmt = nodeSqlite.prepare(sql);
    return {
      run(...params: unknown[]) {
        return stmt.run(...(params as never[]));
      },
      get(...params: unknown[]) {
        return stmt.get(...(params as never[])) as Record<string, unknown> | undefined;
      },
      all(...params: unknown[]) {
        return stmt.all(...(params as never[])) as Record<string, unknown>[];
      },
    };
  },
};

setDatabase(adapter, <T>(fn: () => T): T => {
  nodeSqlite.exec("BEGIN");
  try {
    const result = fn();
    nodeSqlite.exec("COMMIT");
    return result;
  } catch (err) {
    nodeSqlite.exec("ROLLBACK");
    throw err;
  }
});

export { nodeSqlite, DB_PATH };
