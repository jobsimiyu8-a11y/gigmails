import { DurableObject } from "cloudflare:workers";
import {
  initSchema,
  processScheduledAndSnoozed,
  purgeExpiredGigs,
  seedInitialData,
  setDatabase,
  type PurgeSummary,
} from "../server/db.ts";
import { createApp } from "../server/app.ts";
import { createDurableObjectAdapter } from "./do-adapter.ts";

export interface Env {
  ASSETS: Fetcher;
  GIGMAILS_DO: DurableObjectNamespace<GigmailsDO>;
  ADMIN_PASSCODE?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

export class GigmailsDO extends DurableObject<Env> {
  private readonly app: ReturnType<typeof createApp>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const { adapter, txRunner } = createDurableObjectAdapter(ctx.storage);
    ctx.blockConcurrencyWhile(async () => {
      setDatabase(adapter, txRunner);
      initSchema();
      await seedInitialData(() => this.env);
    });
    this.app = createApp(() => this.env);
  }

  async fetch(request: Request): Promise<Response> {
    const { adapter, txRunner } = createDurableObjectAdapter(this.ctx.storage);
    setDatabase(adapter, txRunner);
    return this.app.fetch(request);
  }

  async runMaintenance(): Promise<{
    purge: PurgeSummary;
    delivered: number;
    unsnoozed: number;
  }> {
    const { adapter, txRunner } = createDurableObjectAdapter(this.ctx.storage);
    setDatabase(adapter, txRunner);
    const purge = purgeExpiredGigs(true);
    const { delivered, unsnoozed } = processScheduledAndSnoozed();
    return { purge, delivered, unsnoozed };
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      const id = env.GIGMAILS_DO.idFromName("main");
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
    const id = env.GIGMAILS_DO.idFromName("main");
    const stub = env.GIGMAILS_DO.get(id);
    ctx.waitUntil(stub.runMaintenance());
  },
} satisfies ExportedHandler<Env>;
