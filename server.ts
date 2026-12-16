import "dotenv/config";
import "./server/node-db.ts";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  initSchema,
  processScheduledAndSnoozed,
  purgeExpiredGigs,
  seedInitialData,
} from "./server/db.ts";
import { createApp } from "./server/app.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

initSchema();
seedInitialData();
purgeExpiredGigs(true);
processScheduledAndSnoozed();

const purgeTimer = setInterval(() => {
  try {
    purgeExpiredGigs(true);
  } catch (err) {
    console.error("Scheduled 3h spam / 45-day purge error:", err);
  }
}, 5 * 60 * 1000);
purgeTimer.unref();

const app = createApp();

// ================= VITE / STATIC SERVING =================
async function start() {
  const PORT = Number(process.env.PORT) || 3000;
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.resolve(distDir, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`GM Gigmails server running on http://0.0.0.0:${PORT}`);
  });
}

start().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
