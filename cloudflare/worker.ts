// Cloudflare Workers + D1 Edge Entry Point for GM Gigmails
// Deploy with: cd cloudflare && npx wrangler deploy
// Cron Trigger runs daily to hard-delete gigs & associated texts >= 45 days old.

const RETENTION_MS = 45 * 86400 * 1000;
const TRASH_RETENTION_MS = 30 * 86400 * 1000;

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  run(): Promise<{ meta?: { changes?: number } }>;
  all(): Promise<{ results: Record<string, unknown>[] }>;
  first(): Promise<Record<string, unknown> | null>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<unknown[]>;
}

export interface Env {
  DB: D1Database;
  ASSETS: { fetch(request: Request): Promise<Response> };
  GEMINI_API_KEY?: string;
  ADMIN_PASSCODE?: string;
}

export async function run45DayPurge(db: D1Database): Promise<{
  purgedGigs: number;
  purgedTrash: number;
  purgedNotifications: number;
  purgedSessions: number;
}> {
  const now = Date.now();
  const cutoffMs = now - RETENTION_MS;
  const cutoffDate = new Date(cutoffMs).toISOString().slice(0, 10);
  const trashCutoffMs = now - TRASH_RETENTION_MS;

  const r1 = await db
    .prepare("DELETE FROM gigs WHERE created_at <= ? OR (is_sample = 0 AND work_date <= ?)")
    .bind(cutoffMs, cutoffDate)
    .run();

  const r2 = await db
    .prepare("DELETE FROM user_gig_flags WHERE in_trash = 1 AND trashed_at > 0 AND trashed_at <= ?")
    .bind(trashCutoffMs)
    .run();

  const r3 = await db
    .prepare("DELETE FROM notifications WHERE created_at <= ?")
    .bind(cutoffMs)
    .run();

  const r4 = await db
    .prepare("DELETE FROM sessions WHERE expires_at <= ?")
    .bind(now)
    .run();

  await db
    .prepare("UPDATE gigs SET publish_status = 'published', scheduled_at = 0 WHERE publish_status = 'scheduled' AND scheduled_at > 0 AND scheduled_at <= ?")
    .bind(now)
    .run();

  await db
    .prepare("UPDATE user_gig_flags SET snoozed_until = 0, is_read = 0 WHERE snoozed_until > 0 AND snoozed_until <= ?")
    .bind(now)
    .run();

  const stats = {
    purgedGigs: r1.meta?.changes || 0,
    purgedTrash: r2.meta?.changes || 0,
    purgedNotifications: r3.meta?.changes || 0,
    purgedSessions: r4.meta?.changes || 0,
    cutoffDate,
    ranAt: now,
  };

  await db
    .prepare(
      `INSERT INTO system_settings (key, value) VALUES ('last_purge_stats', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    )
    .bind(JSON.stringify(stats))
    .run();

  return stats;
}

export default {
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await run45DayPurge(env.DB);
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/health") {
      const row = await env.DB.prepare(
        "SELECT value FROM system_settings WHERE key = 'last_purge_stats'"
      ).first();
      return Response.json({
        ok: true,
        runtime: "cloudflare-workers-d1",
        retentionDays: 45,
        lastPurge: row?.value ? JSON.parse(String(row.value)) : null,
      });
    }
    return env.ASSETS.fetch(request);
  },
};
