import type { SyncDatabaseAdapter, SyncRunResult, SyncStatement } from "../server/db.ts";

function normalizeBindings(params: unknown[]): unknown[] {
  return params.map((p) => {
    if (p === undefined || p === null) return null;
    if (typeof p === "boolean") return p ? 1 : 0;
    if (typeof p === "bigint") return Number(p);
    return p;
  });
}

export function createDurableObjectAdapter(storage: DurableObjectStorage): {
  adapter: SyncDatabaseAdapter;
  txRunner: <T>(fn: () => T) => T;
} {
  const adapter: SyncDatabaseAdapter = {
    supportsVacuum: false,
    exec(sql: string): void {
      storage.sql.exec(sql);
    },
    prepare(sql: string): SyncStatement {
      return {
        run(...params: unknown[]): SyncRunResult {
          const cursor = storage.sql.exec(sql, ...normalizeBindings(params));
          cursor.toArray();
          return {
            changes: cursor.rowsWritten,
            lastInsertRowid: 0,
          };
        },
        get(...params: unknown[]): Record<string, unknown> | undefined {
          const cursor = storage.sql.exec(sql, ...normalizeBindings(params));
          const rows = cursor.toArray();
          return rows.length > 0 ? (rows[0] as Record<string, unknown>) : undefined;
        },
        all(...params: unknown[]): Record<string, unknown>[] {
          const cursor = storage.sql.exec(sql, ...normalizeBindings(params));
          return cursor.toArray() as Record<string, unknown>[];
        },
      };
    },
  };

  const txRunner = <T>(fn: () => T): T => storage.transactionSync(fn);

  return { adapter, txRunner };
}
