import type { SyncDatabaseAdapter, SyncRunResult } from "../server/db.ts";

function normalizeParam(value: unknown): ArrayBuffer | string | number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Uint8Array) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
  }
  if (value instanceof ArrayBuffer || typeof value === "string" || typeof value === "number") {
    return value;
  }
  return String(value);
}

function normalizeParams(params: unknown[]): (ArrayBuffer | string | number | null)[] {
  return params.map(normalizeParam);
}

export function createDurableObjectSqliteAdapter(storage: DurableObjectStorage): {
  adapter: SyncDatabaseAdapter;
  runTx: <T>(fn: () => T) => T;
} {
  const sqlApi = storage.sql;

  const adapter: SyncDatabaseAdapter = {
    exec(sql: string): void {
      const trimmed = sql.trim();
      if (!trimmed) return;
      if (/^PRAGMA\s+journal_mode\s*=\s*WAL\s*;?$/i.test(trimmed)) {
        return;
      }
      if (/^VACUUM\s*;?$/i.test(trimmed)) {
        sqlApi.exec("PRAGMA optimize;");
        return;
      }
      sqlApi.exec(sql);
    },

    prepare(sql: string) {
      return {
        run(...params: unknown[]): SyncRunResult {
          const cursor = sqlApi.exec(sql, ...normalizeParams(params));
          cursor.toArray();
          const meta = sqlApi
            .exec("SELECT changes() AS changes, last_insert_rowid() AS lastInsertRowid")
            .one() as { changes: number; lastInsertRowid: number };
          return {
            changes: Number(meta?.changes ?? 0),
            lastInsertRowid: Number(meta?.lastInsertRowid ?? 0),
          };
        },

        get(...params: unknown[]): Record<string, unknown> | undefined {
          const rows = sqlApi.exec(sql, ...normalizeParams(params)).toArray();
          return rows.length > 0 ? (rows[0] as Record<string, unknown>) : undefined;
        },

        all(...params: unknown[]): Record<string, unknown>[] {
          return sqlApi.exec(sql, ...normalizeParams(params)).toArray() as Record<string, unknown>[];
        },
      };
    },
  };

  const runTx = <T>(fn: () => T): T => {
    return storage.transactionSync(fn);
  };

  return { adapter, runTx };
}
