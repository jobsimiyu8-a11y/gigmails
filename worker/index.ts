import { DurableObject } from "cloudflare:workers";
import { handleAsNodeRequest } from "cloudflare:node";
import crypto from "node:crypto";
import {
  db,
  initSchema,
  processScheduledAndSnoozed,
  purgeExpiredGigs,
  seedInitialData,
  setDatabase,
  type PurgeSummary,
} from "../server/db.ts";
import { createApp } from "../server/app.ts";
import { createDurableObjectSqliteAdapter } from "./do-sqlite-shim.ts";

export interface Env {
  ASSETS: Fetcher;
  GIGMAILS_DO: DurableObjectNamespace<GigMailsDO>;
  GEMINI_API_KEY?: string;
  ADMIN_PASSCODE?: string;
  APP_URL?: string;
  MIGRATION_SECRET?: string;
}

const NODE_APP_PORT = 3000;
let expressServerStarted = false;

function syncEnvToProcessEnv(env: Env): void {
  const keys: (keyof Env)[] = [
    "GEMINI_API_KEY",
    "ADMIN_PASSCODE",
    "APP_URL",
    "MIGRATION_SECRET",
  ];
  for (const key of keys) {
    const val = env[key];
    if (typeof val === "string") {
      process.env[key] = val;
    }
  }
}

function constantTimeMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const TABLES_CLEAR_ORDER = [
  "gig_translations",
  "custom_gig_types",
  "notifications",
  "payments",
  "transactions",
  "user_contacts",
  "drafts",
  "messages",
  "applications",
  "user_gig_flags",
  "sessions",
  "verified_employers",
  "system_settings",
  "auth_rate_limits",
  "gigs",
  "users",
];

export class GigMailsDO extends DurableObject<Env> {
  private readonly adapter: ReturnType<typeof createDurableObjectSqliteAdapter>["adapter"];
  private readonly runTx: ReturnType<typeof createDurableObjectSqliteAdapter>["runTx"];
  private initialized = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const { adapter, runTx } = createDurableObjectSqliteAdapter(ctx.storage);
    this.adapter = adapter;
    this.runTx = runTx;
    this.ensureReady(env);
  }

  private ensureReady(env: Env): void {
    syncEnvToProcessEnv(env);
    setDatabase(this.adapter, this.runTx);

    if (!this.initialized) {
      initSchema();
      seedInitialData();
      purgeExpiredGigs(true);
      processScheduledAndSnoozed();
      this.initialized = true;
    }

    if (!expressServerStarted) {
      const app = createApp();
      app.listen(NODE_APP_PORT);
      expressServerStarted = true;
    }
  }

  private handleOneTimeImport(request: Request): Promise<Response> {
    return (async () => {
      const secret = (this.env.MIGRATION_SECRET || "").trim();
      if (!secret) {
        return Response.json(
          { error: "MIGRATION_SECRET is not configured on this Worker." },
          { status: 503 }
        );
      }
      const provided = (request.headers.get("x-migration-secret") || "").trim();
      if (!provided || !constantTimeMatch(provided, secret)) {
        return Response.json({ error: "Invalid migration secret." }, { status: 403 });
      }

      const already = db
        .prepare("SELECT value FROM system_settings WHERE key = 'migration_import_completed'")
        .get() as { value: string } | undefined;
      if (already) {
        return Response.json(
          {
            error: `One-time migration already completed at ${already.value}. Remove MIGRATION_SECRET and the import route.`,
          },
          { status: 409 }
        );
      }

      const contentType = request.headers.get("content-type") || "";
      let sql = "";
      let resetBeforeImport = true;

      if (contentType.includes("application/json")) {
        const body = (await request.json()) as {
          sql?: unknown;
          resetBeforeImport?: unknown;
        };
        sql = typeof body?.sql === "string" ? body.sql : "";
        if (body?.resetBeforeImport === false) {
          resetBeforeImport = false;
        }
      } else {
        sql = await request.text();
      }

      if (!sql.trim()) {
        return Response.json({ error: "Empty SQL payload." }, { status: 400 });
      }

      // Strip SQLite transaction/pragma directives not valid inside DO transactionSync
      const cleanedSql = sql
        .split("\n")
        .filter((line) => {
          const t = line.trim();
          return (
            !/^(BEGIN(\s+TRANSACTION)?|COMMIT|END(\s+TRANSACTION)?|ROLLBACK)\s*;?$/i.test(t) &&
            !/^PRAGMA\s+/i.test(t) &&
            !/^VACUUM\s*;?$/i.test(t)
          );
        })
        .join("\n");

      const importedAt = new Date().toISOString();
      this.runTx(() => {
        if (resetBeforeImport) {
          for (const table of TABLES_CLEAR_ORDER) {
            this.ctx.storage.sql.exec(`DELETE FROM "${table}";`);
          }
        }
        this.ctx.storage.sql.exec(cleanedSql);
        db.prepare(
          `INSERT INTO system_settings (key, value) VALUES ('migration_import_completed', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        ).run(importedAt);
      });

      initSchema();
      return Response.json({ ok: true, importedAt });
    })();
  }

  async runScheduledCleanup(): Promise<{
    purge: PurgeSummary;
    delivered: number;
    unsnoozed: number;
  }> {
    this.ensureReady(this.env);
    const purge = purgeExpiredGigs(true);
    const { delivered, unsnoozed } = processScheduledAndSnoozed();
    return { purge, delivered, unsnoozed };
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureReady(this.env);
    const url = new URL(request.url);

    if (request.method === "POST" && url.pathname === "/api/admin/migrate-import") {
      return this.handleOneTimeImport(request);
    }

    return handleAsNodeRequest(NODE_APP_PORT, request, this.env);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      const id = env.GIGMAILS_DO.idFromName("gigmails-primary");
      const stub = env.GIGMAILS_DO.get(id);
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    const id = env.GIGMAILS_DO.idFromName("gigmails-primary");
    const stub = env.GIGMAILS_DO.get(id);
    ctx.waitUntil(stub.runScheduledCleanup());
  },
} satisfies ExportedHandler<Env>;
