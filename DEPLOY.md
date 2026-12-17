# Deploying GM Gigmails to Cloudflare Workers + SQLite Durable Objects

GM Gigmails runs on two runtimes sharing one Hono core (`server/app.ts`) and synchronous SQLite database core (`server/db.ts`):

- **Local / AI Studio preview (Node):** `server.ts` mounts `createApp()` via `@hono/node-server` + `server/node-db.ts` (`node:sqlite` at `./data/gigmails.db`) and Vite middleware (dev) or `./dist` static serving (prod).
- **Cloudflare Workers (Production):** `cloudflare/worker.ts` serves static SPA assets via `env.ASSETS`, routes `/api/*` to the singleton SQLite-backed Durable Object `GigmailsDO` (`idFromName("main")`), and runs a 5-minute Cron (`*/5 * * * *`) calling `runMaintenance()` to enforce global 3-hour spam cleanup, 30-day disappearing mail retention cleanup, and scheduled/snoozed delivery.

---

## 1. Prerequisites

1. A Cloudflare account (Workers **Free** or Paid plan; SQLite-backed Durable Objects work on the Free plan).
2. Node.js 22+ and npm installed.
3. Authenticate Wrangler:
   ```bash
   npx wrangler login
   ```

## 2. Configure Secrets

Never put secrets inside `wrangler.jsonc` or commit `.env` / `.dev.vars` to git.

Set production secrets on Cloudflare:
```bash
npx wrangler secret put ADMIN_PASSCODE
npx wrangler secret put GEMINI_API_KEY
```

- `ADMIN_PASSCODE`: Optional. Passcode for `jobsimiyu8@gmail.com`. If omitted, the first-run inline admin setup screen lets you claim an admin password on first sign-in.
- `GEMINI_API_KEY`: Optional. Enables `/api/translate` powered by `@google/genai`.
- `GEMINI_MODEL`: Configured in `wrangler.jsonc` under `vars` (defaults to `gemini-2.5-flash`). You can change it in `wrangler.jsonc` or the Cloudflare Dashboard under Workers → Settings → Variables and Secrets.

For local Wrangler testing (`npm run cf:dev`), copy `.dev.vars.example` to `.dev.vars` and fill in your local values.

## 3. Build & Deploy

```bash
npm install
npm run lint
npm run build
npm run cf:deploy
```

Or deploy directly via Wrangler:
```bash
npx vite build && npx wrangler deploy
```

## 4. Verify Deployment

1. Check `/api/health`:
   ```bash
   curl https://<your-worker>.workers.dev/api/health
   ```
   Expected response: `{"ok":true,"retentionDays":30,"lastPurge":...}`.
2. Verify unknown API routes return JSON `404` (never HTML):
   ```bash
   curl -i https://<your-worker>.workers.dev/api/nonexistent
   ```
3. Open your deployed URL in a browser, register or sign in, post a gig, refresh on any view, and confirm scheduled/3h spam/30-day disappearing mail cron logs under Cloudflare Dashboard → Workers → Logs.
4. Confirm Worker Plan (KSh 20 / 12h), Apply Boost (KSh 50 / +10 applies), and Security firewall settings (`SECURITY.md`) work as expected via Admin → Settings.
