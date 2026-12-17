import "dotenv/config";
import "./server/node-db.ts";
import { createServer } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getRequestListener } from "@hono/node-server";
import {
  getNextAlarmTimestamp,
  initSchema,
  processScheduledAndSnoozed,
  purgeExpiredGigs,
  seedInitialData,
  type AppEnv,
} from "./server/db.ts";
import {
  createApp,
  notifyMatchingUsersForGig,
  processNotificationJobs,
  type RealtimeHooks,
} from "./server/app.ts";

import {
  applySecurityHeaders,
  isScannerPath,
} from "./server/security.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const getEnv = (): AppEnv => ({
  ADMIN_PASSCODE: process.env.ADMIN_PASSCODE,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  GEMINI_MODEL: process.env.GEMINI_MODEL,
});

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function serveDistAsset(
  distDir: string,
  reqUrl: string
): { filePath: string; contentType: string; cacheControl: string } | null {
  let pathname = "/";
  try {
    pathname = decodeURIComponent(new URL(reqUrl, "http://localhost").pathname);
  } catch {
    pathname = "/";
  }
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const resolved = path.resolve(distDir, rel);
  if (!resolved.startsWith(distDir + path.sep) && resolved !== path.join(distDir, "index.html")) {
    return null;
  }
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
    const ext = path.extname(resolved).toLowerCase();
    const isHashedAsset = pathname.startsWith("/assets/");
    return {
      filePath: resolved,
      contentType: MIME_TYPES[ext] || "application/octet-stream",
      cacheControl:
        ext === ".html"
          ? "no-cache"
          : isHashedAsset
          ? "public, max-age=31536000, immutable"
          : "public, max-age=300",
    };
  }
  const indexHtml = path.join(distDir, "index.html");
  if (fs.existsSync(indexHtml)) {
    return {
      filePath: indexHtml,
      contentType: "text/html; charset=utf-8",
      cacheControl: "no-cache",
    };
  }
  return null;
}

async function start() {
  initSchema();
  await seedInitialData(getEnv);
  purgeExpiredGigs(true);

  let alarmTimer: ReturnType<typeof setTimeout> | null = null;
  const hooks: RealtimeHooks = {
    wsSupported: false,
    scheduleAlarm: (ts) => {
      if (ts && ts > 0) scheduleNodeAlarm(ts);
    },
  };

  function runNodeAlarmCycle() {
    try {
      const { deliveredGigs } = processScheduledAndSnoozed();
      for (const g of deliveredGigs) {
        if (!g.spam_routed) {
          notifyMatchingUsersForGig({ ...g, publish_status: "published" }, hooks);
        }
      }
      processNotificationJobs(10, hooks);
    } catch (err) {
      console.error("Node alarm cycle error:", err);
    }
    const next = getNextAlarmTimestamp();
    if (next) scheduleNodeAlarm(next);
  }

  function scheduleNodeAlarm(ts: number) {
    if (alarmTimer) {
      clearTimeout(alarmTimer);
      alarmTimer = null;
    }
    const delay = Math.min(2_147_483_647, Math.max(50, ts - Date.now()));
    alarmTimer = setTimeout(() => {
      alarmTimer = null;
      runNodeAlarmCycle();
    }, delay);
    alarmTimer.unref();
  }

  runNodeAlarmCycle();

  const purgeTimer = setInterval(() => {
    try {
      purgeExpiredGigs(true);
      runNodeAlarmCycle();
    } catch (err) {
      console.error("Scheduled 3h spam / 30-day purge error:", err);
    }
  }, 5 * 60 * 1000);
  purgeTimer.unref();

  const app = createApp(getEnv, hooks);
  const honoListener = getRequestListener(app.fetch);
  const PORT = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === "production";

  let viteMiddlewares:
    | ((
        req: import("node:http").IncomingMessage,
        res: import("node:http").ServerResponse,
        next?: () => void
      ) => void)
    | null = null;
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    viteMiddlewares = vite.middlewares;
  }

  const distDir = path.resolve(__dirname, "dist");

  const httpServer = createServer((req, res) => {
    const rawUrl = req.url || "/";
    const pathname = rawUrl.split("?")[0];
    const isHttps = req.headers["x-forwarded-proto"] === "https";

    if (isScannerPath(pathname)) {
      const targetUrl = `/api/_fw/honeypot?p=${encodeURIComponent(pathname)}`;
      req.url = targetUrl;
      void honoListener(req, res);
      return;
    }

    if (pathname === "/api" || pathname.startsWith("/api/")) {
      void honoListener(req, res);
      return;
    }

    const headerTarget = {
      set: (k: string, v: string) => res.setHeader(k, v),
      has: (k: string) => res.hasHeader(k),
    };
    applySecurityHeaders(headerTarget, { isDev: !isProd, isApi: false, isHttps });

    if (viteMiddlewares) {
      viteMiddlewares(req, res);
      return;
    }

    const asset = serveDistAsset(distDir, rawUrl);
    if (!asset) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end("Not found");
      return;
    }
    res.statusCode = 200;
    res.setHeader("Content-Type", asset.contentType);
    res.setHeader("Cache-Control", asset.cacheControl);
    fs.createReadStream(asset.filePath).pipe(res);
  });

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`GM Gigmails server running on http://0.0.0.0:${PORT}`);
  });
}

start().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
