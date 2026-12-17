import { DurableObject } from "cloudflare:workers";
import {
  getNextAlarmTimestamp,
  initSchema,
  processScheduledAndSnoozed,
  purgeExpiredGigs,
  seedInitialData,
  setDatabase,
  type PurgeSummary,
  type SyncDatabaseAdapter,
} from "../server/db.ts";
import {
  consumeWsTicket,
  createApp,
  notifyMatchingUsersForGig,
  processNotificationJobs,
  type PublishTarget,
  type RealtimeEvent,
  type RealtimeHooks,
} from "../server/app.ts";
import { createDurableObjectAdapter } from "./do-adapter.ts";
import {
  applySecurityHeaders,
  isScannerPath,
  shouldRedirectToHttps,
} from "../server/security.ts";

export interface Env {
  ASSETS: Fetcher;
  GIGMAILS_DO: DurableObjectNamespace<GigmailsDO>;
  ADMIN_PASSCODE?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

export class GigmailsDO extends DurableObject<Env> {
  private readonly app: ReturnType<typeof createApp>;
  private readonly adapter: SyncDatabaseAdapter;
  private readonly txRunner: <T>(fn: () => T) => T;
  private readonly hooks: RealtimeHooks;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const { adapter, txRunner } = createDurableObjectAdapter(ctx.storage);
    this.adapter = adapter;
    this.txRunner = txRunner;

    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));

    this.hooks = {
      wsSupported: true,
      publish: (target, event) => this.publishEvent(target, event),
      scheduleAlarm: (ts) => {
        if (ts && ts > 0) {
          void this.ensureEarlierAlarm(ts);
        }
      },
      disconnectUser: (email) => this.disconnectUserSockets(email),
    };

    ctx.blockConcurrencyWhile(async () => {
      setDatabase(this.adapter, this.txRunner);
      initSchema();
      await seedInitialData(() => this.env);
      const nextAlarm = getNextAlarmTimestamp();
      if (nextAlarm) {
        await ctx.storage.setAlarm(nextAlarm);
      }
    });

    this.app = createApp(() => this.env, this.hooks);
  }

  private ensureDbActive(): void {
    setDatabase(this.adapter, this.txRunner);
  }

  private async ensureEarlierAlarm(ts: number): Promise<void> {
    const target = Math.max(Date.now() + 50, Math.round(ts));
    const cur = await this.ctx.storage.getAlarm();
    if (cur === null || target < cur) {
      await this.ctx.storage.setAlarm(target);
    }
  }

  private collectTargetSockets(target: PublishTarget): Set<WebSocket> {
    const sockets = new Set<WebSocket>();
    if (target.type === "all") {
      for (const ws of this.ctx.getWebSockets("all")) sockets.add(ws);
    } else if (target.type === "admins") {
      for (const ws of this.ctx.getWebSockets("admin")) sockets.add(ws);
    } else if (target.type === "user") {
      for (const ws of this.ctx.getWebSockets(`user:${target.email}`)) sockets.add(ws);
    } else if (target.type === "users") {
      for (const email of target.emails) {
        if (!email) continue;
        for (const ws of this.ctx.getWebSockets(`user:${email}`)) sockets.add(ws);
      }
    }
    return sockets;
  }

  private publishEvent(target: PublishTarget, event: RealtimeEvent): void {
    const sockets = this.collectTargetSockets(target);
    if (sockets.size === 0) return;
    const payload = JSON.stringify({ ...event, ts: event.ts || Date.now() });
    for (const ws of sockets) {
      try {
        ws.send(payload);
      } catch {
        try {
          ws.close(1011, "Send failed");
        } catch {
          // ignore closed socket
        }
      }
    }
  }

  private disconnectUserSockets(email: string): void {
    for (const ws of this.ctx.getWebSockets(`user:${email}`)) {
      try {
        ws.close(4001, "Session ended");
      } catch {
        // ignore already closed socket
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureDbActive();

    const url = new URL(request.url);
    if (url.pathname === "/api/ws") {
      const upgrade = request.headers.get("Upgrade") || "";
      if (upgrade.toLowerCase() !== "websocket") {
        return new Response(JSON.stringify({ error: "Expected Upgrade: websocket" }), {
          status: 426,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      }

      const ticket = url.searchParams.get("ticket") || "";
      const auth = await consumeWsTicket(ticket);
      if (!auth) {
        return new Response(JSON.stringify({ error: "Invalid or expired WebSocket ticket" }), {
          status: 401,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      const tags = ["all", `user:${auth.email}`];
      if (auth.admin) tags.push("admin");

      this.ctx.acceptWebSocket(server, tags);
      server.serializeAttachment({ email: auth.email, admin: auth.admin, connectedAt: Date.now() });
      try {
        server.send(JSON.stringify({ type: "ws:ready", ts: Date.now() }));
      } catch {
        // ignore
      }

      return new Response(null, { status: 101, webSocket: client });
    }

    return this.app.fetch(request);
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message === "string" && message === "ping") {
      try {
        ws.send("pong");
      } catch {
        // ignore
      }
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // ignore already closed
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // ignore already closed
    }
  }

  async alarm(): Promise<void> {
    this.ensureDbActive();
    const { deliveredGigs, unsnoozedItems } = processScheduledAndSnoozed();
    for (const g of deliveredGigs) {
      if (!g.spam_routed) {
        notifyMatchingUsersForGig({ ...g, publish_status: "published" }, this.hooks);
        this.publishEvent({ type: "all" }, { type: "gig:new", gigId: g.id });
      }
      this.publishEvent({ type: "user", email: g.owner_email }, { type: "notification:new", gigId: g.id });
    }
    for (const item of unsnoozedItems) {
      this.publishEvent({ type: "user", email: item.user_email }, { type: "flags:changed", gigId: item.gig_id });
    }

    processNotificationJobs(5, this.hooks);

    const next = getNextAlarmTimestamp();
    if (next) {
      await this.ctx.storage.setAlarm(next);
    }
  }

  async runMaintenance(): Promise<{
    purge: PurgeSummary;
    delivered: number;
    unsnoozed: number;
  }> {
    this.ensureDbActive();
    const purge = purgeExpiredGigs(true);
    if (purge.purgedGigIds && purge.purgedGigIds.length > 0) {
      for (const gigId of purge.purgedGigIds) {
        this.publishEvent({ type: "all" }, { type: "gig:deleted", gigId });
      }
    }
    const { delivered, unsnoozed, deliveredGigs, unsnoozedItems } = processScheduledAndSnoozed();
    for (const g of deliveredGigs) {
      if (!g.spam_routed) {
        notifyMatchingUsersForGig({ ...g, publish_status: "published" }, this.hooks);
        this.publishEvent({ type: "all" }, { type: "gig:new", gigId: g.id });
      }
      this.publishEvent({ type: "user", email: g.owner_email }, { type: "notification:new", gigId: g.id });
    }
    for (const item of unsnoozedItems) {
      this.publishEvent({ type: "user", email: item.user_email }, { type: "flags:changed", gigId: item.gig_id });
    }
    processNotificationJobs(10, this.hooks);
    const next = getNextAlarmTimestamp();
    if (next) {
      await this.ctx.storage.setAlarm(next);
    }
    return { purge, delivered, unsnoozed };
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const protoHeader = request.headers.get("x-forwarded-proto");
    if (shouldRedirectToHttps(url, protoHeader)) {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }

    const isHttps = url.protocol === "https:" || protoHeader === "https";

    if (isScannerPath(url.pathname)) {
      const id = env.GIGMAILS_DO.idFromName("main");
      const stub = env.GIGMAILS_DO.get(id);
      const fwUrl = new URL(url.origin);
      fwUrl.pathname = "/api/_fw/honeypot";
      fwUrl.searchParams.set("p", url.pathname);
      const res = await stub.fetch(new Request(fwUrl.toString(), { method: "POST", headers: request.headers }));
      const nextRes = new Response(res.body, res);
      applySecurityHeaders(nextRes.headers, { isDev: false, isApi: true, isHttps });
      return nextRes;
    }

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      const id = env.GIGMAILS_DO.idFromName("main");
      const stub = env.GIGMAILS_DO.get(id);
      return stub.fetch(request);
    }

    const res = await env.ASSETS.fetch(request);
    const nextRes = new Response(res.body, res);
    if (url.pathname.startsWith("/assets/")) {
      nextRes.headers.set("Cache-Control", "public, max-age=31536000, immutable");
    } else if (
      url.pathname === "/" ||
      url.pathname.endsWith(".html") ||
      (res.headers.get("Content-Type") || "").includes("text/html")
    ) {
      nextRes.headers.set("Cache-Control", "no-cache");
    }
    applySecurityHeaders(nextRes.headers, { isDev: false, isApi: false, isHttps });
    return nextRes;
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
