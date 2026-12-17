import {
  ADM,
  APPLY_BASE_LIMIT,
  APPLY_BOOST_EXTRA,
  APPLY_BOOST_PRICE,
  APPLY_WINDOW_HOURS,
  RETENTION_MS,
  SPAM_RETENTION_MS,
  TRASH_RETENTION_MS,
  WORKER_PLAN_PRICE,
  getToday,
  seedGigs,
} from "../src/shared/gigmailsData.ts";

export interface AppEnv {
  ADMIN_PASSCODE?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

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
  supportsVacuum?: boolean;
}

let activeDb: SyncDatabaseAdapter | null = null;
let activeTxRunner: (<T>(fn: () => T) => T) | null = null;

// ================= SHORT-TTL IN-MEMORY CACHES =================
export interface CachedSessionUser {
  email: string;
  name: string;
  gender: string;
  admin: boolean;
  expiresAt: number;
  cachedAt: number;
}

const CACHE_TTL_MS = 30_000;
const SESSION_CACHE_TTL_MS = 15_000;

const sessionCache = new Map<string, CachedSessionUser>();
let paynumCache: { value: string; cachedAt: number } | null = null;
let verifiedEmployersCache: { value: string[]; cachedAt: number } | null = null;
let approvedTypesCache: { value: { n: string; ds: string; sc: string }[]; cachedAt: number } | null = null;
let removedGigIdsCache: { value: string[]; cachedAt: number } | null = null;
let applySettingsCache: {
  value: { windowHours: number; baseLimit: number; boostPrice: number; boostExtra: number };
  cachedAt: number;
} | null = null;
const unreadNotifCache = new Map<string, { count: number; cachedAt: number }>();

export function clearAllCaches(): void {
  sessionCache.clear();
  paynumCache = null;
  verifiedEmployersCache = null;
  approvedTypesCache = null;
  removedGigIdsCache = null;
  applySettingsCache = null;
  unreadNotifCache.clear();
}

export function getCachedSession(tokenHash: string, now = Date.now()): CachedSessionUser | null {
  const entry = sessionCache.get(tokenHash);
  if (!entry) return null;
  if (entry.expiresAt <= now || now - entry.cachedAt > SESSION_CACHE_TTL_MS) {
    sessionCache.delete(tokenHash);
    return null;
  }
  return entry;
}

export function setCachedSession(tokenHash: string, user: Omit<CachedSessionUser, "cachedAt">): void {
  if (sessionCache.size > 500) {
    sessionCache.clear();
  }
  sessionCache.set(tokenHash, { ...user, cachedAt: Date.now() });
}

export function invalidateSessionByToken(tokenHash: string): void {
  sessionCache.delete(tokenHash);
}

export function invalidateSessionsByEmail(email: string): void {
  for (const [k, v] of sessionCache.entries()) {
    if (v.email === email) {
      sessionCache.delete(k);
    }
  }
}

export function revokeUserSessions(email: string): void {
  db.prepare("DELETE FROM sessions WHERE user_email = ?").run(email);
  db.prepare("DELETE FROM ws_tickets WHERE user_email = ?").run(email);
  invalidateSessionsByEmail(email);
}

export function invalidatePaynumCache(): void {
  paynumCache = null;
}

export function invalidateVerifiedEmployersCache(): void {
  verifiedEmployersCache = null;
}

export function invalidateApprovedTypesCache(): void {
  approvedTypesCache = null;
}

export function invalidateRemovedGigIdsCache(): void {
  removedGigIdsCache = null;
}

export function invalidateApplySettingsCache(): void {
  applySettingsCache = null;
}

export function invalidateUnreadCountCache(email?: string): void {
  if (email) {
    unreadNotifCache.delete(email);
  } else {
    unreadNotifCache.clear();
  }
}

export function getPaynumCached(): string {
  const now = Date.now();
  if (paynumCache && now - paynumCache.cachedAt < CACHE_TTL_MS) {
    return paynumCache.value;
  }
  const row = db
    .prepare("SELECT value FROM system_settings WHERE key = 'paynum'")
    .get() as { value: string } | undefined;
  const value = row?.value || "";
  paynumCache = { value, cachedAt: now };
  return value;
}

export function getApplySettingsCached(): {
  windowHours: number;
  baseLimit: number;
  boostPrice: number;
  boostExtra: number;
} {
  const now = Date.now();
  if (applySettingsCache && now - applySettingsCache.cachedAt < CACHE_TTL_MS) {
    return applySettingsCache.value;
  }
  const rows = db
    .prepare(
      "SELECT key, value FROM system_settings WHERE key IN ('apply_window_hours', 'apply_base_limit', 'apply_boost_price', 'apply_boost_extra')"
    )
    .all() as { key: string; value: string }[];
  const map = new Map(rows.map((r) => [r.key, Number(r.value)]));
  const clamp = (val: number | undefined, fallback: number, min: number, max: number) =>
    typeof val === "number" && Number.isFinite(val) && val >= min && val <= max
      ? Math.round(val)
      : fallback;

  const value = {
    windowHours: clamp(map.get("apply_window_hours"), APPLY_WINDOW_HOURS, 1, 168),
    baseLimit: clamp(map.get("apply_base_limit"), APPLY_BASE_LIMIT, 1, 100),
    boostPrice: clamp(map.get("apply_boost_price"), APPLY_BOOST_PRICE, 1, 10000),
    boostExtra: clamp(map.get("apply_boost_extra"), APPLY_BOOST_EXTRA, 1, 200),
  };
  applySettingsCache = { value, cachedAt: now };
  return value;
}

export interface ApplyQuotaInfo {
  used: number;
  baseLimit: number;
  boostExtra: number;
  limit: number;
  remaining: number;
  resetsAt: number;
  windowHours: number;
  boostPrice: number;
  boostExtraPerPack: number;
  unlimited: boolean;
}

export function getUserApplyQuota(
  email: string,
  isAdmin = false,
  now = Date.now()
): ApplyQuotaInfo {
  const cfg = getApplySettingsCached();
  const windowMs = cfg.windowHours * 3600_000;
  const since = now - windowMs;

  const appStats = db
    .prepare(
      "SELECT COUNT(*) as c, MIN(created_at) as oldest FROM applications WHERE user_email = ? AND created_at >= ?"
    )
    .get(email, since) as { c: number; oldest: number | null } | undefined;

  const used = Number(appStats?.c || 0);
  const oldest = appStats?.oldest ? Number(appStats.oldest) : now;
  const resetsAt = used > 0 ? oldest + windowMs : now + windowMs;

  const boostRow = db
    .prepare(
      "SELECT COALESCE(SUM(extra_limit), 0) as total_extra FROM apply_boosts WHERE user_email = ? AND expires_at > ?"
    )
    .get(email, now) as { total_extra: number } | undefined;
  const boostExtra = Number(boostRow?.total_extra || 0);
  const limit = cfg.baseLimit + boostExtra;

  return {
    used,
    baseLimit: cfg.baseLimit,
    boostExtra,
    limit,
    remaining: isAdmin ? 9999 : Math.max(0, limit - used),
    resetsAt,
    windowHours: cfg.windowHours,
    boostPrice: cfg.boostPrice,
    boostExtraPerPack: cfg.boostExtra,
    unlimited: isAdmin,
  };
}

export function getVerifiedEmployersCached(): string[] {
  const now = Date.now();
  if (verifiedEmployersCache && now - verifiedEmployersCache.cachedAt < CACHE_TTL_MS) {
    return verifiedEmployersCache.value;
  }
  const rows = db.prepare("SELECT employer_name FROM verified_employers").all() as {
    employer_name: string;
  }[];
  const value = rows.map((r) => r.employer_name);
  verifiedEmployersCache = { value, cachedAt: now };
  return value;
}

export function getApprovedCustomTypesCached(): { n: string; ds: string; sc: string }[] {
  const now = Date.now();
  if (approvedTypesCache && now - approvedTypesCache.cachedAt < CACHE_TTL_MS) {
    return approvedTypesCache.value;
  }
  const rows = db
    .prepare(
      "SELECT name, description, super_cat FROM custom_gig_types WHERE status = 'Approved' ORDER BY created_at ASC"
    )
    .all() as { name: string; description: string; super_cat: string }[];
  const value = rows.map((t) => ({ n: t.name, ds: t.description, sc: t.super_cat }));
  approvedTypesCache = { value, cachedAt: now };
  return value;
}

export function getRemovedGigIdsCached(): string[] {
  const now = Date.now();
  if (removedGigIdsCache && now - removedGigIdsCache.cachedAt < CACHE_TTL_MS) {
    return removedGigIdsCache.value;
  }
  const rows = db
    .prepare("SELECT id FROM gigs WHERE removed_by_admin = 1")
    .all() as { id: string }[];
  const value = rows.map((r) => r.id);
  removedGigIdsCache = { value, cachedAt: now };
  return value;
}

export function getUnreadNotificationCountCached(email: string): number {
  const now = Date.now();
  const entry = unreadNotifCache.get(email);
  if (entry && now - entry.cachedAt < 20_000) {
    return entry.count;
  }
  const row = db
    .prepare("SELECT COUNT(*) as c FROM notifications WHERE to_email = ? AND is_read = 0")
    .get(email) as { c: number } | undefined;
  const count = Number(row?.c || 0);
  if (unreadNotifCache.size > 500) {
    unreadNotifCache.clear();
  }
  unreadNotifCache.set(email, { count, cachedAt: now });
  return count;
}

// ================= FIREWALL & RATE LIMIT HELPERS =================
export interface BlockedIpInfo {
  ip: string;
  reason: string;
  strikes: number;
  blockedUntil: number;
  manual: boolean;
  lastPath: string;
  updatedAt: number;
}

export function getActiveIpBlock(ip: string, now = Date.now()): BlockedIpInfo | null {
  if (!ip || ip === "unknown") return null;
  const row = db
    .prepare(
      "SELECT ip, reason, strikes, blocked_until, manual, last_path, updated_at FROM blocked_ips WHERE ip = ?"
    )
    .get(ip) as
    | {
        ip: string;
        reason: string;
        strikes: number;
        blocked_until: number;
        manual: number;
        last_path: string;
        updated_at: number;
      }
    | undefined;
  if (!row) return null;
  const isManual = Number(row.manual) === 1;
  const blockedUntil = Number(row.blocked_until || 0);
  if (!isManual && blockedUntil <= now) {
    return null;
  }
  return {
    ip: row.ip,
    reason: row.reason,
    strikes: Number(row.strikes || 1),
    blockedUntil,
    manual: isManual,
    lastPath: row.last_path || "",
    updatedAt: Number(row.updated_at || now),
  };
}

export function recordIpStrike(
  ip: string,
  reason: string,
  path: string,
  immediateBlock = false,
  now = Date.now()
): { blocked: boolean; blockedUntil: number; strikes: number } {
  if (!ip || ip === "unknown") {
    return { blocked: false, blockedUntil: 0, strikes: 0 };
  }
  const existing = db
    .prepare("SELECT strikes, blocked_until, manual FROM blocked_ips WHERE ip = ?")
    .get(ip) as { strikes: number; blocked_until: number; manual: number } | undefined;
  const prevStrikes = existing ? Number(existing.strikes || 0) : 0;
  const strikes = prevStrikes + 1;
  const isManual = existing ? Number(existing.manual) === 1 : false;

  // Exponential backoff: 1st block 5m -> 15m -> 1h -> 6h -> 24h max
  let blockedUntil = existing ? Number(existing.blocked_until || 0) : 0;
  if (immediateBlock || strikes >= 3) {
    const expStep = Math.max(0, immediateBlock ? strikes - 1 : strikes - 3);
    const durations = [5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 3600_000, 24 * 3600_000];
    const dur = durations[Math.min(expStep, durations.length - 1)];
    blockedUntil = Math.max(blockedUntil, now + dur);
  }

  db.prepare(
    `INSERT INTO blocked_ips (ip, reason, strikes, blocked_until, manual, last_path, created_at, updated_at)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?)
     ON CONFLICT(ip) DO UPDATE SET
       reason = excluded.reason,
       strikes = excluded.strikes,
       blocked_until = MAX(blocked_ips.blocked_until, excluded.blocked_until),
       last_path = excluded.last_path,
       updated_at = excluded.updated_at`
  ).run(ip, reason.slice(0, 180), strikes, blockedUntil, path.slice(0, 160), now, now);

  return {
    blocked: isManual || blockedUntil > now,
    blockedUntil,
    strikes,
  };
}

export function consumeRateLimit(
  bucketKey: string,
  maxRequests: number,
  windowMs: number,
  now = Date.now()
): { allowed: boolean; count: number; remaining: number; resetAt: number } {
  const row = db
    .prepare("SELECT count, reset_at FROM rate_limits WHERE bucket_key = ?")
    .get(bucketKey) as { count: number; reset_at: number } | undefined;

  if (!row || Number(row.reset_at) <= now) {
    const resetAt = now + windowMs;
    db.prepare(
      `INSERT INTO rate_limits (bucket_key, count, reset_at)
       VALUES (?, 1, ?)
       ON CONFLICT(bucket_key) DO UPDATE SET count = 1, reset_at = excluded.reset_at`
    ).run(bucketKey, resetAt);
    return {
      allowed: true,
      count: 1,
      remaining: Math.max(0, maxRequests - 1),
      resetAt,
    };
  }

  const nextCount = Number(row.count) + 1;
  db.prepare("UPDATE rate_limits SET count = ? WHERE bucket_key = ?").run(
    nextCount,
    bucketKey
  );
  const resetAt = Number(row.reset_at);
  return {
    allowed: nextCount <= maxRequests,
    count: nextCount,
    remaining: Math.max(0, maxRequests - nextCount),
    resetAt,
  };
}

export function setDatabase(
  adapter: SyncDatabaseAdapter,
  txRunner?: <T>(fn: () => T) => T
): void {
  if (activeDb !== adapter) {
    clearAllCaches();
  }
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
  get supportsVacuum(): boolean {
    return Boolean(getActiveDb().supportsVacuum);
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

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(clean)) {
    return new Uint8Array(0);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function randomHex(byteLen = 16): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = a.length ^ b.length;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0;
}

const PBKDF2_ITERATIONS = 100_000;

async function derivePbkdf2(
  password: string,
  saltHex: string,
  iterations: number
): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: enc.encode(saltHex),
      iterations,
    },
    keyMaterial,
    256
  );
  return new Uint8Array(bits);
}

export async function hashPassword(password: string, saltHex: string): Promise<string> {
  const derived = await derivePbkdf2(password, saltHex, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${saltHex}$${bytesToHex(derived)}`;
}

export async function verifyPassword(
  password: string,
  salt: string,
  storedHash: string
): Promise<{ valid: boolean; needsRehash: boolean }> {
  if (!storedHash) {
    return { valid: false, needsRehash: false };
  }

  if (storedHash.startsWith("pbkdf2$")) {
    const parts = storedHash.split("$");
    if (parts.length !== 4) return { valid: false, needsRehash: false };
    const iterations = Number(parts[1]);
    const embeddedSalt = parts[2];
    const expectedHex = parts[3];
    if (!Number.isFinite(iterations) || iterations < 10_000 || !embeddedSalt || !expectedHex) {
      return { valid: false, needsRehash: false };
    }
    const derived = await derivePbkdf2(password, embeddedSalt, iterations);
    const expectedBytes = hexToBytes(expectedHex);
    const valid =
      derived.length > 0 &&
      derived.length === expectedBytes.length &&
      constantTimeEqualBytes(derived, expectedBytes);
    return { valid, needsRehash: false };
  }

  // Legacy Node scrypt hash fallback for existing preview SQLite databases
  try {
    const nodeCrypto = await import("node:crypto");
    const derived = nodeCrypto.scryptSync(password, salt, 32);
    const expectedBytes = hexToBytes(storedHash);
    const derivedBytes = new Uint8Array(derived);
    const valid =
      expectedBytes.length > 0 &&
      derivedBytes.length === expectedBytes.length &&
      constantTimeEqualBytes(derivedBytes, expectedBytes);
    return { valid, needsRehash: valid };
  } catch {
    return { valid: false, needsRehash: false };
  }
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token)
  );
  return bytesToHex(new Uint8Array(digest));
}

export function deleteGigCascade(gigId: string): boolean {
  db.prepare("DELETE FROM user_gig_flags WHERE gig_id = ?").run(gigId);
  db.prepare("DELETE FROM applications WHERE gig_id = ?").run(gigId);
  db.prepare("DELETE FROM messages WHERE gig_id = ?").run(gigId);
  db.prepare("DELETE FROM gig_translations WHERE gig_id = ?").run(gigId);
  const deleted = db.prepare("DELETE FROM gigs WHERE id = ? RETURNING id").all(gigId);
  if (deleted.length > 0) {
    invalidateRemovedGigIdsCache();
    return true;
  }
  return false;
}

export function initSchema(): void {
  try {
    db.exec("PRAGMA foreign_keys = ON;");
  } catch {
    // Cloudflare Durable Object storage may ignore PRAGMA inside active/implicit transactions
  }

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
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS user_gig_flags (
      user_email TEXT NOT NULL,
      gig_id TEXT NOT NULL,
      starred INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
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
      created_at INTEGER NOT NULL DEFAULT 0,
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
      amount INTEGER NOT NULL DEFAULT ${WORKER_PLAN_PRICE},
      billing_cycle TEXT NOT NULL DEFAULT '12h',
      until_ts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_email) REFERENCES users(email) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS apply_boosts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_email TEXT NOT NULL,
      payment_id TEXT NOT NULL,
      extra_limit INTEGER NOT NULL DEFAULT ${APPLY_BOOST_EXTRA},
      window_start INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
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

    CREATE TABLE IF NOT EXISTS rate_limits (
      bucket_key TEXT PRIMARY KEY,
      count INTEGER NOT NULL,
      reset_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS login_attempts (
      attempt_key TEXT PRIMARY KEY,
      failures INTEGER NOT NULL DEFAULT 0,
      locked_until INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS blocked_ips (
      ip TEXT PRIMARY KEY,
      reason TEXT NOT NULL DEFAULT '',
      strikes INTEGER NOT NULL DEFAULT 1,
      blocked_until INTEGER NOT NULL DEFAULT 0,
      manual INTEGER NOT NULL DEFAULT 0,
      last_path TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ws_tickets (
      ticket_hash TEXT PRIMARY KEY,
      user_email TEXT NOT NULL,
      is_admin INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      gig_id TEXT NOT NULL,
      last_email TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_gigs_created_at ON gigs(created_at);
    CREATE INDEX IF NOT EXISTS idx_gigs_work_date ON gigs(work_date);
    CREATE INDEX IF NOT EXISTS idx_gigs_cat ON gigs(cat);
    CREATE INDEX IF NOT EXISTS idx_gigs_owner_email ON gigs(owner_email);
    CREATE INDEX IF NOT EXISTS idx_gigs_status_spam ON gigs(publish_status, spam_routed, removed_by_admin);
    CREATE INDEX IF NOT EXISTS idx_gigs_pub_spam_date ON gigs(publish_status, spam_routed, work_date);
    CREATE INDEX IF NOT EXISTS idx_sessions_user_email ON sessions(user_email);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_flags_user_email ON user_gig_flags(user_email);
    CREATE INDEX IF NOT EXISTS idx_flags_snooze ON user_gig_flags(snoozed_until);
    CREATE INDEX IF NOT EXISTS idx_apps_user_email ON applications(user_email);
    CREATE INDEX IF NOT EXISTS idx_apps_gig_id ON applications(gig_id);
    CREATE INDEX IF NOT EXISTS idx_apps_user_gig ON applications(user_email, gig_id);
    CREATE INDEX IF NOT EXISTS idx_apps_created_at ON applications(user_email, created_at);
    CREATE INDEX IF NOT EXISTS idx_apps_updated_at ON applications(updated_at);
    CREATE INDEX IF NOT EXISTS idx_msgs_gig_created ON messages(gig_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_msgs_recipient ON messages(recipient_email);
    CREATE INDEX IF NOT EXISTS idx_msgs_created_at ON messages(created_at);
    CREATE INDEX IF NOT EXISTS idx_notifs_to_created ON notifications(to_email, created_at);
    CREATE INDEX IF NOT EXISTS idx_notifs_to_read ON notifications(to_email, is_read);
    CREATE INDEX IF NOT EXISTS idx_payments_user ON payments(user_email, created_at);
    CREATE INDEX IF NOT EXISTS idx_payments_user_status ON payments(user_email, status);
    CREATE INDEX IF NOT EXISTS idx_payments_code ON payments(code);
    CREATE INDEX IF NOT EXISTS idx_apply_boosts_user ON apply_boosts(user_email, expires_at);
    CREATE INDEX IF NOT EXISTS idx_ws_tickets_exp ON ws_tickets(expires_at);
    CREATE INDEX IF NOT EXISTS idx_blocked_ips_until ON blocked_ips(blocked_until);
    CREATE INDEX IF NOT EXISTS idx_rate_limits_reset ON rate_limits(reset_at);
  `);

  const schemaVer = db
    .prepare("SELECT value FROM system_settings WHERE key = 'schema_version'")
    .get() as { value: string } | undefined;

  if (schemaVer?.value !== "4") {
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
      "ALTER TABLE user_gig_flags ADD COLUMN archived INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE drafts ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE payments ADD COLUMN plan_type TEXT NOT NULL DEFAULT 'worker'",
      `ALTER TABLE payments ADD COLUMN amount INTEGER NOT NULL DEFAULT ${WORKER_PLAN_PRICE}`,
      "ALTER TABLE payments ADD COLUMN billing_cycle TEXT NOT NULL DEFAULT '12h'",
      "ALTER TABLE gigs ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE payments ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0",
    ];
    for (const sql of alterStmts) {
      try {
        db.exec(sql);
      } catch {
        // Column already exists
      }
    }

    db.prepare(
      `UPDATE users SET sub_plan = 'Worker' WHERE sub_plan IN ('Free', 'Premium worker', 'Employer', '')`
    ).run();
    db.prepare(
      `UPDATE gigs SET spam_at = created_at WHERE spam_routed = 1 AND spam_at = 0`
    ).run();
    db.prepare(
      `UPDATE gigs SET updated_at = created_at WHERE updated_at = 0`
    ).run();
    db.prepare(
      `UPDATE drafts SET created_at = updated_at WHERE created_at = 0`
    ).run();
    db.prepare(
      `UPDATE payments SET updated_at = created_at WHERE updated_at = 0`
    ).run();
    db.prepare(
      `UPDATE user_gig_flags SET spam_at = ? WHERE in_spam = 1 AND spam_at = 0`
    ).run(Date.now());

    db.prepare(
      `INSERT INTO system_settings (key, value) VALUES ('schema_version', '4')
       ON CONFLICT(key) DO UPDATE SET value = '4'`
    ).run();
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_gigs_updated_at ON gigs(updated_at);
    CREATE INDEX IF NOT EXISTS idx_payments_updated_at ON payments(updated_at);
  `);
}

function upsertSampleGigs(now: number, sysEmail: string): void {
  const samples = seedGigs(now);
  const insert = db.prepare(`
    INSERT INTO gigs (
      id, owner_email, kind, cat, emp, title, desc, loc, country, county, town, estate,
      work_date, start_hour, end_hour, hrs, pay, basis, total, taken, skills, exp, docs,
      deadline, verified, rating, terms, contact, about, expect, vis, is_sample, cancelled,
      removed_by_admin, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      cat = excluded.cat,
      work_date = excluded.work_date,
      deadline = excluded.deadline,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at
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
        now,
        now
      );
    }
  });
}

export async function seedInitialData(getEnv?: () => AppEnv): Promise<void> {
  const now = Date.now();
  const today = getToday(now);
  const sysEmail = "system@gigmails.com";
  const sysUser = db.prepare("SELECT email FROM users WHERE email = ?").get(sysEmail);
  if (!sysUser) {
    const salt = randomHex(16);
    const lockedHash = await hashPassword(randomHex(32), salt);
    db.prepare(
      "INSERT INTO users (email, name, gender, salt, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)"
    ).run(sysEmail, "Gigmails Samples", "", salt, lockedHash, now);
  }

  const adminRow = db.prepare("SELECT email FROM users WHERE email = ?").get(ADM);
  if (!adminRow) {
    const envPass = getEnv?.().ADMIN_PASSCODE?.trim();
    const salt = randomHex(16);
    const pwdHash = envPass ? await hashPassword(envPass, salt) : "";
    db.prepare(
      "INSERT INTO users (email, name, gender, salt, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)"
    ).run(ADM, "Admin", "", salt, pwdHash, now);
  }

  const countRow = db.prepare("SELECT COUNT(*) as c FROM gigs WHERE is_sample = 1 AND spam_routed = 0").get() as { c: number };
  const sampleCountTarget = seedGigs(now).length;
  if (countRow.c < sampleCountTarget) {
    upsertSampleGigs(now, sysEmail);
  }

  const spamSeeded = db
    .prepare("SELECT value FROM system_settings WHERE key = 'spam_samples_seeded'")
    .get();
  if (!spamSeeded) {
    const insertSpam = db.prepare(`
      INSERT OR IGNORE INTO gigs (
        id, owner_email, kind, cat, emp, title, desc, loc, country, county, town, estate,
        work_date, start_hour, end_hour, hrs, pay, basis, total, taken, skills, exp, docs,
        deadline, verified, rating, terms, contact, about, expect, vis, is_sample, cancelled,
        removed_by_admin, recipient_email, scheduled_at, publish_status, spam_routed, spam_at, created_at, updated_at
      ) VALUES (?, ?, 'task', 'Other Gigs', ?, ?, ?, 'Online', 'Kenya', 'Nairobi', 'Nairobi CBD', 'Central', ?, 9, 1, 1, 0, 'fixed assignment', 1, 0, 'None', 'None', 'None', ?, 0, 0, 'Filtered as non-gig spam', '', ?, ?, 'Public', 1, 0, 0, 'gigmails@gigmails.com', 0, 'published', 1, ?, ?, ?)
    `);
    insertSpam.run(
      "SPAM-1001",
      sysEmail,
      "Promo Digest",
      "Win a free smartphone giveaway — click to claim your prize!",
      "Promotional newsletter unrelated to gigs or jobs. Automatically routed to Spam.",
      today,
      today,
      "This message was not gig or job related and was routed automatically to Spam.",
      "Non-gig content stays out of the Gigmails Inbox.",
      now,
      now,
      now
    );
    insertSpam.run(
      "SPAM-1002",
      sysEmail,
      "Social Chatter Weekly",
      "Weekend gossip digest and crypto giveaway updates",
      "Off-topic non-gig message filtered out of Gigmails Inbox.",
      today,
      today,
      "Gigmails is strictly for gigs and jobs. Unrelated messages go straight to Spam.",
      "Spam messages are cleaned globally within 3 hours.",
      now,
      now,
      now
    );
    db.prepare(
      `INSERT INTO system_settings (key, value) VALUES ('spam_samples_seeded', '1')
       ON CONFLICT(key) DO UPDATE SET value = '1'`
    ).run();
  }
}

export interface ScheduledGigDelivered {
  id: string;
  owner_email: string;
  title: string;
  cat: string;
  emp: string;
  loc: string;
  country: string;
  county: string;
  town: string;
  estate: string;
  pay: number;
  work_date: string;
  desc: string;
  skills: string;
  spam_routed: number;
}

export function processScheduledAndSnoozed(): {
  delivered: number;
  unsnoozed: number;
  deliveredGigs: ScheduledGigDelivered[];
  unsnoozedItems: { user_email: string; gig_id: string }[];
} {
  const now = Date.now();
  const dueScheduled = db
    .prepare(
      `SELECT id, owner_email, title, cat, emp, loc, country, county, town, estate, pay, work_date, desc, skills, spam_routed
       FROM gigs
       WHERE publish_status = 'scheduled' AND scheduled_at > 0 AND scheduled_at <= ?`
    )
    .all(now) as unknown as ScheduledGigDelivered[];

  if (dueScheduled.length > 0) {
    runTransaction(() => {
      const upd = db.prepare(
        `UPDATE gigs SET publish_status = 'published', scheduled_at = 0, updated_at = ? WHERE id = ?`
      );
      const notify = db.prepare(
        `INSERT INTO notifications (to_email, category, subject, gig_id, sender_email, text, is_read, created_at)
         VALUES (?, 'status_change', ?, ?, 'alerts@gigmails.com', ?, 0, ?)`
      );
      for (const g of dueScheduled) {
        upd.run(now, g.id);
        notify.run(
          g.owner_email,
          `Scheduled Gig Delivered: ${g.title}`,
          g.id,
          `Scheduled gig "${g.title}" has been sent to gigmails@gigmails.com Inbox.`,
          now
        );
        invalidateUnreadCountCache(g.owner_email);
      }
    });
  }

  const unsnoozedItems = db
    .prepare(
      `UPDATE user_gig_flags
       SET snoozed_until = 0, is_read = 0
       WHERE snoozed_until > 0 AND snoozed_until <= ?
       RETURNING user_email, gig_id`
    )
    .all(now) as { user_email: string; gig_id: string }[];

  return {
    delivered: dueScheduled.length,
    unsnoozed: unsnoozedItems.length,
    deliveredGigs: dueScheduled,
    unsnoozedItems,
  };
}

export function getNextAlarmTimestamp(): number | null {
  const hasJobs = db.prepare("SELECT 1 as ok FROM notification_jobs LIMIT 1").get();
  if (hasJobs) {
    return Date.now() + 50;
  }
  const schedRow = db
    .prepare(
      `SELECT MIN(scheduled_at) as next_ts FROM gigs
       WHERE publish_status = 'scheduled' AND scheduled_at > 0`
    )
    .get() as { next_ts: number | null } | undefined;
  const snoozeRow = db
    .prepare(
      `SELECT MIN(snoozed_until) as next_ts FROM user_gig_flags
       WHERE snoozed_until > 0`
    )
    .get() as { next_ts: number | null } | undefined;

  const candidates = [schedRow?.next_ts, snoozeRow?.next_ts].filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0
  );
  if (candidates.length === 0) return null;
  const earliest = Math.min(...candidates);
  return Math.max(Date.now() + 250, earliest);
}

export interface PurgeSummary {
  purgedGigs: number;
  purgedSpam: number;
  purgedDrafts: number;
  purgedMessages: number;
  purgedApps: number;
  purgedTrashFlags: number;
  purgedNotifications: number;
  purgedSessions: number;
  purgedGigIds?: string[];
  cutoffDate: string;
  ranAt: number;
}

let lastPurgeAt = 0;

/**
 * Global storage enforcement for Cloudflare Free Tier (DO SQLite / Node SQLite):
 * 1. Globally removes Spam messages within 3 hours.
 * 2. Hard-deletes Inbox, Outbox, Drafts, Trash, Messages, Applications, Flags, and Notifications 30 days after creation.
 * 3. Keeps sample seed listings refreshed when older than 30 days so demo browse data does not permanently vanish.
 * 4. Cleans expired sessions, ws_tickets, rate_limits, apply_boosts, login_attempts, and expired IP blocks.
 * 5. Vacuums SQLite on Node when records are deleted to reclaim disk space (skipped on DO SQLite).
 */
export function purgeExpiredGigs(force = false): PurgeSummary {
  const now = Date.now();
  if (!force && now - lastPurgeAt < 60_000) {
    const cutoffDate = getToday(now - RETENTION_MS);
    return {
      purgedGigs: 0,
      purgedSpam: 0,
      purgedDrafts: 0,
      purgedMessages: 0,
      purgedApps: 0,
      purgedTrashFlags: 0,
      purgedNotifications: 0,
      purgedSessions: 0,
      purgedGigIds: [],
      cutoffDate,
      ranAt: lastPurgeAt,
    };
  }
  lastPurgeAt = now;

  const spamCutoffMs = now - SPAM_RETENTION_MS;
  const cutoffMs = now - RETENTION_MS;
  const cutoffDate = getToday(cutoffMs);
  const trashCutoffMs = now - TRASH_RETENTION_MS;

  // 1. Global 3-hour spam cleanup (explicitly remove child rows first for DO safety)
  const spamGigWhere = `spam_routed = 1 AND COALESCE(NULLIF(spam_at, 0), created_at) <= ?`;
  db.prepare(
    `DELETE FROM user_gig_flags WHERE gig_id IN (SELECT id FROM gigs WHERE ${spamGigWhere})`
  ).run(spamCutoffMs);
  db.prepare(
    `DELETE FROM applications WHERE gig_id IN (SELECT id FROM gigs WHERE ${spamGigWhere})`
  ).run(spamCutoffMs);
  db.prepare(
    `DELETE FROM messages WHERE gig_id IN (SELECT id FROM gigs WHERE ${spamGigWhere})`
  ).run(spamCutoffMs);
  db.prepare(
    `DELETE FROM gig_translations WHERE gig_id IN (SELECT id FROM gigs WHERE ${spamGigWhere})`
  ).run(spamCutoffMs);
  const delSpamGigRows = db
    .prepare(`DELETE FROM gigs WHERE ${spamGigWhere} RETURNING id`)
    .all(spamCutoffMs) as { id: string }[];

  const delSpamFlagRows = db
    .prepare(
      `UPDATE user_gig_flags SET in_spam = 0, spam_at = 0, in_trash = 2
       WHERE in_spam = 1 AND spam_at > 0 AND spam_at <= ?
       RETURNING 1`
    )
    .all(spamCutoffMs);
  const purgedSpam = delSpamGigRows.length + delSpamFlagRows.length;

  // 2. 30-day cleanup measured from creation across all user folders & tables
  const expUserGigWhere = `is_sample = 0 AND created_at <= ?`;
  db.prepare(
    `DELETE FROM user_gig_flags WHERE gig_id IN (SELECT id FROM gigs WHERE ${expUserGigWhere})`
  ).run(cutoffMs);
  db.prepare(
    `DELETE FROM applications WHERE gig_id IN (SELECT id FROM gigs WHERE ${expUserGigWhere})`
  ).run(cutoffMs);
  db.prepare(
    `DELETE FROM messages WHERE gig_id IN (SELECT id FROM gigs WHERE ${expUserGigWhere})`
  ).run(cutoffMs);
  db.prepare(
    `DELETE FROM gig_translations WHERE gig_id IN (SELECT id FROM gigs WHERE ${expUserGigWhere})`
  ).run(cutoffMs);
  const delGigRows = db
    .prepare(`DELETE FROM gigs WHERE ${expUserGigWhere} RETURNING id`)
    .all(cutoffMs) as { id: string }[];

  // Refresh aged non-spam sample seed rows so sample data does not vanish after 30 days
  const agedSamples = db
    .prepare("SELECT COUNT(*) as c FROM gigs WHERE is_sample = 1 AND spam_routed = 0 AND created_at <= ?")
    .get(cutoffMs) as { c: number } | undefined;
  if (Number(agedSamples?.c || 0) > 0) {
    upsertSampleGigs(now, "system@gigmails.com");
  }

  const delDraftRows = db
    .prepare(`DELETE FROM drafts WHERE COALESCE(NULLIF(created_at, 0), updated_at) <= ? RETURNING 1`)
    .all(cutoffMs);

  const delMessageRows = db
    .prepare(`DELETE FROM messages WHERE created_at <= ? RETURNING 1`)
    .all(cutoffMs);

  const delAppRows = db
    .prepare(`DELETE FROM applications WHERE created_at <= ? RETURNING 1`)
    .all(cutoffMs);

  const delTrashRows = db
    .prepare(
      `DELETE FROM user_gig_flags WHERE in_trash > 0 AND trashed_at > 0 AND trashed_at <= ? RETURNING 1`
    )
    .all(trashCutoffMs);

  const delNotifRows = db
    .prepare(`DELETE FROM notifications WHERE created_at <= ? RETURNING 1`)
    .all(cutoffMs);

  // Clean any orphaned child records left behind
  db.prepare(`DELETE FROM user_gig_flags WHERE gig_id NOT IN (SELECT id FROM gigs)`).run();
  db.prepare(`DELETE FROM applications WHERE gig_id NOT IN (SELECT id FROM gigs)`).run();
  db.prepare(`DELETE FROM messages WHERE gig_id NOT IN (SELECT id FROM gigs)`).run();
  db.prepare(`DELETE FROM gig_translations WHERE gig_id NOT IN (SELECT id FROM gigs)`).run();

  const delSessionRows = db
    .prepare(`DELETE FROM sessions WHERE expires_at <= ? RETURNING 1`)
    .all(now);

  db.prepare(`DELETE FROM ws_tickets WHERE expires_at <= ?`).run(now);
  db.prepare(`DELETE FROM rate_limits WHERE reset_at <= ?`).run(now);
  db.prepare(`DELETE FROM apply_boosts WHERE expires_at <= ?`).run(now);
  db.prepare(`DELETE FROM login_attempts WHERE locked_until <= ? AND updated_at <= ?`).run(
    now,
    now - 86400_000
  );
  db.prepare(
    `DELETE FROM blocked_ips WHERE manual = 0 AND blocked_until > 0 AND blocked_until <= ?`
  ).run(now - 7 * 86400_000);

  const purgedGigs = delGigRows.length;
  const purgedDrafts = delDraftRows.length;
  const purgedMessages = delMessageRows.length;
  const purgedApps = delAppRows.length;
  const purgedTrashFlags = delTrashRows.length;
  const purgedNotifications = delNotifRows.length;
  const purgedSessions = delSessionRows.length;
  const purgedGigIds = [
    ...delSpamGigRows.map((r) => r.id),
    ...delGigRows.map((r) => r.id),
  ];

  const totalRemoved =
    purgedSpam +
    purgedGigs +
    purgedDrafts +
    purgedMessages +
    purgedApps +
    purgedTrashFlags +
    purgedNotifications +
    purgedSessions;

  if (totalRemoved > 0) {
    if (purgedNotifications > 0) invalidateUnreadCountCache();
    if (purgedGigIds.length > 0) invalidateRemovedGigIdsCache();
    if (purgedSessions > 0) sessionCache.clear();
  }

  if (totalRemoved > 0 && getActiveDb().supportsVacuum) {
    db.exec("VACUUM;");
  }

  const summary: PurgeSummary = {
    purgedGigs,
    purgedSpam,
    purgedDrafts,
    purgedMessages,
    purgedApps,
    purgedTrashFlags,
    purgedNotifications,
    purgedSessions,
    purgedGigIds,
    cutoffDate,
    ranAt: now,
  };

  db.prepare(
    `INSERT INTO system_settings (key, value) VALUES ('last_purge_stats', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(JSON.stringify({ ...summary, purgedGigIds: undefined }));

  if (totalRemoved > 0) {
    console.log(
      `[GigMails Cleanup] Spam(3h): ${purgedSpam}, Gigs(30d): ${purgedGigs}, Drafts: ${purgedDrafts}, Msgs: ${purgedMessages}, Apps: ${purgedApps}, Trash: ${purgedTrashFlags}`
    );
  }

  return summary;
}
