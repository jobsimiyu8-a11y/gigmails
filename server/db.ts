import crypto from "node:crypto";
import {
  ADM,
  RETENTION_MS,
  SPAM_RETENTION_MS,
  TODAY,
  TRASH_RETENTION_MS,
  seedGigs,
} from "../src/shared/gigmailsData.ts";

export interface SyncRunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

export interface SyncStatement {
  run(...params: unknown[]): SyncRunResult;
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
}

export interface SyncDatabaseAdapter {
  exec(sql: string): void;
  prepare(sql: string): SyncStatement;
}

let activeDb: SyncDatabaseAdapter | null = null;
let activeTxRunner: (<T>(fn: () => T) => T) | null = null;

export function setDatabase(
  adapter: SyncDatabaseAdapter,
  txRunner?: <T>(fn: () => T) => T
): void {
  activeDb = adapter;
  activeTxRunner = txRunner || null;
}

function getActiveDb(): SyncDatabaseAdapter {
  if (!activeDb) {
    throw new Error("Database adapter has not been initialized.");
  }
  return activeDb;
}

export const db: SyncDatabaseAdapter = {
  exec(sql: string): void {
    getActiveDb().exec(sql);
  },
  prepare(sql: string): SyncStatement {
    return getActiveDb().prepare(sql);
  },
};

export function runTransaction<T>(fn: () => T): T {
  if (activeTxRunner) {
    return activeTxRunner(fn);
  }
  const database = getActiveDb();
  database.exec("BEGIN");
  try {
    const result = fn();
    database.exec("COMMIT");
    return result;
  } catch (err) {
    database.exec("ROLLBACK");
    throw err;
  }
}

export function initSchema(): void {
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      email TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      gender TEXT NOT NULL DEFAULT '',
      salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      is_admin INTEGER NOT NULL DEFAULT 0,
      suspended INTEGER NOT NULL DEFAULT 0,
      sub_plan TEXT NOT NULL DEFAULT 'Worker',
      sub_until INTEGER NOT NULL DEFAULT 0,
      theme TEXT NOT NULL DEFAULT '',
      compact INTEGER NOT NULL DEFAULT 0,
      avail_json TEXT NOT NULL DEFAULT '[1,2,3,4,5]',
      saved_searches_json TEXT NOT NULL DEFAULT '[]',
      loc_filter_json TEXT NOT NULL DEFAULT '{"country":"","county":"","town":"","estate":""}',
      alert_prefs_json TEXT NOT NULL DEFAULT '{"matchEmail":true,"statusEmail":true,"categories":[],"minPay":0}',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_email TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_email) REFERENCES users(email) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS gigs (
      id TEXT PRIMARY KEY,
      owner_email TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'task',
      cat TEXT NOT NULL,
      emp TEXT NOT NULL,
      title TEXT NOT NULL,
      desc TEXT NOT NULL,
      loc TEXT NOT NULL,
      country TEXT NOT NULL,
      county TEXT NOT NULL,
      town TEXT NOT NULL,
      estate TEXT NOT NULL,
      work_date TEXT NOT NULL,
      start_hour INTEGER NOT NULL,
      end_hour INTEGER NOT NULL,
      hrs INTEGER NOT NULL,
      pay INTEGER NOT NULL,
      basis TEXT NOT NULL,
      total INTEGER NOT NULL,
      taken INTEGER NOT NULL DEFAULT 0,
      skills TEXT NOT NULL,
      exp TEXT NOT NULL,
      docs TEXT NOT NULL,
      deadline TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      rating REAL NOT NULL DEFAULT 0,
      terms TEXT NOT NULL,
      contact TEXT NOT NULL DEFAULT '',
      about TEXT NOT NULL,
      expect TEXT NOT NULL,
      vis TEXT NOT NULL DEFAULT 'Public',
      is_sample INTEGER NOT NULL DEFAULT 0,
      cancelled INTEGER NOT NULL DEFAULT 0,
      removed_by_admin INTEGER NOT NULL DEFAULT 0,
      recipient_email TEXT NOT NULL DEFAULT 'gigmails@gigmails.com',
      scheduled_at INTEGER NOT NULL DEFAULT 0,
      publish_status TEXT NOT NULL DEFAULT 'published',
      spam_routed INTEGER NOT NULL DEFAULT 0,
      spam_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_gigs_created_at ON gigs(created_at);
    CREATE INDEX IF NOT EXISTS idx_gigs_work_date ON gigs(work_date);
    CREATE INDEX IF NOT EXISTS idx_gigs_cat ON gigs(cat);

    CREATE TABLE IF NOT EXISTS user_gig_flags (
      user_email TEXT NOT NULL,
      gig_id TEXT NOT NULL,
      starred INTEGER NOT NULL DEFAULT 0,
      snoozed_until INTEGER NOT NULL DEFAULT 0,
      in_trash INTEGER NOT NULL DEFAULT 0,
      trashed_at INTEGER NOT NULL DEFAULT 0,
      in_spam INTEGER NOT NULL DEFAULT 0,
      spam_at INTEGER NOT NULL DEFAULT 0,
      is_read INTEGER NOT NULL DEFAULT 0,
      label TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (user_email, gig_id),
      FOREIGN KEY (user_email) REFERENCES users(email) ON DELETE CASCADE,
      FOREIGN KEY (gig_id) REFERENCES gigs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      gig_id TEXT NOT NULL,
      user_email TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Submitted',
      log_json TEXT NOT NULL DEFAULT '["Submitted"]',
      why TEXT NOT NULL,
      skills TEXT NOT NULL DEFAULT '',
      licence TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (gig_id, user_email),
      FOREIGN KEY (gig_id) REFERENCES gigs(id) ON DELETE CASCADE,
      FOREIGN KEY (user_email) REFERENCES users(email) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      gig_id TEXT NOT NULL,
      user_email TEXT NOT NULL,
      recipient_email TEXT NOT NULL DEFAULT '',
      sender_name TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      display_time TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (gig_id) REFERENCES gigs(id) ON DELETE CASCADE,
      FOREIGN KEY (user_email) REFERENCES users(email) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS drafts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_email TEXT NOT NULL,
      data_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_email) REFERENCES users(email) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_contacts (
      user_email TEXT NOT NULL,
      employer_name TEXT NOT NULL,
      PRIMARY KEY (user_email, employer_name),
      FOREIGN KEY (user_email) REFERENCES users(email) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_email TEXT NOT NULL,
      ref TEXT NOT NULL,
      amt INTEGER NOT NULL,
      note TEXT NOT NULL,
      tx_date TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_email) REFERENCES users(email) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      user_email TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      code TEXT NOT NULL,
      pay_day TEXT NOT NULL,
      status TEXT NOT NULL,
      plan_type TEXT NOT NULL DEFAULT 'worker',
      amount INTEGER NOT NULL DEFAULT 10,
      billing_cycle TEXT NOT NULL DEFAULT '12h',
      until_ts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_email) REFERENCES users(email) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      to_email TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'system',
      subject TEXT NOT NULL DEFAULT '',
      gig_id TEXT NOT NULL DEFAULT '',
      sender_email TEXT NOT NULL DEFAULT 'alerts@gigmails.com',
      text TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS custom_gig_types (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_email TEXT NOT NULL,
      name TEXT NOT NULL,
      super_cat TEXT NOT NULL,
      description TEXT NOT NULL,
      pay INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending review',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_email) REFERENCES users(email) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS verified_employers (
      employer_name TEXT PRIMARY KEY
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS gig_translations (
      gig_id TEXT NOT NULL,
      lang TEXT NOT NULL,
      title TEXT NOT NULL,
      desc TEXT NOT NULL,
      about TEXT NOT NULL,
      expect TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (gig_id, lang),
      FOREIGN KEY (gig_id) REFERENCES gigs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS auth_rate_limits (
      ip TEXT PRIMARY KEY,
      count INTEGER NOT NULL,
      reset_at INTEGER NOT NULL
    );
  `);

  // Safe idempotent column migrations for existing databases
  const alterStmts = [
    "ALTER TABLE gigs ADD COLUMN recipient_email TEXT NOT NULL DEFAULT 'gigmails@gigmails.com'",
    "ALTER TABLE gigs ADD COLUMN scheduled_at INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE gigs ADD COLUMN publish_status TEXT NOT NULL DEFAULT 'published'",
    "ALTER TABLE gigs ADD COLUMN spam_routed INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE messages ADD COLUMN recipient_email TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE messages ADD COLUMN sender_name TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE users ADD COLUMN alert_prefs_json TEXT NOT NULL DEFAULT '{\"matchEmail\":true,\"statusEmail\":true,\"categories\":[],\"minPay\":0}'",
    "ALTER TABLE notifications ADD COLUMN category TEXT NOT NULL DEFAULT 'system'",
    "ALTER TABLE notifications ADD COLUMN subject TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE notifications ADD COLUMN gig_id TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE notifications ADD COLUMN sender_email TEXT NOT NULL DEFAULT 'alerts@gigmails.com'",
    "ALTER TABLE users ADD COLUMN sub_until INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE gigs ADD COLUMN spam_at INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE user_gig_flags ADD COLUMN spam_at INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE payments ADD COLUMN plan_type TEXT NOT NULL DEFAULT 'worker'",
    "ALTER TABLE payments ADD COLUMN amount INTEGER NOT NULL DEFAULT 10",
    "ALTER TABLE payments ADD COLUMN billing_cycle TEXT NOT NULL DEFAULT '12h'",
  ];
  for (const sql of alterStmts) {
    try {
      db.exec(sql);
    } catch {
      // Column already exists
    }
  }
  // Migrate legacy Free / Premium worker / Employer plan labels to Worker
  db.prepare(
    `UPDATE users SET sub_plan = 'Worker' WHERE sub_plan IN ('Free', 'Premium worker', 'Employer', '')`
  ).run();
  db.prepare(
    `UPDATE gigs SET spam_at = created_at WHERE spam_routed = 1 AND spam_at = 0`
  ).run();
  db.prepare(
    `UPDATE user_gig_flags SET spam_at = ? WHERE in_spam = 1 AND spam_at = 0`
  ).run(Date.now());
}

export function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 32).toString("hex");
}

export function verifyPassword(password: string, salt: string, expectedHex: string): boolean {
  const derived = crypto.scryptSync(password, salt, 32);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function seedInitialData(): void {
  const now = Date.now();
  // Ensure system user for sample gigs exists
  const sysEmail = "system@gigmails.com";
  const sysUser = db.prepare("SELECT email FROM users WHERE email = ?").get(sysEmail);
  if (!sysUser) {
    const salt = crypto.randomBytes(16).toString("hex");
    const lockedHash = hashPassword(crypto.randomBytes(32).toString("hex"), salt);
    db.prepare(
      "INSERT INTO users (email, name, gender, salt, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)"
    ).run(sysEmail, "Gigmails Samples", "", salt, lockedHash, now);
  }

  // Ensure admin user record exists (if ADMIN_PASSCODE is set in env, keep synced; otherwise allow first-run claim)
  const adminRow = db.prepare("SELECT email FROM users WHERE email = ?").get(ADM);
  if (!adminRow) {
    const envPass = process.env.ADMIN_PASSCODE?.trim();
    const salt = crypto.randomBytes(16).toString("hex");
    const pwdHash = envPass ? hashPassword(envPass, salt) : "";
    db.prepare(
      "INSERT INTO users (email, name, gender, salt, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)"
    ).run(ADM, "Admin", "", salt, pwdHash, now);
  }

  const countRow = db.prepare("SELECT COUNT(*) as c FROM gigs WHERE is_sample = 1").get() as { c: number };
  if (countRow.c === 0) {
    const samples = seedGigs();
    const insert = db.prepare(`
      INSERT OR IGNORE INTO gigs (
        id, owner_email, kind, cat, emp, title, desc, loc, country, county, town, estate,
        work_date, start_hour, end_hour, hrs, pay, basis, total, taken, skills, exp, docs,
        deadline, verified, rating, terms, contact, about, expect, vis, is_sample, cancelled,
        removed_by_admin, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, ?)
    `);
    runTransaction(() => {
      for (const g of samples) {
        insert.run(
          g.id,
          sysEmail,
          g.kind || "task",
          g.cat,
          g.emp,
          g.title,
          g.desc,
          g.loc,
          g.country,
          g.county,
          g.town,
          g.estate,
          g.date,
          g.st,
          g.en,
          g.hrs,
          g.pay,
          g.basis,
          g.total,
          g.taken,
          g.skills,
          g.exp,
          g.docs,
          g.deadline,
          g.verified ? 1 : 0,
          g.rating,
          g.terms,
          g.contact,
          g.about,
          g.expect,
          "Public",
          now
        );
      }
    });
  }

  // Idempotently seed non-gig spam samples once (globally cleaned up after 3 hours)
  const spamSeeded = db
    .prepare("SELECT value FROM system_settings WHERE key = 'spam_samples_seeded'")
    .get();
  if (!spamSeeded) {
    const insertSpam = db.prepare(`
      INSERT OR IGNORE INTO gigs (
        id, owner_email, kind, cat, emp, title, desc, loc, country, county, town, estate,
        work_date, start_hour, end_hour, hrs, pay, basis, total, taken, skills, exp, docs,
        deadline, verified, rating, terms, contact, about, expect, vis, is_sample, cancelled,
        removed_by_admin, recipient_email, scheduled_at, publish_status, spam_routed, spam_at, created_at
      ) VALUES (?, ?, 'task', 'Other Gigs', ?, ?, ?, 'Online', 'Kenya', 'Nairobi', 'Nairobi CBD', 'Central', ?, 9, 1, 1, 0, 'fixed assignment', 1, 0, 'None', 'None', 'None', ?, 0, 0, 'Filtered as non-gig spam', '', ?, ?, 'Public', 1, 0, 0, 'gigmails@gigmails.com', 0, 'published', 1, ?, ?)
    `);
    insertSpam.run(
      "SPAM-1001",
      sysEmail,
      "Promo Digest",
      "Win a free smartphone giveaway — click to claim your prize!",
      "Promotional newsletter unrelated to gigs or jobs. Automatically routed to Spam.",
      TODAY,
      TODAY,
      "This message was not gig or job related and was routed automatically to Spam.",
      "Non-gig content stays out of the Gigmails Inbox.",
      now,
      now
    );
    insertSpam.run(
      "SPAM-1002",
      sysEmail,
      "Social Chatter Weekly",
      "Weekend gossip digest and crypto giveaway updates",
      "Off-topic non-gig message filtered out of Gigmails Inbox.",
      TODAY,
      TODAY,
      "Gigmails is strictly for gigs and jobs. Unrelated messages go straight to Spam.",
      "Spam messages are cleaned globally within 3 hours.",
      now,
      now
    );
    db.prepare(
      `INSERT INTO system_settings (key, value) VALUES ('spam_samples_seeded', '1')
       ON CONFLICT(key) DO UPDATE SET value = '1'`
    ).run();
  }
}

export function processScheduledAndSnoozed(): { delivered: number; unsnoozed: number } {
  const now = Date.now();
  const dueScheduled = db
    .prepare(
      `SELECT id, owner_email, title FROM gigs
       WHERE publish_status = 'scheduled' AND scheduled_at > 0 AND scheduled_at <= ?`
    )
    .all(now) as { id: string; owner_email: string; title: string }[];

  if (dueScheduled.length > 0) {
    runTransaction(() => {
      const upd = db.prepare(
        `UPDATE gigs SET publish_status = 'published', scheduled_at = 0 WHERE id = ?`
      );
      const notify = db.prepare(
        `INSERT INTO notifications (to_email, category, subject, gig_id, sender_email, text, is_read, created_at)
         VALUES (?, 'status_change', ?, ?, 'alerts@gigmails.com', ?, 0, ?)`
      );
      for (const g of dueScheduled) {
        upd.run(g.id);
        notify.run(
          g.owner_email,
          `Scheduled Gig Delivered: ${g.title}`,
          g.id,
          `Scheduled gig "${g.title}" has been sent to gigmails@gigmails.com Inbox.`,
          now
        );
      }
    });
  }

  // Wake up expired snoozed items back into Inbox as unread (Gmail unsnooze mechanic)
  const unsnoozeRes = db
    .prepare(
      `UPDATE user_gig_flags
       SET snoozed_until = 0, is_read = 0
       WHERE snoozed_until > 0 AND snoozed_until <= ?`
    )
    .run(now);

  return {
    delivered: dueScheduled.length,
    unsnoozed: Number(unsnoozeRes.changes),
  };
}

export interface PurgeSummary {
  purgedGigs: number;
  purgedSpam: number;
  purgedDrafts: number;
  purgedMessages: number;
  purgedTrashFlags: number;
  purgedNotifications: number;
  purgedSessions: number;
  cutoffDate: string;
  ranAt: number;
}

let lastPurgeAt = 0;

/**
 * Global storage enforcement for Cloudflare Free Tier (D1/SQLite):
 * 1. Globally removes Spam messages within 3 hours.
 * 2. Hard-deletes Inbox, Outbox, Drafts, Trash, Messages, Applications, and Notifications after 45 days.
 * 3. Vacuums SQLite whenever records are deleted to reclaim disk space.
 */
export function purgeExpiredGigs(force = false): PurgeSummary {
  const now = Date.now();
  if (!force && now - lastPurgeAt < 60_000) {
    const cutoffDate = new Date(now - RETENTION_MS).toISOString().slice(0, 10);
    return {
      purgedGigs: 0,
      purgedSpam: 0,
      purgedDrafts: 0,
      purgedMessages: 0,
      purgedTrashFlags: 0,
      purgedNotifications: 0,
      purgedSessions: 0,
      cutoffDate,
      ranAt: lastPurgeAt,
    };
  }
  lastPurgeAt = now;

  const spamCutoffMs = now - SPAM_RETENTION_MS; // 3 hours ago
  const cutoffMs = now - RETENTION_MS; // 45 days ago
  const cutoffDate = new Date(cutoffMs).toISOString().slice(0, 10);
  const trashCutoffMs = now - TRASH_RETENTION_MS; // 45 days ago

  // 1. Global 3-hour spam cleanup
  const delSpamGigs = db
    .prepare(
      `DELETE FROM gigs WHERE spam_routed = 1 AND COALESCE(NULLIF(spam_at, 0), created_at) <= ?`
    )
    .run(spamCutoffMs);
  const delSpamFlags = db
    .prepare(
      `UPDATE user_gig_flags SET in_spam = 0, spam_at = 0, in_trash = 2
       WHERE in_spam = 1 AND spam_at > 0 AND spam_at <= ?`
    )
    .run(spamCutoffMs);
  const purgedSpam = Number(delSpamGigs.changes) + Number(delSpamFlags.changes);

  // 2. 45-day cleanup across Inbox, Outbox, Drafts, Trash, Messages, Applications & Notifications
  const delGigs = db
    .prepare(
      `DELETE FROM gigs WHERE created_at <= ? OR (is_sample = 0 AND work_date <= ?)`
    )
    .run(cutoffMs, cutoffDate);

  const delDrafts = db
    .prepare(`DELETE FROM drafts WHERE updated_at <= ?`)
    .run(cutoffMs);

  const delMessages = db
    .prepare(`DELETE FROM messages WHERE created_at <= ?`)
    .run(cutoffMs);

  const delApps = db
    .prepare(`DELETE FROM applications WHERE updated_at <= ? AND created_at <= ?`)
    .run(cutoffMs, cutoffMs);

  const delTrash = db
    .prepare(
      `DELETE FROM user_gig_flags WHERE in_trash = 1 AND trashed_at > 0 AND trashed_at <= ?`
    )
    .run(trashCutoffMs);

  const delNotifs = db
    .prepare(`DELETE FROM notifications WHERE created_at <= ?`)
    .run(cutoffMs);

  const delSessions = db
    .prepare(`DELETE FROM sessions WHERE expires_at <= ?`)
    .run(now);

  const totalRemoved =
    purgedSpam +
    Number(delGigs.changes) +
    Number(delDrafts.changes) +
    Number(delMessages.changes) +
    Number(delApps.changes) +
    Number(delTrash.changes) +
    Number(delNotifs.changes) +
    Number(delSessions.changes);

  // Physically reclaim database storage space when records were deleted
  if (totalRemoved > 0) {
    db.exec("VACUUM;");
  }

  const summary: PurgeSummary = {
    purgedGigs: Number(delGigs.changes),
    purgedSpam,
    purgedDrafts: Number(delDrafts.changes),
    purgedMessages: Number(delMessages.changes),
    purgedTrashFlags: Number(delTrash.changes),
    purgedNotifications: Number(delNotifs.changes),
    purgedSessions: Number(delSessions.changes),
    cutoffDate,
    ranAt: now,
  };

  // Persist last cleanup metadata
  db.prepare(
    `INSERT INTO system_settings (key, value) VALUES ('last_purge_stats', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(JSON.stringify(summary));

  if (totalRemoved > 0) {
    console.log(
      `[GigMails Cleanup] Spam(3h): ${purgedSpam}, Gigs(45d): ${delGigs.changes}, Drafts: ${delDrafts.changes}, Msgs: ${delMessages.changes}, Trash: ${delTrash.changes}`
    );
  }

  return summary;
}
