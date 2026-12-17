import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  ACCESS_DURATION_MS,
  ADM,
  CAT2,
  DOM,
  GIGMAILS_INBOX,
  MAIL_RETENTION_DAYS,
  PAYMENT_PLANS,
  PROH,
  REG,
  ST,
  WORKER_PLAN_PRICE,
  categoryMatchesExact,
  formatNairobiTime,
  getGigOwnerAddress,
  getToday,
  hasUpfrontFeeScam,
  isGigOrJobRelated,
  isPro,
  resolveExactCategory,
  type GigRecord,
  type PlanTypeId,
} from "../src/shared/gigmailsData.ts";
import {
  consumeRateLimit,
  constantTimeEqual,
  db,
  deleteGigCascade,
  getActiveIpBlock,
  getApprovedCustomTypesCached,
  getApplySettingsCached,
  getCachedSession,
  getNextAlarmTimestamp,
  getPaynumCached,
  getRemovedGigIdsCached,
  getUnreadNotificationCountCached,
  getUserApplyQuota,
  getVerifiedEmployersCached,
  hashPassword,
  hashToken,
  invalidateApplySettingsCache,
  invalidateApprovedTypesCache,
  invalidatePaynumCache,
  invalidateRemovedGigIdsCache,
  invalidateSessionByToken,
  invalidateSessionsByEmail,
  invalidateUnreadCountCache,
  invalidateVerifiedEmployersCache,
  purgeExpiredGigs,
  randomHex,
  recordIpStrike,
  revokeUserSessions,
  runTransaction,
  setCachedSession,
  verifyPassword,
  type AppEnv,
} from "./db.ts";
import { applySecurityHeaders, isScannerPath } from "./security.ts";

interface AuthedUser {
  email: string;
  name: string;
  gender: string;
  admin: boolean;
}

type AppVariables = {
  user: AuthedUser;
  tokenHash: string;
};

type AppHonoEnv = {
  Variables: AppVariables;
};

type AppContext = Context<AppHonoEnv>;

export type PublishTarget =
  | { type: "all" }
  | { type: "admins" }
  | { type: "user"; email: string }
  | { type: "users"; emails: string[] };

export interface RealtimeEvent {
  type: string;
  ts?: number;
  [key: string]: unknown;
}

export interface RealtimeHooks {
  wsSupported?: boolean;
  publish?: (target: PublishTarget, event: RealtimeEvent) => void;
  scheduleAlarm?: (ts: number | null) => void;
  disconnectUser?: (email: string) => void;
}

function getClientIp(c: Context): string {
  const cfIp = c.req.header("cf-connecting-ip");
  if (cfIp && cfIp.trim()) return cfIp.trim();
  const xff = c.req.header("x-forwarded-for");
  if (xff && xff.trim()) return xff.split(",")[0].trim();
  return "unknown";
}

async function readJsonBody(c: Context): Promise<Record<string, unknown>> {
  try {
    const parsed = await c.req.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

function sanitizeText(val: unknown, maxLen = 2000): string {
  if (typeof val !== "string") return "";
  return val
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .normalize("NFC")
    .trim()
    .slice(0, maxLen);
}

function screenContent(text: string, regConfirmed = false): string {
  if (PROH.test(text)) {
    return "Blocked: this matches a prohibited gig type. See More ▸ Prohibited gigs.";
  }
  if (hasUpfrontFeeScam(text)) {
    return "Blocked: upfront, registration, visa or processing fees from job seekers are not allowed on GigMails.";
  }
  if (REG.test(text) && !regConfirmed) {
    return "REG_CONFIRM_REQUIRED";
  }
  return "";
}

function isUserPaid(email: string, isAdmin: boolean): { paid: boolean; until: number } {
  if (isAdmin) return { paid: true, until: Date.now() + ACCESS_DURATION_MS };
  const now = Date.now();
  const row = db
    .prepare(
      `SELECT MAX(until_ts) as max_until FROM payments
       WHERE user_email = ? AND until_ts > ? AND status IN ('approved', 'demo')
         AND plan_type IN ('worker', 'worker_annual', '')`
    )
    .get(email, now) as { max_until: number | null };
  const until = row?.max_until || 0;
  return { paid: until > now, until };
}

function isBusinessActive(email: string, isAdmin: boolean): { active: boolean; until: number } {
  if (isAdmin) return { active: true, until: Date.now() + PAYMENT_PLANS.business_annual.durationMs };
  const now = Date.now();
  const row = db
    .prepare("SELECT sub_plan, sub_until FROM users WHERE email = ?")
    .get(email) as { sub_plan: string; sub_until: number } | undefined;
  const until = Number(row?.sub_until || 0);
  const active = row?.sub_plan === "Business" && until > now;
  return { active, until };
}

async function createSession(email: string, userMeta?: { name: string; gender: string; admin: boolean }): Promise<string> {
  const token = randomHex(32);
  const tokenHash = await hashToken(token);
  const now = Date.now();
  const expiresAt = now + 7 * 86400 * 1000;
  db.prepare(
    "INSERT INTO sessions (token_hash, user_email, expires_at, created_at) VALUES (?, ?, ?, ?)"
  ).run(tokenHash, email, expiresAt, now);
  if (userMeta) {
    setCachedSession(tokenHash, {
      email,
      name: userMeta.name,
      gender: userMeta.gender,
      admin: userMeta.admin,
      expiresAt,
    });
  }
  return token;
}

export async function consumeWsTicket(
  ticket: string
): Promise<{ email: string; admin: boolean } | null> {
  if (!ticket || !/^[a-f0-9]{32,128}$/i.test(ticket)) {
    return null;
  }
  const ticketHash = await hashToken(ticket);
  const now = Date.now();
  const row = db
    .prepare(
      `SELECT t.user_email, t.is_admin, u.suspended
       FROM ws_tickets t
       JOIN users u ON u.email = t.user_email
       WHERE t.ticket_hash = ? AND t.expires_at > ?`
    )
    .get(ticketHash, now) as
    | { user_email: string; is_admin: number; suspended: number }
    | undefined;

  db.prepare("DELETE FROM ws_tickets WHERE ticket_hash = ?").run(ticketHash);

  if (!row || row.suspended) {
    return null;
  }
  return {
    email: row.user_email,
    admin: row.is_admin === 1 && row.user_email === ADM,
  };
}

interface AlertPrefs {
  matchEmail: boolean;
  statusEmail: boolean;
  categories: string[];
  minPay: number;
}

const DEFAULT_ALERT_PREFS: AlertPrefs = {
  matchEmail: true,
  statusEmail: true,
  categories: [],
  minPay: 0,
};

function parseAlertPrefs(raw?: string | null): AlertPrefs {
  if (!raw) return { ...DEFAULT_ALERT_PREFS };
  try {
    const p = JSON.parse(raw);
    return {
      matchEmail: p.matchEmail !== false,
      statusEmail: p.statusEmail !== false,
      categories: Array.isArray(p.categories)
        ? p.categories.map((c: unknown) => sanitizeText(c, 80)).filter(Boolean).slice(0, 30)
        : [],
      minPay: Number.isFinite(Number(p.minPay)) && Number(p.minPay) > 0 ? Math.round(Number(p.minPay)) : 0,
    };
  } catch {
    return { ...DEFAULT_ALERT_PREFS };
  }
}

function getUserAlertPrefs(email: string): AlertPrefs {
  const row = db
    .prepare("SELECT alert_prefs_json FROM users WHERE email = ?")
    .get(email) as { alert_prefs_json?: string } | undefined;
  return parseAlertPrefs(row?.alert_prefs_json);
}

interface NotifyOptions {
  category?: "gig_match" | "status_change" | "reply" | "payment" | "system";
  subject?: string;
  gigId?: string;
  senderEmail?: string;
  skipPrefCheck?: boolean;
  createdAt?: number;
}

function notifyUser(toEmail: string, text: string, opts: NotifyOptions = {}): boolean {
  if (!toEmail || toEmail === "system@gigmails.com") return false;
  const category = opts.category || "system";
  if (!opts.skipPrefCheck) {
    const prefs = getUserAlertPrefs(toEmail);
    if (category === "gig_match" && !prefs.matchEmail) return false;
    if (category === "status_change" && !prefs.statusEmail) return false;
  }
  db.prepare(
    `INSERT INTO notifications (to_email, category, subject, gig_id, sender_email, text, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(
    toEmail,
    category,
    (opts.subject || "").slice(0, 200),
    (opts.gigId || "").slice(0, 60),
    (opts.senderEmail || "alerts@gigmails.com").slice(0, 120),
    text.slice(0, 1000),
    opts.createdAt || Date.now()
  );
  invalidateUnreadCountCache(toEmail);
  return true;
}

function gigMatchesUserAlert(
  gig: {
    cat: string;
    pay: number;
    country: string;
    county: string;
    town: string;
    estate: string;
    title: string;
    desc: string;
    skills: string;
    emp: string;
    loc: string;
  },
  prefs: AlertPrefs,
  locFilter: { country?: string; county?: string; town?: string; estate?: string },
  savedSearches: string[]
): { matched: boolean; reason: string } {
  if (prefs.minPay > 0 && gig.pay < prefs.minPay) {
    return { matched: false, reason: "" };
  }
  const matchedCategory =
    prefs.categories.length === 0 ||
    prefs.categories.some((c) => categoryMatchesExact(c, gig.cat));
  if (!matchedCategory) {
    return { matched: false, reason: "" };
  }
  const locKeys: ("country" | "county" | "town" | "estate")[] = [
    "country",
    "county",
    "town",
    "estate",
  ];
  for (const k of locKeys) {
    const fv = (locFilter[k] || "").trim().toLowerCase();
    if (fv && !(gig[k] || "").toLowerCase().includes(fv)) {
      return { matched: false, reason: "" };
    }
  }
  const reasons: string[] = [];
  if (prefs.categories.some((c) => categoryMatchesExact(c, gig.cat))) {
    reasons.push(`Category: ${gig.cat}`);
  }
  if (prefs.minPay > 0) reasons.push(`Pay >= KSh ${prefs.minPay.toLocaleString()}`);
  const activeLoc = locKeys.map((k) => locFilter[k]).filter(Boolean).join(", ");
  if (activeLoc) reasons.push(`Area: ${activeLoc}`);

  if (savedSearches.length > 0) {
    const hay = `${gig.title} ${gig.cat} ${gig.emp} ${gig.loc} ${gig.skills} ${gig.desc}`.toLowerCase();
    const hit = savedSearches.find((s) =>
      s
        .toLowerCase()
        .split(/[\s,]+/)
        .filter((w) => w && !w.startsWith("min:") && !w.startsWith("max:") && !w.startsWith("is:"))
        .every((w) => hay.includes(w))
    );
    if (hit) reasons.push(`Saved search "${hit}"`);
  }

  return {
    matched: true,
    reason: reasons.length ? reasons.join(" · ") : `Live ${gig.cat} match`,
  };
}

type MatchGigPayload = {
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
  publish_status?: string;
  spam_routed?: number;
};

const NOTIFY_CHUNK_SIZE = 100;

function runMatchBatchForGig(
  gig: MatchGigPayload,
  afterEmail: string,
  hooks?: RealtimeHooks
): { sent: number; nextCursor: string | null } {
  const watchers = db
    .prepare(
      `SELECT email, alert_prefs_json, loc_filter_json, saved_searches_json
       FROM users
       WHERE suspended = 0
         AND email != ?
         AND email != 'system@gigmails.com'
         AND alert_prefs_json NOT LIKE '%"matchEmail":false%'
         AND email > ?
       ORDER BY email ASC
       LIMIT ?`
    )
    .all(gig.owner_email, afterEmail, NOTIFY_CHUNK_SIZE + 1) as {
    email: string;
    alert_prefs_json: string;
    loc_filter_json: string;
    saved_searches_json: string;
  }[];

  const hasMore = watchers.length > NOTIFY_CHUNK_SIZE;
  const chunk = hasMore ? watchers.slice(0, NOTIFY_CHUNK_SIZE) : watchers;
  if (chunk.length === 0) {
    return { sent: 0, nextCursor: null };
  }

  const matchedItems: { email: string; text: string; subject: string }[] = [];
  const subjectBase = `New Gig Match: ${gig.title} · KSh ${gig.pay.toLocaleString()}`.slice(0, 200);

  for (const w of chunk) {
    const prefs = parseAlertPrefs(w.alert_prefs_json);
    if (!prefs.matchEmail) continue;
    let lf = { country: "", county: "", town: "", estate: "" };
    let saved: string[] = [];
    try {
      lf = JSON.parse(w.loc_filter_json || "{}");
      saved = JSON.parse(w.saved_searches_json || "[]");
    } catch {
      // ignore malformed JSON
    }
    const { matched, reason } = gigMatchesUserAlert(gig, prefs, lf, saved);
    if (!matched) continue;
    const text =
      `${gig.emp} posted "${gig.title}" (${gig.cat}) in ${gig.loc} for ${gig.work_date} at KSh ${gig.pay.toLocaleString()}. Match reason: ${reason}.`.slice(
        0,
        1000
      );
    matchedItems.push({ email: w.email, text, subject: subjectBase });
  }

  if (matchedItems.length > 0) {
    const now = Date.now();
    runTransaction(() => {
      const stmt = db.prepare(
        `INSERT INTO notifications (to_email, category, subject, gig_id, sender_email, text, is_read, created_at)
         VALUES (?, 'gig_match', ?, ?, 'alerts@gigmails.com', ?, 0, ?)`
      );
      for (const item of matchedItems) {
        stmt.run(item.email, item.subject, gig.id.slice(0, 60), item.text, now);
        invalidateUnreadCountCache(item.email);
      }
    });
    hooks?.publish?.(
      { type: "users", emails: matchedItems.map((m) => m.email) },
      { type: "notification:new", category: "gig_match", gigId: gig.id }
    );
  }

  const lastProcessedEmail = chunk[chunk.length - 1].email;
  return {
    sent: matchedItems.length,
    nextCursor: hasMore ? lastProcessedEmail : null,
  };
}

export function notifyMatchingUsersForGig(gig: MatchGigPayload, hooks?: RealtimeHooks): number {
  if (gig.publish_status && gig.publish_status !== "published") return 0;
  if (gig.spam_routed) return 0;

  const { sent, nextCursor } = runMatchBatchForGig(gig, "", hooks);
  if (nextCursor) {
    db.prepare(
      `INSERT INTO notification_jobs (gig_id, last_email, payload_json, created_at)
       VALUES (?, ?, ?, ?)`
    ).run(gig.id, nextCursor, JSON.stringify(gig), Date.now());
    hooks?.scheduleAlarm?.(Date.now() + 100);
  }
  return sent;
}

export function processNotificationJobs(maxJobs = 5, hooks?: RealtimeHooks): number {
  const jobs = db
    .prepare("SELECT id, gig_id, last_email, payload_json FROM notification_jobs ORDER BY id ASC LIMIT ?")
    .all(maxJobs) as { id: number; gig_id: string; last_email: string; payload_json: string }[];

  let totalSent = 0;
  for (const job of jobs) {
    try {
      const gig = JSON.parse(job.payload_json) as MatchGigPayload;
      const { sent, nextCursor } = runMatchBatchForGig(gig, job.last_email, hooks);
      totalSent += sent;
      if (nextCursor) {
        db.prepare("UPDATE notification_jobs SET last_email = ? WHERE id = ?").run(nextCursor, job.id);
      } else {
        db.prepare("DELETE FROM notification_jobs WHERE id = ?").run(job.id);
      }
    } catch {
      db.prepare("DELETE FROM notification_jobs WHERE id = ?").run(job.id);
    }
  }
  return totalSent;
}

const requireAuth: MiddlewareHandler<AppHonoEnv> = async (c, next) => {
  const header = c.req.header("authorization") || "";
  const match = header.match(/^Bearer\s+([a-f0-9]{64})$/i);
  if (!match) {
    return c.json({ error: "Authentication required" }, 401);
  }
  const tokenHash = await hashToken(match[1]);
  const now = Date.now();
  const cached = getCachedSession(tokenHash, now);
  if (cached) {
    c.set("user", {
      email: cached.email,
      name: cached.name,
      gender: cached.gender,
      admin: cached.admin,
    });
    c.set("tokenHash", tokenHash);
    await next();
    return;
  }

  const row = db
    .prepare(
      `SELECT u.email, u.name, u.gender, u.is_admin, u.suspended, s.expires_at
       FROM sessions s
       JOIN users u ON u.email = s.user_email
       WHERE s.token_hash = ? AND s.expires_at > ?`
    )
    .get(tokenHash, now) as
    | {
        email: string;
        name: string;
        gender: string;
        is_admin: number;
        suspended: number;
        expires_at: number;
      }
    | undefined;

  if (!row) {
    return c.json({ error: "Session expired or invalid" }, 401);
  }
  if (row.suspended) {
    invalidateSessionsByEmail(row.email);
    return c.json({ error: "This account is suspended by an admin." }, 403);
  }
  const userObj: AuthedUser = {
    email: row.email,
    name: row.name,
    gender: row.gender,
    admin: row.is_admin === 1 && row.email === ADM,
  };
  setCachedSession(tokenHash, { ...userObj, expiresAt: row.expires_at });
  c.set("user", userObj);
  c.set("tokenHash", tokenHash);
  await next();
};

const requireAdmin: MiddlewareHandler<AppHonoEnv> = async (c, next) => {
  const user = c.get("user");
  if (!user?.admin || user.email !== ADM) {
    return c.json({ error: "Admin access required" }, 403);
  }
  await next();
};

function mapGigRow(
  row: Record<string, unknown>,
  viewerEmail: string,
  viewerPaid: boolean
): GigRecord {
  const kind = String(row.kind || "task");
  const ownerEmail = String(row.owner_email || "");
  const isOwner = ownerEmail === viewerEmail;
  const isLocked = !viewerPaid && kind === "task" && !isOwner;
  const emp = String(row.emp);
  const replyToAddress = isLocked
    ? ""
    : getGigOwnerAddress({ emp, ownerEmail });
  return {
    id: String(row.id),
    cat: String(row.cat),
    emp,
    title: String(row.title),
    desc: String(row.desc),
    loc: String(row.loc),
    country: String(row.country),
    county: String(row.county),
    town: String(row.town),
    estate: String(row.estate),
    date: String(row.work_date),
    st: Number(row.start_hour),
    en: Number(row.end_hour),
    hrs: Number(row.hrs),
    pay: Number(row.pay),
    basis: String(row.basis),
    total: Number(row.total),
    taken: Number(row.taken),
    skills: String(row.skills),
    exp: String(row.exp),
    docs: String(row.docs),
    deadline: String(row.deadline),
    verified: Number(row.verified) === 1,
    rating: Number(row.rating),
    terms: String(row.terms),
    contact: isLocked ? "" : String(row.contact || ""),
    about: String(row.about),
    expect: String(row.expect),
    sample: Number(row.is_sample) === 1,
    kind,
    vis: String(row.vis || "Public"),
    cancel: Number(row.cancelled) === 1 ? 1 : 0,
    ownerEmail: isOwner ? ownerEmail : undefined,
    recipientEmail: String(row.recipient_email || GIGMAILS_INBOX),
    scheduledAt: Number(row.scheduled_at || 0),
    publishStatus: String(row.publish_status || "published"),
    spamRouted: Number(row.spam_routed || 0) === 1,
    replyToAddress,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at || row.created_at),
  };
}

function getGigAvailStatus(gig: {
  cancelled: number;
  work_date: string;
  total: number;
  taken: number;
}): string {
  if (gig.cancelled) return "CANCELLED";
  if (gig.work_date < getToday()) return "EXPIRED";
  const rem = gig.total - gig.taken;
  if (rem <= 0) return "FULL";
  if (rem === 1 && gig.total > 1) return "LIMITED";
  return "AVAILABLE";
}

function getAiClient(getEnv: () => AppEnv): GoogleGenAI | null {
  const apiKey = getEnv().GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

// Scoped durable rate limit & lockout helpers (persisted in SQLite / DO storage)
function checkScopedRateLimit(
  c: AppContext,
  scope: string,
  maxReq: number,
  windowMs: number,
  subject = getClientIp(c),
  strikeOnExceed = false
): Response | null {
  const res = consumeRateLimit(`rl:${scope}:${subject}`, maxReq, windowMs);
  c.header("X-RateLimit-Limit", String(maxReq));
  c.header("X-RateLimit-Remaining", String(res.remaining));
  if (!res.allowed) {
    if (strikeOnExceed) {
      const ip = getClientIp(c);
      recordIpStrike(ip, `Rate limit abuse (${scope})`, c.req.path, false);
    }
    const retryAfter = Math.max(1, Math.ceil((res.resetAt - Date.now()) / 1000));
    c.header("Retry-After", String(retryAfter));
    return c.json({ error: "Too many requests. Please wait a moment." }, 429);
  }
  return null;
}

function checkAuthRateLimit(c: AppContext): Response | null {
  return checkScopedRateLimit(c, "auth", 30, 60_000, getClientIp(c), true);
}

const MAX_LOGIN_FAILURES = 5;
const LOGIN_LOCKOUT_MS = 15 * 60_000;

function checkAccountLoginLock(email: string, now = Date.now()): { locked: boolean; retryAfterSec: number } {
  const key = `acct:${email}`;
  const row = db
    .prepare("SELECT failures, locked_until FROM login_attempts WHERE attempt_key = ?")
    .get(key) as { failures: number; locked_until: number } | undefined;
  if (!row) return { locked: false, retryAfterSec: 0 };
  const lockedUntil = Number(row.locked_until || 0);
  if (lockedUntil > now) {
    return { locked: true, retryAfterSec: Math.max(1, Math.ceil((lockedUntil - now) / 1000)) };
  }
  return { locked: false, retryAfterSec: 0 };
}

function recordAccountLoginFailure(email: string, now = Date.now()): void {
  const key = `acct:${email}`;
  const row = db
    .prepare("SELECT failures, locked_until FROM login_attempts WHERE attempt_key = ?")
    .get(key) as { failures: number; locked_until: number } | undefined;
  const prevFailures = row && Number(row.locked_until || 0) <= now ? Number(row.failures || 0) : 0;
  const failures = prevFailures + 1;
  const lockedUntil = failures >= MAX_LOGIN_FAILURES ? now + LOGIN_LOCKOUT_MS : 0;
  db.prepare(
    `INSERT INTO login_attempts (attempt_key, failures, locked_until, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(attempt_key) DO UPDATE SET
       failures = excluded.failures,
       locked_until = excluded.locked_until,
       updated_at = excluded.updated_at`
  ).run(key, failures, lockedUntil, now);
}

function clearAccountLoginFailures(email: string): void {
  db.prepare("DELETE FROM login_attempts WHERE attempt_key = ?").run(`acct:${email}`);
}

export function createApp(
  getEnv: () => AppEnv,
  hooks?: RealtimeHooks
): Hono<AppHonoEnv> {
  const app = new Hono<AppHonoEnv>();

  app.all("/api/_fw/honeypot", (c) => {
    const ip = getClientIp(c);
    const probed = sanitizeText(c.req.query("p") || c.req.path, 160);
    recordIpStrike(ip, "Scanner/honeypot probe", probed, true);
    applySecurityHeaders(c.res.headers, { isApi: true });
    return c.json({ error: "Forbidden" }, 403);
  });

  app.use("/api/*", async (c, next) => {
    const ip = getClientIp(c);
    const isHttps = c.req.header("x-forwarded-proto") === "https";

    if (c.req.path !== "/api/_fw/honeypot" && isScannerPath(c.req.path)) {
      recordIpStrike(ip, "Scanner/honeypot probe", c.req.path, true);
      applySecurityHeaders(c.res.headers, { isApi: true, isHttps });
      return c.json({ error: "Forbidden" }, 403);
    }

    const blocked = getActiveIpBlock(ip);
    if (blocked) {
      applySecurityHeaders(c.res.headers, { isApi: true, isHttps });
      return c.json(
        {
          error: "Access temporarily blocked by security firewall.",
          blockedUntil: blocked.blockedUntil || null,
        },
        403
      );
    }

    const globalLimit = checkScopedRateLimit(c, "api", 240, 60_000, ip, true);
    if (globalLimit) {
      applySecurityHeaders(c.res.headers, { isApi: true, isHttps });
      return globalLimit;
    }

    const method = c.req.method.toUpperCase();
    if (method === "POST" || method === "PUT" || method === "PATCH") {
      const ct = (c.req.header("content-type") || "").toLowerCase();
      const cl = Number(c.req.header("content-length") || 0);
      if ((ct && !ct.startsWith("application/json")) || (cl > 0 && !ct.startsWith("application/json"))) {
        applySecurityHeaders(c.res.headers, { isApi: true, isHttps });
        return c.json({ error: "Content-Type must be application/json" }, 415);
      }
    }

    await next();
    applySecurityHeaders(c.res.headers, { isApi: true, isHttps });
  });

  app.use(
    "/api/*",
    bodyLimit({
      maxSize: 64 * 1024,
      onError: (c) => c.json({ error: "Payload too large" }, 413),
    })
  );

  // Single-use 30s WebSocket ticket endpoint
  app.post("/api/ws-ticket", requireAuth, async (c) => {
    const u = c.get("user");
    const ticket = randomHex(24);
    const ticketHash = await hashToken(ticket);
    const expiresAt = Date.now() + 30_000;
    db.prepare(
      `INSERT INTO ws_tickets (ticket_hash, user_email, is_admin, expires_at)
       VALUES (?, ?, ?, ?)`
    ).run(ticketHash, u.email, u.admin ? 1 : 0, expiresAt);

    return c.json({
      ticket,
      expiresAt,
      wsPath: "/api/ws",
      wsSupported: Boolean(hooks?.wsSupported),
    });
  });

  app.get("/api/ws", (c) => {
    return c.json(
      {
        error: "WebSocket upgrade required",
        wsSupported: Boolean(hooks?.wsSupported),
      },
      426
    );
  });

  // Health check
  app.get("/api/health", (c) => {
    const stats = db.prepare("SELECT value FROM system_settings WHERE key = 'last_purge_stats'").get() as
      | { value: string }
      | undefined;
    return c.json({
      ok: true,
      retentionDays: MAIL_RETENTION_DAYS,
      lastPurge: stats ? JSON.parse(stats.value) : null,
    });
  });

  // ================= AUTH ROUTES =================
  app.post("/api/auth/lookup", async (c) => {
    const limited = checkAuthRateLimit(c);
    if (limited) return limited;
    const body = await readJsonBody(c);
    let u = sanitizeText(body.input, 120).toLowerCase();
    u = u.replace("@gigsmail.com", DOM);
    if (!u) {
      return c.json({ error: "Enter your email or username" }, 400);
    }
    if (u.includes("@") && !u.endsWith(DOM) && u !== ADM) {
      return c.json({ error: `Use your ${DOM} address` }, 400);
    }
    if (!u.includes("@")) u += DOM;

    if (u === ADM) {
      const envPass = getEnv().ADMIN_PASSCODE?.trim();
      const adminRow = db
        .prepare("SELECT password_hash, suspended FROM users WHERE email = ?")
        .get(ADM) as { password_hash: string; suspended: number } | undefined;
      if (adminRow?.suspended) {
        return c.json({ error: "This account is suspended by an admin." }, 403);
      }
      const needsAdminSetup = !envPass && (!adminRow || !adminRow.password_hash);
      return c.json({ email: ADM, username: ADM, needsAdminSetup });
    }

    const user = db
      .prepare("SELECT email, suspended FROM users WHERE email = ?")
      .get(u) as { email: string; suspended: number } | undefined;
    if (!user) {
      return c.json({ error: "Couldn’t find your Gigmails Account" }, 404);
    }
    if (user.suspended) {
      return c.json({ error: "This account is suspended by an admin." }, 403);
    }
    return c.json({ email: u, username: u.replace(DOM, ""), needsAdminSetup: false });
  });

  app.post("/api/auth/login", async (c) => {
    const limited = checkAuthRateLimit(c);
    if (limited) return limited;
    const body = await readJsonBody(c);
    const email = sanitizeText(body.email, 120).toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    if (!email || !password) {
      return c.json({ error: "Enter your password" }, 400);
    }

    const now = Date.now();
    const lock = checkAccountLoginLock(email, now);
    if (lock.locked) {
      c.header("Retry-After", String(lock.retryAfterSec));
      return c.json(
        {
          error: "Too many failed login attempts. Try again later.",
          retryAfterSec: lock.retryAfterSec,
        },
        429
      );
    }

    const user = db
      .prepare("SELECT email, name, gender, salt, password_hash, is_admin, suspended FROM users WHERE email = ?")
      .get(email) as
      | {
          email: string;
          name: string;
          gender: string;
          salt: string;
          password_hash: string;
          is_admin: number;
          suspended: number;
        }
      | undefined;

    if (!user) {
      recordAccountLoginFailure(email, now);
      return c.json({ error: "Invalid credentials." }, 401);
    }

    if (email === ADM) {
      const envPass = getEnv().ADMIN_PASSCODE?.trim();
      if (envPass) {
        if (!(await constantTimeEqual(password, envPass))) {
          recordAccountLoginFailure(email, now);
          return c.json({ error: "Invalid credentials." }, 401);
        }
      } else {
        if (!user.password_hash) {
          return c.json({ error: "Admin password not yet claimed. Use setup form." }, 409);
        }
        const check = await verifyPassword(password, user.salt, user.password_hash);
        if (!check.valid) {
          recordAccountLoginFailure(email, now);
          return c.json({ error: "Invalid credentials." }, 401);
        }
        if (check.needsRehash) {
          const newSalt = randomHex(16);
          const newHash = await hashPassword(password, newSalt);
          db.prepare("UPDATE users SET salt = ?, password_hash = ? WHERE email = ?").run(
            newSalt,
            newHash,
            user.email
          );
        }
      }
    } else {
      const check = await verifyPassword(password, user.salt, user.password_hash);
      if (!check.valid) {
        recordAccountLoginFailure(email, now);
        return c.json({ error: "Invalid credentials." }, 401);
      }
      if (check.needsRehash) {
        const newSalt = randomHex(16);
        const newHash = await hashPassword(password, newSalt);
        db.prepare("UPDATE users SET salt = ?, password_hash = ? WHERE email = ?").run(
          newSalt,
          newHash,
          user.email
        );
      }
    }

    if (user.suspended) {
      return c.json({ error: "This account is suspended by an admin." }, 403);
    }

    clearAccountLoginFailures(email);
    const isAdminUser = user.is_admin === 1 && user.email === ADM;
    const token = await createSession(user.email, {
      name: user.name,
      gender: user.gender,
      admin: isAdminUser,
    });
    return c.json({
      token,
      user: {
        email: user.email,
        name: user.name,
        gender: user.gender,
        admin: isAdminUser,
      },
    });
  });

  app.post("/api/auth/change-password", requireAuth, async (c) => {
    const u = c.get("user");
    const body = await readJsonBody(c);
    const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    const confirm = typeof body.confirm === "string" ? body.confirm : "";

    if (u.email === ADM && getEnv().ADMIN_PASSCODE?.trim()) {
      return c.json({ error: "Admin passcode is managed via environment secrets." }, 403);
    }
    if (newPassword.length < 8 || !/[a-z]/i.test(newPassword) || !/\d/.test(newPassword)) {
      return c.json({ error: "Password needs 8+ characters with a letter and a number" }, 400);
    }
    if (newPassword !== confirm) {
      return c.json({ error: "Passwords don’t match" }, 400);
    }

    const row = db
      .prepare("SELECT salt, password_hash FROM users WHERE email = ?")
      .get(u.email) as { salt: string; password_hash: string } | undefined;
    if (!row) {
      return c.json({ error: "Account not found" }, 404);
    }
    const check = await verifyPassword(currentPassword, row.salt, row.password_hash);
    if (!check.valid) {
      return c.json({ error: "Current password is incorrect." }, 401);
    }

    const nextSalt = randomHex(16);
    const nextHash = await hashPassword(newPassword, nextSalt);
    db.prepare("UPDATE users SET salt = ?, password_hash = ? WHERE email = ?").run(
      nextSalt,
      nextHash,
      u.email
    );
    revokeUserSessions(u.email);
    hooks?.disconnectUser?.(u.email);
    const token = await createSession(u.email, {
      name: u.name,
      gender: u.gender,
      admin: u.admin,
    });
    return c.json({ ok: true, token });
  });

  app.post("/api/auth/admin-claim", async (c) => {
    const limited = checkAuthRateLimit(c);
    if (limited) return limited;
    const body = await readJsonBody(c);
    const email = sanitizeText(body.email, 120).toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    const confirm = typeof body.confirm === "string" ? body.confirm : "";

    if (email !== ADM) {
      return c.json({ error: "Reserved for primary admin account only." }, 403);
    }
    if (getEnv().ADMIN_PASSCODE?.trim()) {
      return c.json({ error: "Admin passcode is already managed via environment secrets." }, 403);
    }
    if (password.length < 8 || !/[a-z]/i.test(password) || !/\d/.test(password)) {
      return c.json({ error: "Password needs 8+ characters with a letter and a number" }, 400);
    }
    if (password !== confirm) {
      return c.json({ error: "Passwords don’t match" }, 400);
    }

    const salt = randomHex(16);
    const pwdHash = await hashPassword(password, salt);

    const updated = db
      .prepare(
        `UPDATE users SET salt = ?, password_hash = ?
         WHERE email = ? AND (password_hash = '' OR password_hash IS NULL)
         RETURNING email`
      )
      .all(salt, pwdHash, ADM);

    if (updated.length === 0) {
      return c.json({ error: "Admin password has already been claimed." }, 409);
    }

    const token = await createSession(ADM, { name: "Admin", gender: "", admin: true });
    return c.json({
      token,
      user: { email: ADM, name: "Admin", gender: "", admin: true },
    });
  });

  app.post("/api/auth/suggest", async (c) => {
    const body = await readJsonBody(c);
    const clean = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
    const a = clean(sanitizeText(body.firstName, 40));
    const b = clean(sanitizeText(body.lastName, 40));
    const r = () => String(10 + Math.floor(Math.random() * 90));
    const y = () => String(100 + Math.floor(Math.random() * 900));
    const templates = [
      () => a + b,
      () => a + "." + b,
      () => a + b + r(),
      () => b + a + r(),
      () => a + "." + b + y(),
      () => (a[0] || "") + b + r(),
      () => a + r() + b,
      () => a + b + y(),
      () => a + "." + b + r(),
      () => a + y(),
    ];

    const out: string[] = [];
    const checkStmt = db.prepare("SELECT email FROM users WHERE email = ?");
    for (let i = 0; i < 80 && out.length < 5; i++) {
      const u = templates[i % templates.length]().replace(/^\.+|\.+$/g, "");
      if (
        /^[a-z0-9]+(\.[a-z0-9]+)*$/.test(u) &&
        u.length >= 6 &&
        u.length <= 30 &&
        !out.includes(u) &&
        !checkStmt.get(u + DOM)
      ) {
        out.push(u);
      }
    }
    return c.json({ suggestions: out });
  });

  app.post("/api/auth/register", async (c) => {
    const limited = checkAuthRateLimit(c);
    if (limited) return limited;
    const body = await readJsonBody(c);
    const firstName = sanitizeText(body.firstName, 60);
    const lastName = sanitizeText(body.lastName, 60);
    const gender = sanitizeText(body.gender, 20);
    const username = sanitizeText(body.username, 60).toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    const confirm = typeof body.confirm === "string" ? body.confirm : "";

    if (username === ADM) {
      return c.json({ error: "That address is reserved. Sign in instead." }, 400);
    }
    if (!firstName) {
      return c.json({ error: "Enter your first name" }, 400);
    }
    if (gender !== "Male" && gender !== "Female") {
      return c.json({ error: "Select your gender" }, 400);
    }
    if (!/^[a-z0-9]+(\.[a-z0-9]+)*$/.test(username) || username.length < 6 || username.length > 30) {
      return c.json({ error: "Username: 6–30 letters, numbers or single periods" }, 400);
    }

    const email = username + DOM;
    const existing = db.prepare("SELECT email FROM users WHERE email = ?").get(email);
    if (existing) {
      const suggestion = username + (10 + Math.floor(Math.random() * 90));
      return c.json({ error: `That username is taken. Try ${suggestion}` }, 409);
    }

    if (password.length < 8 || !/[a-z]/i.test(password) || !/\d/.test(password)) {
      return c.json({ error: "Password needs 8+ characters with a letter and a number" }, 400);
    }
    if (password !== confirm) {
      return c.json({ error: "Passwords don’t match" }, 400);
    }

    const fullName = `${firstName} ${lastName}`.trim();
    const salt = randomHex(16);
    const pwdHash = await hashPassword(password, salt);
    const now = Date.now();
    const today = getToday(now);

    db.prepare(
      `INSERT INTO users (email, name, gender, salt, password_hash, is_admin, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`
    ).run(email, fullName, gender, salt, pwdHash, now);

    // Seed initial gig match email notifications for live today/upcoming gigs
    const starterGigs = db
      .prepare(
        `SELECT id, title, cat, emp, loc, pay, work_date
         FROM gigs
         WHERE removed_by_admin = 0 AND spam_routed = 0 AND publish_status = 'published' AND cancelled = 0 AND work_date >= ?
         ORDER BY work_date ASC, created_at DESC LIMIT 2`
      )
      .all(today) as {
      id: string;
      title: string;
      cat: string;
      emp: string;
      loc: string;
      pay: number;
      work_date: string;
    }[];
    for (const sg of starterGigs) {
      notifyUser(
        email,
        `${sg.emp} is hiring for "${sg.title}" (${sg.cat}) in ${sg.loc} on ${sg.work_date} at KSh ${sg.pay.toLocaleString()}.`,
        {
          category: "gig_match",
          subject: `New Gig Match: ${sg.title} · KSh ${sg.pay.toLocaleString()}`,
          gigId: sg.id,
          senderEmail: "alerts@gigmails.com",
          skipPrefCheck: true,
          createdAt: now,
        }
      );
    }

    const token = await createSession(email, {
      name: fullName,
      gender,
      admin: false,
    });
    return c.json(
      {
        token,
        user: { email, name: fullName, gender, admin: false },
      },
      201
    );
  });

  app.get("/api/auth/me", requireAuth, (c) => {
    return c.json({ user: c.get("user") });
  });

  app.post("/api/auth/logout", requireAuth, (c) => {
    const u = c.get("user");
    const tokenHash = c.get("tokenHash");
    if (tokenHash) {
      db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
      invalidateSessionByToken(tokenHash);
    }
    hooks?.disconnectUser?.(u.email);
    return c.json({ ok: true });
  });

  // ================= STATE HYDRATION & INCREMENTAL SYNC =================
  app.get("/api/state", requireAuth, (c) => {
    const u = c.get("user");
    const now = Date.now();
    const payStatus = isUserPaid(u.email, u.admin);

    const gigsLimitRaw = Number(c.req.query("gigsLimit") || 0);
    const gigsOffsetRaw = Number(c.req.query("gigsOffset") || 0);
    const useGigPagination = Number.isFinite(gigsLimitRaw) && gigsLimitRaw > 0;
    const gigsLimit = useGigPagination ? Math.min(500, Math.max(10, Math.round(gigsLimitRaw))) : 0;
    const gigsOffset = Math.max(0, Number.isFinite(gigsOffsetRaw) ? Math.round(gigsOffsetRaw) : 0);

    const baseGigSql = u.admin
      ? `SELECT * FROM gigs
         WHERE (publish_status = 'published' OR owner_email = ?)
           AND (spam_routed = 0 OR owner_email = ? OR owner_email = 'system@gigmails.com')
         ORDER BY work_date ASC, start_hour ASC`
      : `SELECT * FROM gigs
         WHERE removed_by_admin = 0
           AND (publish_status = 'published' OR owner_email = ?)
           AND (spam_routed = 0 OR owner_email = ? OR owner_email = 'system@gigmails.com')
         ORDER BY work_date ASC, start_hour ASC`;

    const gigRows = useGigPagination
      ? (db.prepare(`${baseGigSql} LIMIT ? OFFSET ?`).all(u.email, u.email, gigsLimit + 1, gigsOffset) as Record<
          string,
          unknown
        >[])
      : (db.prepare(baseGigSql).all(u.email, u.email) as Record<string, unknown>[]);

    const hasMoreGigs = useGigPagination && gigRows.length > gigsLimit;
    const slicedGigRows = useGigPagination ? gigRows.slice(0, gigsLimit) : gigRows;
    const gigs = slicedGigRows.map((r) => mapGigRow(r, u.email, payStatus.paid));

    const userRow = db
      .prepare(
        `SELECT sub_plan, sub_until, theme, compact, avail_json, saved_searches_json, loc_filter_json, alert_prefs_json
         FROM users WHERE email = ?`
      )
      .get(u.email) as {
      sub_plan: string;
      sub_until: number;
      theme: string;
      compact: number;
      avail_json: string;
      saved_searches_json: string;
      loc_filter_json: string;
      alert_prefs_json: string;
    };

    const flagRows = db
      .prepare(
        `SELECT gig_id, starred, archived, snoozed_until, in_trash, in_spam, is_read, label
         FROM user_gig_flags WHERE user_email = ?`
      )
      .all(u.email) as {
      gig_id: string;
      starred: number;
      archived: number;
      snoozed_until: number;
      in_trash: number;
      in_spam: number;
      is_read: number;
      label: string;
    }[];

    const stars: string[] = [];
    const archived: string[] = [];
    const snz: Record<string, number> = {};
    const trash: string[] = [];
    const purgedForever = new Set<string>();
    const spam: string[] = [];
    const read: string[] = [];
    const labels: Record<string, string> = {};
    const flaggedSet = new Set<string>();

    for (const f of flagRows) {
      flaggedSet.add(f.gig_id);
      if (f.in_trash === 2) {
        purgedForever.add(f.gig_id);
        continue;
      }
      if (f.starred) stars.push(f.gig_id);
      if (f.archived) archived.push(f.gig_id);
      if (f.snoozed_until > now) snz[f.gig_id] = f.snoozed_until;
      if (f.in_trash === 1) trash.push(f.gig_id);
      if (f.in_spam) spam.push(f.gig_id);
      if (f.is_read) read.push(f.gig_id);
      if (f.label) labels[f.gig_id] = f.label;
    }

    // Derive non-gig auto-routed spam read-only without mutating the database during GET /api/state
    for (const g of gigs) {
      if (g.spamRouted && !flaggedSet.has(g.id)) {
        spam.push(g.id);
      }
    }

    const visibleGigs = gigs.filter((g) => !purgedForever.has(g.id));

    const appRows = db
      .prepare("SELECT gig_id, status, log_json, why, skills FROM applications WHERE user_email = ?")
      .all(u.email) as {
      gig_id: string;
      status: string;
      log_json: string;
      why: string;
      skills: string;
    }[];
    const apps: Record<string, { s: string; log: string[]; why: string; sk: string }> = {};
    for (const a of appRows) {
      apps[a.gig_id] = {
        s: a.status,
        log: JSON.parse(a.log_json || '["Submitted"]'),
        why: a.why,
        sk: a.skills,
      };
    }

    // Incoming applications for gigs owned by this user
    const ownerAppRows = db
      .prepare(
        `SELECT a.gig_id, a.user_email, COALESCE(usr.name, a.user_email) as applicant_name,
                a.status, a.log_json, a.why, a.skills, a.updated_at
         FROM applications a
         JOIN gigs g ON g.id = a.gig_id
         LEFT JOIN users usr ON usr.email = a.user_email
         WHERE g.owner_email = ?
         ORDER BY a.updated_at DESC`
      )
      .all(u.email) as {
      gig_id: string;
      user_email: string;
      applicant_name: string;
      status: string;
      log_json: string;
      why: string;
      skills: string;
      updated_at: number;
    }[];
    const ownerApps: Record<
      string,
      {
        applicantEmail: string;
        applicantName: string;
        s: string;
        log: string[];
        why: string;
        sk: string;
        updatedAt: number;
      }[]
    > = {};
    for (const oa of ownerAppRows) {
      if (!ownerApps[oa.gig_id]) ownerApps[oa.gig_id] = [];
      ownerApps[oa.gig_id].push({
        applicantEmail: oa.user_email,
        applicantName: oa.applicant_name,
        s: oa.status,
        log: JSON.parse(oa.log_json || '["Submitted"]'),
        why: oa.why,
        sk: oa.skills,
        updatedAt: oa.updated_at,
      });
    }

    // Two-way messages between taskers and gig owners
    const msgRows = db
      .prepare(
        `SELECT m.gig_id, m.user_email, m.recipient_email, m.sender_name, m.body, m.display_time
         FROM messages m
         JOIN gigs g ON g.id = m.gig_id
         WHERE m.user_email = ? OR m.recipient_email = ? OR g.owner_email = ?
         ORDER BY m.created_at ASC`
      )
      .all(u.email, u.email, u.email) as {
      gig_id: string;
      user_email: string;
      recipient_email: string;
      sender_name: string;
      body: string;
      display_time: string;
    }[];
    const msgs: Record<
      string,
      { m: string; t: string; senderEmail: string; senderName: string; recipientEmail: string }[]
    > = {};
    for (const m of msgRows) {
      if (!msgs[m.gig_id]) msgs[m.gig_id] = [];
      msgs[m.gig_id].push({
        m: m.body,
        t: m.display_time,
        senderEmail: m.user_email,
        senderName: m.sender_name || m.user_email,
        recipientEmail: m.recipient_email || GIGMAILS_INBOX,
      });
    }

    const draftRows = db
      .prepare("SELECT id, data_json FROM drafts WHERE user_email = ? ORDER BY updated_at DESC")
      .all(u.email) as { id: number; data_json: string }[];
    const drafts = draftRows.map((d) => ({ id: d.id, ...JSON.parse(d.data_json) }));

    const contactRows = db
      .prepare("SELECT employer_name FROM user_contacts WHERE user_email = ?")
      .all(u.email) as { employer_name: string }[];
    const contacts = contactRows.map((row) => row.employer_name);

    const txRows = db
      .prepare("SELECT ref, amt, note, tx_date FROM transactions WHERE user_email = ? ORDER BY id DESC")
      .all(u.email) as { ref: string; amt: number; note: string; tx_date: string }[];
    const tx = txRows.map((t) => ({ ref: t.ref, amt: t.amt, note: t.note, d: t.tx_date }));

    const customRows = db
      .prepare(
        "SELECT id, name, super_cat, description, pay, status FROM custom_gig_types WHERE user_email = ? ORDER BY created_at ASC"
      )
      .all(u.email) as {
      id: number;
      name: string;
      super_cat: string;
      description: string;
      pay: number;
      status: string;
    }[];
    const custom = customRows.map((row) => ({
      id: row.id,
      n: row.name,
      sc: row.super_cat,
      ds: row.description,
      py: row.pay,
      st: row.status,
    }));

    const approvedTypes = getApprovedCustomTypesCached();
    const verEmps = getVerifiedEmployersCached();
    const removedIds = getRemovedGigIdsCached();
    const paynum = getPaynumCached();

    const myPayments = db
      .prepare(
        `SELECT id, phone, code, pay_day, status, until_ts, plan_type, amount, billing_cycle
         FROM payments WHERE user_email = ? ORDER BY created_at ASC`
      )
      .all(u.email) as {
      id: string;
      phone: string;
      code: string;
      pay_day: string;
      status: string;
      until_ts: number;
      plan_type: string;
      amount: number;
      billing_cycle: string;
    }[];

    const unreadNotifications = getUnreadNotificationCountCached(u.email);

    const rawPlan = userRow?.sub_plan === "Business" ? "Business" : "Worker";
    const subUntil = Number(userRow?.sub_until || 0);
    const businessActive = u.admin || (rawPlan === "Business" && subUntil > now);
    const effectiveSubPlan = businessActive ? "Business" : "Worker";

    const applyQuota = getUserApplyQuota(u.email, u.admin, now);

    return c.json({
      serverTime: now,
      hasMoreGigs,
      gigs: visibleGigs,
      state: {
        stars,
        archived,
        snz,
        trash,
        spam,
        apps,
        ownerApps,
        drafts,
        read,
        msgs,
        tx,
        contacts,
        sub: effectiveSubPlan,
        theme: userRow?.theme || "",
        compact: userRow?.compact || 0,
        avail: JSON.parse(userRow?.avail_json || "[1,2,3,4,5]"),
        saved: JSON.parse(userRow?.saved_searches_json || "[]"),
        lf: JSON.parse(
          userRow?.loc_filter_json || '{"country":"","county":"","town":"","estate":""}'
        ),
        alertPrefs: parseAlertPrefs(userRow?.alert_prefs_json),
        labels,
        custom,
      },
      mod: {
        removed: removedIds,
        ver: verEmps,
        types: approvedTypes,
        paynum,
      },
      access: {
        paid: payStatus.paid,
        until: payStatus.until,
        subPlan: effectiveSubPlan,
        subUntil,
        businessActive,
        applyQuota,
        payments: myPayments.map((p) => ({
          id: p.id,
          phone: p.phone,
          code: p.code,
          day: p.pay_day,
          st: p.status,
          until: p.until_ts,
          planType: p.plan_type || "worker",
          amount: Number(p.amount ?? WORKER_PLAN_PRICE),
          cycle: p.billing_cycle || "12h",
        })),
      },
      applyQuota,
      unreadNotifications,
    });
  });

  app.get("/api/sync", requireAuth, (c) => {
    const u = c.get("user");
    const now = Date.now();
    const sinceRaw = Number(c.req.query("since") || 0);
    const since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? Math.min(sinceRaw, now) : now - 60_000;
    const payStatus = isUserPaid(u.email, u.admin);

    const changedGigRows = db
      .prepare(
        u.admin
          ? `SELECT * FROM gigs
             WHERE updated_at > ?
               AND (publish_status = 'published' OR owner_email = ?)
               AND (spam_routed = 0 OR owner_email = ? OR owner_email = 'system@gigmails.com')
             ORDER BY updated_at ASC LIMIT 200`
          : `SELECT * FROM gigs
             WHERE updated_at > ?
               AND removed_by_admin = 0
               AND (publish_status = 'published' OR owner_email = ?)
               AND (spam_routed = 0 OR owner_email = ? OR owner_email = 'system@gigmails.com')
             ORDER BY updated_at ASC LIMIT 200`
      )
      .all(since, u.email, u.email) as Record<string, unknown>[];

    const flagRows = db
      .prepare(
        `SELECT gig_id, starred, archived, snoozed_until, in_trash, in_spam, is_read, label
         FROM user_gig_flags WHERE user_email = ?`
      )
      .all(u.email) as {
      gig_id: string;
      starred: number;
      archived: number;
      snoozed_until: number;
      in_trash: number;
      in_spam: number;
      is_read: number;
      label: string;
    }[];

    const stars: string[] = [];
    const archived: string[] = [];
    const snz: Record<string, number> = {};
    const trash: string[] = [];
    const purgedForever = new Set<string>();
    const spam: string[] = [];
    const read: string[] = [];
    const labels: Record<string, string> = {};
    const flaggedSet = new Set<string>();

    for (const f of flagRows) {
      flaggedSet.add(f.gig_id);
      if (f.in_trash === 2) {
        purgedForever.add(f.gig_id);
        continue;
      }
      if (f.starred) stars.push(f.gig_id);
      if (f.archived) archived.push(f.gig_id);
      if (f.snoozed_until > now) snz[f.gig_id] = f.snoozed_until;
      if (f.in_trash === 1) trash.push(f.gig_id);
      if (f.in_spam) spam.push(f.gig_id);
      if (f.is_read) read.push(f.gig_id);
      if (f.label) labels[f.gig_id] = f.label;
    }

    const spamGigs = db
      .prepare(
        `SELECT id FROM gigs
         WHERE spam_routed = 1 AND removed_by_admin = 0
           AND (owner_email = ? OR owner_email = 'system@gigmails.com')`
      )
      .all(u.email) as { id: string }[];
    for (const sg of spamGigs) {
      if (!flaggedSet.has(sg.id)) {
        spam.push(sg.id);
      }
    }

    const changedGigs = changedGigRows
      .map((r) => mapGigRow(r, u.email, payStatus.paid))
      .filter((g) => !purgedForever.has(g.id));

    const removedIds = getRemovedGigIdsCached();
    const deletedGigIds = u.admin
      ? Array.from(purgedForever)
      : [...new Set([...removedIds, ...purgedForever])];

    const appRows = db
      .prepare(
        `SELECT gig_id, status, log_json, why, skills
         FROM applications WHERE user_email = ? AND updated_at > ?`
      )
      .all(u.email, since) as {
      gig_id: string;
      status: string;
      log_json: string;
      why: string;
      skills: string;
    }[];
    const appsChanged: Record<string, { s: string; log: string[]; why: string; sk: string }> = {};
    for (const a of appRows) {
      appsChanged[a.gig_id] = {
        s: a.status,
        log: JSON.parse(a.log_json || '["Submitted"]'),
        why: a.why,
        sk: a.skills,
      };
    }

    const ownerAppRows = db
      .prepare(
        `SELECT a.gig_id, a.user_email, COALESCE(usr.name, a.user_email) as applicant_name,
                a.status, a.log_json, a.why, a.skills, a.updated_at
         FROM applications a
         JOIN gigs g ON g.id = a.gig_id
         LEFT JOIN users usr ON usr.email = a.user_email
         WHERE g.owner_email = ? AND a.updated_at > ?
         ORDER BY a.updated_at DESC`
      )
      .all(u.email, since) as {
      gig_id: string;
      user_email: string;
      applicant_name: string;
      status: string;
      log_json: string;
      why: string;
      skills: string;
      updated_at: number;
    }[];
    const ownerAppsChanged: Record<
      string,
      {
        applicantEmail: string;
        applicantName: string;
        s: string;
        log: string[];
        why: string;
        sk: string;
        updatedAt: number;
      }[]
    > = {};
    for (const oa of ownerAppRows) {
      if (!ownerAppsChanged[oa.gig_id]) ownerAppsChanged[oa.gig_id] = [];
      ownerAppsChanged[oa.gig_id].push({
        applicantEmail: oa.user_email,
        applicantName: oa.applicant_name,
        s: oa.status,
        log: JSON.parse(oa.log_json || '["Submitted"]'),
        why: oa.why,
        sk: oa.skills,
        updatedAt: oa.updated_at,
      });
    }

    const msgRows = db
      .prepare(
        `SELECT m.gig_id, m.user_email, m.recipient_email, m.sender_name, m.body, m.display_time, m.created_at
         FROM messages m
         JOIN gigs g ON g.id = m.gig_id
         WHERE m.created_at > ? AND (m.user_email = ? OR m.recipient_email = ? OR g.owner_email = ?)
         ORDER BY m.created_at ASC LIMIT 120`
      )
      .all(since, u.email, u.email, u.email) as {
      gig_id: string;
      user_email: string;
      recipient_email: string;
      sender_name: string;
      body: string;
      display_time: string;
      created_at: number;
    }[];
    const messagesNew = msgRows.map((m) => ({
      gigId: m.gig_id,
      m: m.body,
      t: m.display_time,
      senderEmail: m.user_email,
      senderName: m.sender_name || m.user_email,
      recipientEmail: m.recipient_email || GIGMAILS_INBOX,
      createdAt: m.created_at,
    }));

    const notifRows = db
      .prepare(
        `SELECT id, to_email, category, subject, gig_id, sender_email, text, is_read, created_at
         FROM notifications WHERE to_email = ? AND created_at > ?
         ORDER BY created_at DESC LIMIT 50`
      )
      .all(u.email, since) as {
      id: number;
      to_email: string;
      category: string;
      subject: string;
      gig_id: string;
      sender_email: string;
      text: string;
      is_read: number;
      created_at: number;
    }[];
    const notificationsNew = notifRows.map((r) => ({
      id: r.id,
      to: r.to_email,
      from: r.sender_email || "alerts@gigmails.com",
      category: r.category || "system",
      subject: r.subject || "",
      gigId: r.gig_id || "",
      text: r.text,
      read: r.is_read,
      t: r.created_at,
    }));

    const unreadNotifications = getUnreadNotificationCountCached(u.email);

    const userRow = db
      .prepare(`SELECT sub_plan, sub_until FROM users WHERE email = ?`)
      .get(u.email) as { sub_plan: string; sub_until: number } | undefined;
    const rawPlan = userRow?.sub_plan === "Business" ? "Business" : "Worker";
    const subUntil = Number(userRow?.sub_until || 0);
    const businessActive = u.admin || (rawPlan === "Business" && subUntil > now);
    const effectiveSubPlan = businessActive ? "Business" : "Worker";

    const myPayments = db
      .prepare(
        `SELECT id, phone, code, pay_day, status, until_ts, plan_type, amount, billing_cycle
         FROM payments WHERE user_email = ? ORDER BY created_at ASC`
      )
      .all(u.email) as {
      id: string;
      phone: string;
      code: string;
      pay_day: string;
      status: string;
      until_ts: number;
      plan_type: string;
      amount: number;
      billing_cycle: string;
    }[];

    const applyQuota = getUserApplyQuota(u.email, u.admin, now);

    return c.json({
      serverTime: now,
      gigs: changedGigs,
      deletedGigIds,
      flags: { stars, archived, snz, trash, spam, read, labels },
      appsChanged,
      ownerAppsChanged,
      messagesNew,
      notificationsNew,
      unreadNotifications,
      applyQuota,
      access: {
        paid: payStatus.paid,
        until: payStatus.until,
        subPlan: effectiveSubPlan,
        subUntil,
        businessActive,
        applyQuota,
        payments: myPayments.map((p) => ({
          id: p.id,
          phone: p.phone,
          code: p.code,
          day: p.pay_day,
          st: p.status,
          until: p.until_ts,
          planType: p.plan_type || "worker",
          amount: Number(p.amount ?? WORKER_PLAN_PRICE),
          cycle: p.billing_cycle || "12h",
        })),
      },
      mod: {
        removed: removedIds,
        ver: getVerifiedEmployersCached(),
        types: getApprovedCustomTypesCached(),
        paynum: getPaynumCached(),
      },
    });
  });

  // ================= GIGS & COMPOSE =================
  app.post("/api/gigs", requireAuth, async (c) => {
    const u = c.get("user");
    const b = await readJsonBody(c);

    const rawKind = String(b.kind || "");
    const kind = ["task", "offer", "wanted", "advert"].includes(rawKind) ? rawKind : "task";

    if (kind === "advert" && !isBusinessActive(u.email, u.admin).active) {
      return c.json(
        {
          error:
            "Business Plan (KSh 299/month or KSh 3,588/year) is required for general advert posting.",
        },
        402
      );
    }

    const now = Date.now();
    const today = getToday(now);
    const title = sanitizeText(b.title, 180);
    const emp = sanitizeText(b.emp, 120);
    const rawCat = sanitizeText(b.cat, 100);
    const approvedCustomNames = getApprovedCustomTypesCached().map((t) => t.n);
    const resolvedCat = resolveExactCategory(rawCat, approvedCustomNames);
    if (!resolvedCat) {
      return c.json({ error: "Select a valid GigMails category" }, 400);
    }
    const cat = resolvedCat;
    const rawTotal = Number(b.total);
    const total = kind === "advert" ? (Number.isFinite(rawTotal) && rawTotal >= 1 ? rawTotal : 1) : rawTotal;
    const rawPay = Number(b.pay);
    const pay = kind === "advert" ? (Number.isFinite(rawPay) && rawPay >= 0 ? rawPay : 0) : rawPay;
    const basis =
      sanitizeText(b.basis, 50) || (kind === "advert" ? "advert" : "fixed assignment");
    const date = sanitizeText(b.date, 20) || (kind === "advert" ? today : "");
    const st = Number.isFinite(Number(b.st)) ? Number(b.st) : 8;
    const rawHrs = Number(b.hrs);
    const hrs = kind === "advert" ? (Number.isFinite(rawHrs) && rawHrs >= 1 && rawHrs <= 24 ? rawHrs : 24) : rawHrs;
    const country = sanitizeText(b.country, 80);
    const county = sanitizeText(b.county, 80);
    const town = sanitizeText(b.town, 80);
    const estate = sanitizeText(b.estate, 80);
    const streetLoc = sanitizeText(b.loc, 120);
    const skills = sanitizeText(b.skills, 200);
    const exp = sanitizeText(b.exp, 80) || "None";
    const docs = sanitizeText(b.docs, 120) || "None";
    const deadline = sanitizeText(b.deadline, 20) || date;
    const terms = sanitizeText(b.terms, 300) || (kind === "advert" ? "General Business Advert" : "As agreed");
    const contact = sanitizeText(b.contact, 160);
    const vis = "Public";
    const desc = sanitizeText(b.desc, 1000) || "No description.";
    const about = sanitizeText(b.about, 1500);
    const expect = sanitizeText(b.expect, 1500);
    const promiseClean = Boolean(b.promiseClean);
    const regConfirmed = Boolean(b.regConfirmed);

    const errors: string[] = [];
    if (!title) errors.push("title");
    if (!emp) errors.push(kind === "advert" ? "business / advertiser name" : "employer");
    if (kind !== "advert" && !(pay > 0)) errors.push("wage");
    if (kind === "advert" && !(pay >= 0)) errors.push("valid price/offer");
    if (!(total >= 1)) errors.push("positions");
    if (!date || date < today) errors.push("a date from today");
    if (!country || !county || !town || !estate) errors.push("country, county, town and estate");
    if (!(hrs > 0 && hrs <= 24)) errors.push("duration 1–24h");
    if (about.length < 15) {
      errors.push(
        kind === "advert"
          ? "advert details (15+ characters)"
          : "a simple explanation of the gig (15+ characters)"
      );
    }
    if (kind !== "advert" && expect.length < 15) {
      errors.push("what you expect from the tasker");
    }
    if (kind === "offer" || kind === "wanted") {
      if (!skills) errors.push("your simple skills (Required skills box)");
      if (!promiseClean) errors.push("the promise to be clean, polite and punctual");
    }
    if (errors.length > 0) {
      return c.json({ error: "Please add: " + errors.join(", ") }, 400);
    }

    const bad = screenContent(`${title} ${desc} ${skills} ${about} ${expect}`, regConfirmed);
    if (bad === "REG_CONFIRM_REQUIRED") {
      return c.json({ error: "Cancelled: licence confirmation required.", code: "REG_CONFIRM" }, 400);
    }
    if (bad) {
      return c.json({ error: bad }, 400);
    }

    const id = (kind === "advert" ? "AD-" : "G-") + now.toString(36).toUpperCase();
    const fullLoc = `${estate}, ${town}, ${county}${streetLoc ? ` (${streetLoc})` : ""}`;
    const endHour = (((st + hrs) % 24) + 24) % 24;
    const scheduledAtRaw = Number(b.scheduledAt || 0);
    const isScheduled = Number.isFinite(scheduledAtRaw) && scheduledAtRaw > now + 30_000;
    const publishStatus = isScheduled ? "scheduled" : "published";
    const scheduledAt = isScheduled ? Math.round(scheduledAtRaw) : 0;
    const relevanceText = `${title} ${desc} ${skills} ${about} ${expect}`;
    const spamRouted = kind === "advert" ? false : !isGigOrJobRelated(relevanceText, cat);

    db.prepare(`
      INSERT INTO gigs (
        id, owner_email, kind, cat, emp, title, desc, loc, country, county, town, estate,
        work_date, start_hour, end_hour, hrs, pay, basis, total, taken, skills, exp, docs,
        deadline, verified, rating, terms, contact, about, expect, vis, is_sample, cancelled,
        removed_by_admin, recipient_email, scheduled_at, publish_status, spam_routed, spam_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      u.email,
      kind,
      cat,
      emp,
      title,
      desc,
      fullLoc,
      country,
      county,
      town,
      estate,
      date,
      st,
      endHour,
      hrs,
      Math.round(pay),
      basis,
      Math.round(total),
      skills || (kind === "advert" ? "General Advert" : "–"),
      exp,
      docs,
      deadline,
      terms,
      contact,
      about,
      expect || "Reply privately to reach the advertiser.",
      vis,
      GIGMAILS_INBOX,
      scheduledAt,
      publishStatus,
      spamRouted ? 1 : 0,
      spamRouted ? now : 0,
      now,
      now
    );

    if (spamRouted) {
      db.prepare(
        `INSERT OR REPLACE INTO user_gig_flags (user_email, gig_id, starred, snoozed_until, in_trash, trashed_at, in_spam, spam_at, is_read, label)
         VALUES (?, ?, 0, 0, 0, 0, 1, ?, 0, 'Non-gig filtered')`
      ).run(u.email, id, now);
      hooks?.publish?.({ type: "user", email: u.email }, { type: "gig:new", gigId: id, spamRouted: true });
    } else if (publishStatus === "published") {
      notifyMatchingUsersForGig(
        {
          id,
          owner_email: u.email,
          title,
          cat,
          emp,
          loc: fullLoc,
          country,
          county,
          town,
          estate,
          pay: Math.round(pay),
          work_date: date,
          desc,
          skills: skills || "–",
          publish_status: publishStatus,
          spam_routed: 0,
        },
        hooks
      );
      hooks?.publish?.({ type: "all" }, { type: "gig:new", gigId: id });
    } else if (publishStatus === "scheduled") {
      hooks?.publish?.({ type: "user", email: u.email }, { type: "gig:new", gigId: id, publishStatus: "scheduled" });
      hooks?.scheduleAlarm?.(scheduledAt);
    }

    if (Number.isInteger(b.draftId)) {
      db.prepare("DELETE FROM drafts WHERE id = ? AND user_email = ?").run(b.draftId, u.email);
    }

    return c.json(
      {
        id,
        recipient: GIGMAILS_INBOX,
        publishStatus,
        scheduledAt,
        spamRouted,
      },
      201
    );
  });

  app.post("/api/gigs/:id/publish-now", requireAuth, (c) => {
    const u = c.get("user");
    const gigId = sanitizeText(c.req.param("id"), 60);
    const row = db
      .prepare("SELECT * FROM gigs WHERE id = ?")
      .get(gigId) as Record<string, unknown> | undefined;
    if (!row) {
      return c.json({ error: "Gig not found" }, 404);
    }
    if (String(row.owner_email) !== u.email && !u.admin) {
      return c.json({ error: "Only the gig owner can send this now" }, 403);
    }
    const now = Date.now();
    db.prepare(
      "UPDATE gigs SET publish_status = 'published', scheduled_at = 0, updated_at = ? WHERE id = ?"
    ).run(now, gigId);
    notifyMatchingUsersForGig(
      {
        id: gigId,
        owner_email: String(row.owner_email),
        title: String(row.title),
        cat: String(row.cat),
        emp: String(row.emp),
        loc: String(row.loc),
        country: String(row.country),
        county: String(row.county),
        town: String(row.town),
        estate: String(row.estate),
        pay: Number(row.pay),
        work_date: String(row.work_date),
        desc: String(row.desc),
        skills: String(row.skills),
        publish_status: "published",
        spam_routed: Number(row.spam_routed || 0),
      },
      hooks
    );
    hooks?.publish?.({ type: "all" }, { type: "gig:new", gigId });
    hooks?.scheduleAlarm?.(getNextAlarmTimestamp());
    return c.json({ ok: true });
  });

  app.post("/api/gigs/:id/unschedule", requireAuth, (c) => {
    const u = c.get("user");
    const gigId = sanitizeText(c.req.param("id"), 60);
    const row = db
      .prepare("SELECT * FROM gigs WHERE id = ?")
      .get(gigId) as Record<string, unknown> | undefined;
    if (!row) {
      return c.json({ error: "Gig not found" }, 404);
    }
    if (String(row.owner_email) !== u.email && !u.admin) {
      return c.json({ error: "Only the gig owner can unschedule" }, 403);
    }
    const draftData = {
      kind: String(row.kind || "task"),
      title: String(row.title || ""),
      emp: String(row.emp || ""),
      cat: String(row.cat || ""),
      total: String(row.total || ""),
      pay: String(row.pay || ""),
      basis: String(row.basis || "hourly"),
      date: String(row.work_date || ""),
      st: String(row.start_hour || ""),
      hrs: String(row.hrs || ""),
      country: String(row.country || ""),
      county: String(row.county || ""),
      town: String(row.town || ""),
      estate: String(row.estate || ""),
      loc: "",
      skills: String(row.skills || ""),
      exp: String(row.exp || ""),
      docs: String(row.docs || ""),
      deadline: String(row.deadline || ""),
      terms: String(row.terms || ""),
      contact: String(row.contact || ""),
      vis: String(row.vis || "Public"),
      desc: String(row.desc || ""),
      about: String(row.about || ""),
      expect: String(row.expect || ""),
    };
    const draftNow = Date.now();
    const insRow = db
      .prepare("INSERT INTO drafts (user_email, data_json, created_at, updated_at) VALUES (?, ?, ?, ?) RETURNING id")
      .get(u.email, JSON.stringify(draftData).slice(0, 8000), draftNow, draftNow) as { id: number };
    deleteGigCascade(gigId);
    invalidateRemovedGigIdsCache();
    hooks?.publish?.({ type: "user", email: u.email }, { type: "gig:deleted", gigId });
    hooks?.scheduleAlarm?.(getNextAlarmTimestamp());
    return c.json({ ok: true, draftId: Number(insRow.id) });
  });

  app.post("/api/gigs/:id/cancel", requireAuth, (c) => {
    const u = c.get("user");
    const gigId = sanitizeText(c.req.param("id"), 60);
    const row = db.prepare("SELECT owner_email FROM gigs WHERE id = ?").get(gigId) as
      | { owner_email: string }
      | undefined;
    if (!row) {
      return c.json({ error: "Gig not found" }, 404);
    }
    if (row.owner_email !== u.email && !u.admin) {
      return c.json({ error: "Only the gig owner can cancel this gig" }, 403);
    }
    db.prepare("UPDATE gigs SET cancelled = 1, updated_at = ? WHERE id = ?").run(Date.now(), gigId);
    hooks?.publish?.({ type: "all" }, { type: "gig:updated", gigId });
    return c.json({ ok: true });
  });

  // ================= GIG FLAGS & BATCH =================
  function upsertFlag(
    email: string,
    gigId: string,
    patch: Partial<{
      starred: number;
      archived: number;
      snoozed_until: number;
      in_trash: number;
      trashed_at: number;
      in_spam: number;
      spam_at: number;
      is_read: number;
      label: string;
    }>
  ): void {
    const cur = db
      .prepare("SELECT * FROM user_gig_flags WHERE user_email = ? AND gig_id = ?")
      .get(email, gigId) as
      | {
          starred: number;
          archived: number;
          snoozed_until: number;
          in_trash: number;
          trashed_at: number;
          in_spam: number;
          spam_at: number;
          is_read: number;
          label: string;
        }
      | undefined;

    let defaultSpam = 0;
    let defaultSpamAt = 0;
    if (!cur && patch.in_spam === undefined && patch.in_trash === undefined) {
      const gigRow = db
        .prepare("SELECT spam_routed, spam_at FROM gigs WHERE id = ?")
        .get(gigId) as { spam_routed: number; spam_at: number } | undefined;
      if (gigRow?.spam_routed === 1) {
        defaultSpam = 1;
        defaultSpamAt = gigRow.spam_at || Date.now();
      }
    }

    const next = {
      starred: patch.starred ?? cur?.starred ?? 0,
      archived: patch.archived ?? cur?.archived ?? 0,
      snoozed_until: patch.snoozed_until ?? cur?.snoozed_until ?? 0,
      in_trash: patch.in_trash ?? cur?.in_trash ?? 0,
      trashed_at: patch.trashed_at ?? cur?.trashed_at ?? 0,
      in_spam: patch.in_spam ?? cur?.in_spam ?? defaultSpam,
      spam_at: patch.spam_at ?? cur?.spam_at ?? defaultSpamAt,
      is_read: patch.is_read ?? cur?.is_read ?? 0,
      label: patch.label ?? cur?.label ?? "",
    };

    db.prepare(
      `INSERT INTO user_gig_flags (user_email, gig_id, starred, archived, snoozed_until, in_trash, trashed_at, in_spam, spam_at, is_read, label)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_email, gig_id) DO UPDATE SET
         starred = excluded.starred,
         archived = excluded.archived,
         snoozed_until = excluded.snoozed_until,
         in_trash = excluded.in_trash,
         trashed_at = excluded.trashed_at,
         in_spam = excluded.in_spam,
         spam_at = excluded.spam_at,
         is_read = excluded.is_read,
         label = excluded.label`
    ).run(
      email,
      gigId,
      next.starred,
      next.archived,
      next.snoozed_until,
      next.in_trash,
      next.trashed_at,
      next.in_spam,
      next.spam_at,
      next.is_read,
      next.label
    );
  }

  app.post("/api/gigs/:id/flag", requireAuth, async (c) => {
    const u = c.get("user");
    const body = await readJsonBody(c);
    const gigId = sanitizeText(c.req.param("id"), 60);
    const exists = db.prepare("SELECT id, owner_email, is_sample FROM gigs WHERE id = ?").get(gigId) as
      | { id: string; owner_email: string; is_sample: number }
      | undefined;
    if (!exists) {
      return c.json({ error: "Gig not found" }, 404);
    }

    const action = sanitizeText(body.action, 30);
    const cur = db
      .prepare("SELECT * FROM user_gig_flags WHERE user_email = ? AND gig_id = ?")
      .get(u.email, gigId) as { starred?: number; archived?: number } | undefined;

    let deletedGlobally = false;
    let snoozedUntil = 0;

    if (action === "star") {
      upsertFlag(u.email, gigId, { starred: cur?.starred ? 0 : 1 });
    } else if (action === "archive") {
      upsertFlag(u.email, gigId, { archived: 1, in_trash: 0, trashed_at: 0, in_spam: 0, spam_at: 0 });
    } else if (action === "unarchive") {
      upsertFlag(u.email, gigId, { archived: 0 });
    } else if (action === "snooze") {
      const customUntil = Number(body.snoozeUntil || 0);
      let until = 0;
      if (Number.isFinite(customUntil) && customUntil > Date.now()) {
        until = Math.min(Date.now() + 30 * 864e5, Math.round(customUntil));
      } else {
        const days = Math.min(30, Math.max(1, Number(body.days) || 1));
        until = Date.now() + days * 864e5;
      }
      snoozedUntil = until;
      upsertFlag(u.email, gigId, { snoozed_until: until, archived: 0 });
    } else if (action === "unsnooze") {
      upsertFlag(u.email, gigId, { snoozed_until: 0, is_read: 0 });
    } else if (action === "spam") {
      upsertFlag(u.email, gigId, { in_spam: 1, spam_at: Date.now(), in_trash: 0, trashed_at: 0, archived: 0 });
    } else if (action === "unspam") {
      upsertFlag(u.email, gigId, { in_spam: 0, spam_at: 0, in_trash: 0 });
    } else if (action === "trash") {
      upsertFlag(u.email, gigId, { in_trash: 1, in_spam: 0, spam_at: 0, trashed_at: Date.now(), archived: 0 });
    } else if (action === "untrash") {
      upsertFlag(u.email, gigId, { in_trash: 0, trashed_at: 0, in_spam: 0, spam_at: 0 });
    } else if (action === "deleteForever") {
      if (exists.owner_email === u.email && exists.is_sample === 0) {
        deleteGigCascade(gigId);
        invalidateRemovedGigIdsCache();
        deletedGlobally = true;
      } else {
        upsertFlag(u.email, gigId, {
          in_trash: 2,
          in_spam: 0,
          spam_at: 0,
          starred: 0,
          archived: 0,
          snoozed_until: 0,
        });
      }
    } else if (action === "read") {
      upsertFlag(u.email, gigId, { is_read: 1 });
    } else if (action === "unread") {
      upsertFlag(u.email, gigId, { is_read: 0 });
    } else if (action === "label") {
      upsertFlag(u.email, gigId, { label: sanitizeText(body.label, 60) });
    } else {
      return c.json({ error: "Invalid flag action" }, 400);
    }

    if (deletedGlobally) {
      hooks?.publish?.({ type: "all" }, { type: "gig:deleted", gigId });
    } else {
      hooks?.publish?.({ type: "user", email: u.email }, { type: "flags:changed", gigId });
    }
    if (snoozedUntil > 0) {
      hooks?.scheduleAlarm?.(snoozedUntil);
    }

    return c.json({ ok: true });
  });

  app.post("/api/gigs/batch", requireAuth, async (c) => {
    const u = c.get("user");
    const body = await readJsonBody(c);
    const action = sanitizeText(body.action, 20);
    const batchLabel = sanitizeText(body.label, 60);
    const ids = Array.isArray(body.ids)
      ? body.ids.map((x: unknown) => sanitizeText(x, 60)).filter(Boolean).slice(0, 200)
      : [];

    if (!ids.length) {
      return c.json({ ok: true });
    }

    const now = Date.now();
    const existsStmt = db.prepare("SELECT id, owner_email, is_sample FROM gigs WHERE id = ?");
    const deletedIds: string[] = [];

    runTransaction(() => {
      for (const id of ids) {
        const g = existsStmt.get(id) as { id: string; owner_email: string; is_sample: number } | undefined;
        if (!g) continue;
        if (action === "b-star") upsertFlag(u.email, id, { starred: 1 });
        else if (action === "b-unstar") upsertFlag(u.email, id, { starred: 0 });
        else if (action === "b-archive")
          upsertFlag(u.email, id, { archived: 1, in_trash: 0, trashed_at: 0, in_spam: 0, spam_at: 0 });
        else if (action === "b-unarchive")
          upsertFlag(u.email, id, { archived: 0 });
        else if (action === "b-snz") upsertFlag(u.email, id, { snoozed_until: now + 864e5, archived: 0 });
        else if (action === "b-unsnz") upsertFlag(u.email, id, { snoozed_until: 0, is_read: 0 });
        else if (action === "b-spam")
          upsertFlag(u.email, id, { in_spam: 1, spam_at: now, in_trash: 0, trashed_at: 0, archived: 0 });
        else if (action === "b-unspam")
          upsertFlag(u.email, id, { in_spam: 0, spam_at: 0, in_trash: 0 });
        else if (action === "b-trash")
          upsertFlag(u.email, id, { in_trash: 1, in_spam: 0, spam_at: 0, trashed_at: now, archived: 0 });
        else if (action === "b-res")
          upsertFlag(u.email, id, { in_trash: 0, trashed_at: 0, in_spam: 0, spam_at: 0, archived: 0 });
        else if (action === "b-del") {
          if (g.owner_email === u.email && g.is_sample === 0) {
            deleteGigCascade(id);
            deletedIds.push(id);
          } else {
            upsertFlag(u.email, id, {
              in_trash: 2,
              in_spam: 0,
              spam_at: 0,
              starred: 0,
              archived: 0,
              snoozed_until: 0,
            });
          }
        } else if (action === "b-read") upsertFlag(u.email, id, { is_read: 1 });
        else if (action === "b-unread") upsertFlag(u.email, id, { is_read: 0 });
        else if (action === "b-label") upsertFlag(u.email, id, { label: batchLabel });
      }
    });

    if (deletedIds.length > 0) {
      invalidateRemovedGigIdsCache();
      for (const id of deletedIds) {
        hooks?.publish?.({ type: "all" }, { type: "gig:deleted", gigId: id });
      }
    }
    hooks?.publish?.({ type: "user", email: u.email }, { type: "flags:changed" });
    if (action === "b-snz") {
      hooks?.scheduleAlarm?.(now + 864e5);
    }

    return c.json({ ok: true });
  });

  // ================= APPLICATIONS & MESSAGES =================
  app.post("/api/gigs/:id/apply", requireAuth, async (c) => {
    const u = c.get("user");
    const applyLimited = checkScopedRateLimit(c, "apply", 25, 10 * 60_000, u.email, false);
    if (applyLimited) return applyLimited;

    const body = await readJsonBody(c);
    const gigId = sanitizeText(c.req.param("id"), 60);
    const gig = db.prepare("SELECT * FROM gigs WHERE id = ?").get(gigId) as
      | {
          id: string;
          owner_email: string;
          kind: string;
          cat: string;
          work_date: string;
          total: number;
          taken: number;
          cancelled: number;
          removed_by_admin: number;
        }
      | undefined;

    if (!gig || gig.removed_by_admin) {
      return c.json({ error: "Gig not found" }, 404);
    }
    if (gig.owner_email === u.email) {
      return c.json({ error: "You cannot apply to your own gig" }, 400);
    }

    const av = getGigAvailStatus(gig);
    if (av !== "AVAILABLE" && av !== "LIMITED") {
      return c.json({ error: "This gig is no longer open" }, 400);
    }

    const payStatus = isUserPaid(u.email, u.admin);
    if (!payStatus.paid && gig.kind === "task") {
      return c.json({ error: `Pay KSh ${WORKER_PLAN_PRICE} to unlock replies for today` }, 402);
    }

    const existing = db
      .prepare("SELECT id FROM applications WHERE gig_id = ? AND user_email = ?")
      .get(gigId, u.email);
    if (existing) {
      return c.json({ error: "You have already applied to this gig" }, 409);
    }

    const off = gig.kind === "offer" || gig.kind === "wanted" || gig.kind === "advert";
    const why = sanitizeText(body.why, 1000);
    const skills = off ? "" : sanitizeText(body.skills, 250);
    const licence = sanitizeText(body.licence, 120);
    const q1 = Boolean(body.q1);
    const q2 = Boolean(body.q2);
    const q3 = Boolean(body.q3);

    if (why.length < (off ? 10 : 20)) {
      return c.json(
        {
          error:
            gig.kind === "advert"
              ? "Write your inquiry to the advertiser (10+ characters)"
              : off
              ? "Say what you need, when and where"
              : "Explain why you are suitable (20+ characters)",
        },
        400
      );
    }
    if (!off) {
      if (skills.length < 3) {
        return c.json({ error: "List your simple skills" }, 400);
      }
      if (isPro(gig) && !licence) {
        return c.json({ error: "Professional gig: enter your licence or certificate number" }, 400);
      }
      if (!q1 || !q2 || !q3) {
        return c.json(
          { error: "Please confirm you will be clean and well kempt, polite, and keep time" },
          400
        );
      }
    }

    const bad = screenContent(`${why} ${skills}`, true);
    if (bad) {
      return c.json({ error: bad }, 400);
    }

    const now = Date.now();
    const displayTime = formatNairobiTime(now);
    const fullGig = db
      .prepare("SELECT title, owner_email FROM gigs WHERE id = ?")
      .get(gigId) as { title: string; owner_email: string };
    const targetOwner = fullGig?.owner_email || "system@gigmails.com";

    const txResult = runTransaction(() => {
      const dupInTx = db
        .prepare("SELECT id FROM applications WHERE gig_id = ? AND user_email = ?")
        .get(gigId, u.email);
      if (dupInTx) {
        return { kind: "dup" as const };
      }

      if (!u.admin) {
        const quota = getUserApplyQuota(u.email, false, now);
        if (quota.used >= quota.limit) {
          return { kind: "limit" as const, quota };
        }
      }

      db.prepare(
        `INSERT INTO applications (gig_id, user_email, status, log_json, why, skills, licence, created_at, updated_at)
         VALUES (?, ?, 'Submitted', '["Submitted"]', ?, ?, ?, ?, ?)`
      ).run(gigId, u.email, why, skills, licence, now, now);

      const msgBody = skills ? `${why}\nSkills: ${skills}` : why;
      db.prepare(
        `INSERT INTO messages (gig_id, user_email, recipient_email, sender_name, body, display_time, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(gigId, u.email, targetOwner, u.name, msgBody, displayTime, now);

      notifyUser(
        u.email,
        `Your application to "${fullGig.title}" is now Submitted and delivered to the gig owner.`,
        {
          category: "status_change",
          subject: `Application Status: Submitted — ${fullGig.title}`,
          gigId,
          senderEmail: "alerts@gigmails.com",
          createdAt: now,
        }
      );

      if (targetOwner && targetOwner !== "system@gigmails.com" && targetOwner !== u.email) {
        notifyUser(
          targetOwner,
          `New application reply from ${u.name} (${u.email}) for "${fullGig.title}".`,
          {
            category: "status_change",
            subject: `New Applicant for ${fullGig.title}`,
            gigId,
            senderEmail: u.email,
            createdAt: now,
          }
        );
        upsertFlag(targetOwner, gigId, { is_read: 0, in_trash: 0, snoozed_until: 0 });
      }

      return { kind: "ok" as const };
    });

    if (txResult.kind === "dup") {
      return c.json({ error: "You have already applied to this gig" }, 409);
    }

    if (txResult.kind === "limit") {
      const q = txResult.quota;
      return c.json(
        {
          error: `Daily application limit reached (${q.used}/${q.limit} in ${q.windowHours}h). Unlock +${q.boostExtraPerPack} more applications for KSh ${q.boostPrice} via M-Pesa.`,
          code: "APPLY_LIMIT",
          limit: q.limit,
          used: q.used,
          resetsAt: q.resetsAt,
          upgradePrice: q.boostPrice,
        },
        402
      );
    }

    const updatedQuota = getUserApplyQuota(u.email, u.admin, now);

    hooks?.publish?.(
      { type: "user", email: u.email },
      { type: "application:updated", gigId, status: "Submitted" }
    );
    hooks?.publish?.(
      { type: "user", email: u.email },
      { type: "apply:quota", applyQuota: updatedQuota }
    );
    hooks?.publish?.(
      { type: "user", email: u.email },
      { type: "notification:new", category: "status_change", gigId }
    );
    if (targetOwner && targetOwner !== "system@gigmails.com" && targetOwner !== u.email) {
      hooks?.publish?.(
        { type: "user", email: targetOwner },
        { type: "application:updated", gigId, applicantEmail: u.email, status: "Submitted" }
      );
      hooks?.publish?.({ type: "user", email: targetOwner }, { type: "message:new", gigId });
      hooks?.publish?.(
        { type: "user", email: targetOwner },
        { type: "notification:new", category: "status_change", gigId }
      );
    }

    return c.json(
      {
        ok: true,
        applyQuota: updatedQuota,
        message:
          gig.kind === "advert"
            ? "Inquiry sent privately to advertiser's inbox. See Outbox."
            : off
            ? "Booking sent to owner's inbox. See Outbox."
            : "Reply sent to owner's inbox. See Outbox.",
      },
      201
    );
  });

  app.post("/api/gigs/:id/application/advance", requireAuth, async (c) => {
    const u = c.get("user");
    const body = await readJsonBody(c);
    const gigId = sanitizeText(c.req.param("id"), 60);
    const requestedApplicant = sanitizeText(body.applicantEmail, 120).toLowerCase();

    const gig = db.prepare("SELECT * FROM gigs WHERE id = ?").get(gigId) as
      | {
          id: string;
          owner_email: string;
          title: string;
          pay: number;
          total: number;
          taken: number;
          work_date: string;
          start_hour: number;
          hrs: number;
        }
      | undefined;
    if (!gig) {
      return c.json({ error: "Gig not found" }, 404);
    }
    if (gig.owner_email !== u.email && !u.admin) {
      return c.json({ error: "Only the gig owner can update application status" }, 403);
    }

    const targetEmail = requestedApplicant || u.email;
    const appRow = db
      .prepare("SELECT * FROM applications WHERE gig_id = ? AND user_email = ?")
      .get(gigId, targetEmail) as
      | { id: number; status: string; log_json: string }
      | undefined;

    if (!appRow) {
      return c.json({ error: "Application not found" }, 404);
    }

    const idx = ST.indexOf(appRow.status);
    const nextStatus = ST[idx + 1];
    if (!nextStatus) {
      return c.json({ ok: true, status: appRow.status });
    }

    const log: string[] = JSON.parse(appRow.log_json || '["Submitted"]');
    const now = Date.now();
    const today = getToday(now);
    let warning = "";

    const advanceTx = runTransaction(() => {
      if (nextStatus === "Accepted") {
        if (gig.total - gig.taken <= 0) {
          db.prepare("UPDATE applications SET status = 'Rejected', updated_at = ? WHERE id = ?").run(
            now,
            appRow.id
          );
          return { full: true as const };
        }
        db.prepare("UPDATE gigs SET taken = taken + 1, updated_at = ? WHERE id = ?").run(now, gigId);

        const booked = db
          .prepare(
            `SELECT g.id, g.title, g.start_hour, g.hrs
             FROM applications a
             JOIN gigs g ON g.id = a.gig_id
             WHERE a.user_email = ? AND a.gig_id != ? AND g.work_date = ?
               AND a.status NOT IN ('Withdrawn', 'Rejected', 'Submitted', 'Under Review', 'Shortlisted')`
          )
          .all(targetEmail, gigId, gig.work_date) as {
          id: string;
          title: string;
          start_hour: number;
          hrs: number;
        }[];
        const conflictGig = booked.find(
          (o) =>
            Math.abs(o.start_hour - gig.start_hour) < Math.max(o.hrs, gig.hrs) + 1 &&
            o.start_hour < gig.start_hour + gig.hrs + 1 &&
            gig.start_hour < o.start_hour + o.hrs + 1
        );
        if (conflictGig) {
          warning = `⚠ Overlaps with “${conflictGig.title}” on the same day (incl. 1h travel buffer).`;
        }
      }

      if (nextStatus === "Paid") {
        db.prepare(
          `INSERT INTO transactions (user_email, ref, amt, note, tx_date, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).run(
          targetEmail,
          "GM-DEMO-" + gigId,
          gig.pay,
          "Demo ledger entry – no real payment made",
          today,
          now
        );
      }

      log.push(nextStatus);
      db.prepare(
        "UPDATE applications SET status = ?, log_json = ?, updated_at = ? WHERE id = ?"
      ).run(nextStatus, JSON.stringify(log), now, appRow.id);
      notifyUser(
        targetEmail,
        `Your application for "${gig.title}" moved from ${appRow.status} to ${nextStatus}.${warning ? " " + warning : ""}`,
        {
          category: "status_change",
          subject: `Application Status Updated: ${nextStatus} — ${gig.title}`,
          gigId,
          senderEmail: "alerts@gigmails.com",
          createdAt: now,
        }
      );
      return { full: false as const };
    });

    if (advanceTx.full) {
      hooks?.publish?.(
        { type: "user", email: targetEmail },
        { type: "application:updated", gigId, status: "Rejected" }
      );
      return c.json(
        {
          error: "Can’t confirm: this gig is already full.",
          rejected: true,
        },
        409
      );
    }

    hooks?.publish?.(
      { type: "users", emails: [targetEmail, gig.owner_email] },
      { type: "application:updated", gigId, applicantEmail: targetEmail, status: nextStatus }
    );
    hooks?.publish?.(
      { type: "user", email: targetEmail },
      { type: "notification:new", category: "status_change", gigId }
    );
    if (nextStatus === "Accepted") {
      hooks?.publish?.({ type: "all" }, { type: "gig:updated", gigId });
    }

    return c.json({ ok: true, status: nextStatus, warning });
  });

  app.post("/api/gigs/:id/application/reject", requireAuth, async (c) => {
    const u = c.get("user");
    const body = await readJsonBody(c);
    const gigId = sanitizeText(c.req.param("id"), 60);
    const requestedApplicant = sanitizeText(body.applicantEmail, 120).toLowerCase();
    const gig = db.prepare("SELECT owner_email, title FROM gigs WHERE id = ?").get(gigId) as
      | { owner_email: string; title: string }
      | undefined;
    if (!gig) {
      return c.json({ error: "Gig not found" }, 404);
    }
    if (gig.owner_email !== u.email && !u.admin) {
      return c.json({ error: "Only the gig owner can reject applications" }, 403);
    }

    const targetEmail = requestedApplicant || u.email;
    const appRow = db
      .prepare("SELECT id, status FROM applications WHERE gig_id = ? AND user_email = ?")
      .get(gigId, targetEmail) as { id: number; status: string } | undefined;
    if (!appRow) {
      return c.json({ error: "Application not found" }, 404);
    }
    if (ST.indexOf(appRow.status) > 2) {
      return c.json({ error: "Cannot reject after acceptance" }, 400);
    }
    const now = Date.now();
    db.prepare("UPDATE applications SET status = 'Rejected', updated_at = ? WHERE id = ?").run(
      now,
      appRow.id
    );
    notifyUser(
      targetEmail,
      `Your application for "${gig.title}" changed from ${appRow.status} to Rejected.`,
      {
        category: "status_change",
        subject: `Application Status: Rejected — ${gig.title}`,
        gigId,
        senderEmail: "alerts@gigmails.com",
        createdAt: now,
      }
    );

    hooks?.publish?.(
      { type: "users", emails: [targetEmail, gig.owner_email] },
      { type: "application:updated", gigId, applicantEmail: targetEmail, status: "Rejected" }
    );
    hooks?.publish?.(
      { type: "user", email: targetEmail },
      { type: "notification:new", category: "status_change", gigId }
    );
    return c.json({ ok: true });
  });

  app.post("/api/gigs/:id/application/withdraw", requireAuth, (c) => {
    const u = c.get("user");
    const gigId = sanitizeText(c.req.param("id"), 60);
    const appRow = db
      .prepare("SELECT id, status FROM applications WHERE gig_id = ? AND user_email = ?")
      .get(gigId, u.email) as { id: number; status: string } | undefined;
    if (!appRow) {
      return c.json({ error: "Application not found" }, 404);
    }
    const gig = db.prepare("SELECT title, owner_email FROM gigs WHERE id = ?").get(gigId) as
      | { title: string; owner_email: string }
      | undefined;
    const now = Date.now();
    const freedSlot = ST.indexOf(appRow.status) >= 3;
    runTransaction(() => {
      if (freedSlot) {
        db.prepare("UPDATE gigs SET taken = MAX(0, taken - 1), updated_at = ? WHERE id = ?").run(
          now,
          gigId
        );
      }
      db.prepare("UPDATE applications SET status = 'Withdrawn', updated_at = ? WHERE id = ?").run(
        now,
        appRow.id
      );
      if (gig) {
        notifyUser(
          u.email,
          `You withdrew your application for "${gig.title}" (was ${appRow.status}).`,
          {
            category: "status_change",
            subject: `Application Status: Withdrawn — ${gig.title}`,
            gigId,
            senderEmail: "alerts@gigmails.com",
            createdAt: now,
          }
        );
        if (gig.owner_email && gig.owner_email !== "system@gigmails.com" && gig.owner_email !== u.email) {
          notifyUser(
            gig.owner_email,
            `${u.name} (${u.email}) withdrew their application for "${gig.title}".`,
            {
              category: "status_change",
              subject: `Applicant Withdrew: ${gig.title}`,
              gigId,
              senderEmail: "alerts@gigmails.com",
              createdAt: now,
            }
          );
        }
      }
    });

    hooks?.publish?.(
      { type: "user", email: u.email },
      { type: "application:updated", gigId, status: "Withdrawn" }
    );
    hooks?.publish?.(
      { type: "user", email: u.email },
      { type: "notification:new", category: "status_change", gigId }
    );
    if (gig?.owner_email && gig.owner_email !== "system@gigmails.com" && gig.owner_email !== u.email) {
      hooks?.publish?.(
        { type: "user", email: gig.owner_email },
        { type: "application:updated", gigId, applicantEmail: u.email, status: "Withdrawn" }
      );
      hooks?.publish?.(
        { type: "user", email: gig.owner_email },
        { type: "notification:new", category: "status_change", gigId }
      );
    }
    if (freedSlot) {
      hooks?.publish?.({ type: "all" }, { type: "gig:updated", gigId });
    }

    return c.json({ ok: true });
  });

  app.get("/api/gigs/:id/messages", requireAuth, (c) => {
    const u = c.get("user");
    const gigId = sanitizeText(c.req.param("id"), 60);
    const gig = db.prepare("SELECT id, owner_email FROM gigs WHERE id = ?").get(gigId) as
      | { id: string; owner_email: string }
      | undefined;
    if (!gig) {
      return c.json({ error: "Gig not found" }, 404);
    }

    const limitRaw = Number(c.req.query("limit") || 50);
    const limit = Math.min(200, Math.max(10, Number.isFinite(limitRaw) ? Math.round(limitRaw) : 50));
    const beforeRaw = Number(c.req.query("before") || 0);
    const before = Number.isFinite(beforeRaw) && beforeRaw > 0 ? Math.round(beforeRaw) : 0;

    const isOwner = gig.owner_email === u.email;
    const rows = (
      before > 0
        ? db
            .prepare(
              `SELECT user_email, recipient_email, sender_name, body, display_time, created_at
               FROM messages
               WHERE gig_id = ? AND created_at < ?
                 AND (? = 1 OR user_email = ? OR recipient_email = ?)
               ORDER BY created_at DESC LIMIT ?`
            )
            .all(gigId, before, isOwner ? 1 : 0, u.email, u.email, limit + 1)
        : db
            .prepare(
              `SELECT user_email, recipient_email, sender_name, body, display_time, created_at
               FROM messages
               WHERE gig_id = ?
                 AND (? = 1 OR user_email = ? OR recipient_email = ?)
               ORDER BY created_at DESC LIMIT ?`
            )
            .all(gigId, isOwner ? 1 : 0, u.email, u.email, limit + 1)
    ) as {
      user_email: string;
      recipient_email: string;
      sender_name: string;
      body: string;
      display_time: string;
      created_at: number;
    }[];

    const hasMore = rows.length > limit;
    const chronological = rows.slice(0, limit).reverse();
    return c.json({
      messages: chronological.map((m) => ({
        m: m.body,
        t: m.display_time,
        senderEmail: m.user_email,
        senderName: m.sender_name || m.user_email,
        recipientEmail: m.recipient_email || GIGMAILS_INBOX,
        createdAt: m.created_at,
      })),
      hasMore,
    });
  });

  app.post("/api/gigs/:id/messages", requireAuth, async (c) => {
    const u = c.get("user");
    const msgLimited = checkScopedRateLimit(c, "msg", 30, 5 * 60_000, u.email, false);
    if (msgLimited) return msgLimited;

    const reqBody = await readJsonBody(c);
    const gigId = sanitizeText(c.req.param("id"), 60);
    const gig = db.prepare("SELECT id, owner_email, kind, title, removed_by_admin FROM gigs WHERE id = ?").get(gigId) as
      | { id: string; owner_email: string; kind: string; title: string; removed_by_admin: number }
      | undefined;
    if (!gig || gig.removed_by_admin) {
      return c.json({ error: "Gig not found" }, 404);
    }

    const payStatus = isUserPaid(u.email, u.admin);
    if (!payStatus.paid && gig.kind === "task" && gig.owner_email !== u.email) {
      return c.json({ error: `Pay KSh ${WORKER_PLAN_PRICE} to unlock replies for today` }, 402);
    }

    const body = sanitizeText(reqBody.message, 1000);
    if (!body) {
      return c.json({ error: "Message cannot be empty" }, 400);
    }
    const bad = screenContent(body, true);
    if (bad) {
      return c.json({ error: bad }, 400);
    }

    let recipientEmail = gig.owner_email;
    if (gig.owner_email === u.email) {
      const reqTarget = sanitizeText(reqBody.recipientEmail, 120).toLowerCase();
      if (reqTarget && reqTarget !== u.email && reqTarget !== GIGMAILS_INBOX) {
        const isParticipant = db
          .prepare(
            `SELECT 1 as ok FROM applications WHERE gig_id = ? AND user_email = ?
             UNION ALL
             SELECT 1 as ok FROM messages WHERE gig_id = ? AND (user_email = ? OR recipient_email = ?)
             LIMIT 1`
          )
          .get(gigId, reqTarget, gigId, reqTarget, reqTarget);
        if (!isParticipant) {
          return c.json({ error: "Recipient is not an applicant or participant on this gig" }, 403);
        }
        recipientEmail = reqTarget;
      } else {
        const latestApplicant = db
          .prepare(
            `SELECT user_email FROM messages WHERE gig_id = ? AND user_email != ? ORDER BY created_at DESC LIMIT 1`
          )
          .get(gigId, u.email) as { user_email: string } | undefined;
        recipientEmail = latestApplicant?.user_email || GIGMAILS_INBOX;
      }
    }

    const now = Date.now();
    const displayTime = formatNairobiTime(now);
    db.prepare(
      `INSERT INTO messages (gig_id, user_email, recipient_email, sender_name, body, display_time, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(gigId, u.email, recipientEmail, u.name, body, displayTime, now);

    if (
      recipientEmail &&
      recipientEmail !== "system@gigmails.com" &&
      recipientEmail !== GIGMAILS_INBOX &&
      recipientEmail !== u.email
    ) {
      notifyUser(
        recipientEmail,
        `Reply from ${u.name} (${u.email}) on "${gig.title}": ${body.slice(0, 120)}`,
        {
          category: "reply",
          subject: `New Reply: ${gig.title}`,
          gigId,
          senderEmail: u.email,
          createdAt: now,
        }
      );
      upsertFlag(recipientEmail, gigId, { is_read: 0, in_trash: 0, snoozed_until: 0 });
      hooks?.publish?.(
        { type: "user", email: recipientEmail },
        { type: "notification:new", category: "reply", gigId }
      );
    }

    hooks?.publish?.(
      { type: "users", emails: [u.email, recipientEmail] },
      { type: "message:new", gigId }
    );

    return c.json(
      {
        ok: true,
        m: body,
        t: displayTime,
        senderEmail: u.email,
        senderName: u.name,
        recipientEmail,
        createdAt: now,
      },
      201
    );
  });

  // ================= DRAFTS, CONTACTS, CATALOGUE =================
  app.post("/api/drafts", requireAuth, async (c) => {
    const u = c.get("user");
    const body = await readJsonBody(c);
    const draftId = Number.isInteger(body.id) ? Number(body.id) : null;
    const data = body.data && typeof body.data === "object" ? body.data : {};
    const json = JSON.stringify(data).slice(0, 8000);
    const now = Date.now();

    if (draftId !== null) {
      const updated = db
        .prepare("UPDATE drafts SET data_json = ?, updated_at = ? WHERE id = ? AND user_email = ? RETURNING id")
        .all(json, now, draftId, u.email);
      if (updated.length > 0) {
        hooks?.publish?.({ type: "user", email: u.email }, { type: "state:changed" });
        return c.json({ id: draftId });
      }
    }
    const insRow = db
      .prepare("INSERT INTO drafts (user_email, data_json, created_at, updated_at) VALUES (?, ?, ?, ?) RETURNING id")
      .get(u.email, json, now, now) as { id: number };
    hooks?.publish?.({ type: "user", email: u.email }, { type: "state:changed" });
    return c.json({ id: Number(insRow.id) }, 201);
  });

  app.delete("/api/drafts/:id", requireAuth, (c) => {
    const u = c.get("user");
    const draftId = Number(c.req.param("id"));
    if (!Number.isInteger(draftId)) {
      return c.json({ error: "Invalid draft id" }, 400);
    }
    db.prepare("DELETE FROM drafts WHERE id = ? AND user_email = ?").run(draftId, u.email);
    hooks?.publish?.({ type: "user", email: u.email }, { type: "state:changed" });
    return c.json({ ok: true });
  });

  app.post("/api/contacts/toggle", requireAuth, async (c) => {
    const u = c.get("user");
    const body = await readJsonBody(c);
    const employer = sanitizeText(body.employer, 120);
    if (!employer) {
      return c.json({ error: "Employer name required" }, 400);
    }
    const cur = db
      .prepare("SELECT 1 FROM user_contacts WHERE user_email = ? AND employer_name = ?")
      .get(u.email, employer);
    if (cur) {
      db.prepare("DELETE FROM user_contacts WHERE user_email = ? AND employer_name = ?").run(
        u.email,
        employer
      );
    } else {
      db.prepare("INSERT INTO user_contacts (user_email, employer_name) VALUES (?, ?)").run(
        u.email,
        employer
      );
    }
    hooks?.publish?.({ type: "user", email: u.email }, { type: "state:changed" });
    return c.json({ ok: true, saved: !cur });
  });

  app.post("/api/catalogue/custom", requireAuth, async (c) => {
    const u = c.get("user");
    const body = await readJsonBody(c);
    const n = sanitizeText(body.name, 100);
    const sc = sanitizeText(body.superCat, 100) || "Other / New Gig";
    const ds = sanitizeText(body.description, 600);
    const py = Number(body.pay);
    const rq = sanitizeText(body.requirements, 400);
    const regConfirmed = Boolean(body.regConfirmed);

    if (n.length < 3 || ds.length < 10 || !(py > 0)) {
      return c.json(
        { error: "Add a name, a description (10+ characters) and a payment in KES" },
        400
      );
    }
    if (
      CAT2.some((s) =>
        s[2].split("|").some((x) => x.split(":")[0].toLowerCase() === n.toLowerCase())
      )
    ) {
      return c.json({ error: `“${n}” is already in the catalogue. Search for it instead.` }, 409);
    }

    const bad = screenContent(`${n} ${ds} ${rq}`, regConfirmed);
    if (bad === "REG_CONFIRM_REQUIRED") {
      return c.json({ error: "Cancelled: licence confirmation required.", code: "REG_CONFIRM" }, 400);
    }
    if (bad) {
      return c.json({ error: bad }, 400);
    }

    const fullDesc = `${ds}${rq ? ` Requirements: ${rq}` : ""} (KSh ${Math.round(py)})`;
    db.prepare(
      `INSERT INTO custom_gig_types (user_email, name, super_cat, description, pay, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'Pending review', ?)`
    ).run(u.email, n, sc, fullDesc, Math.round(py), Date.now());

    hooks?.publish?.({ type: "admins" }, { type: "admin:update", kind: "types" });
    return c.json({ ok: true }, 201);
  });

  // ================= PAYMENTS & NOTIFICATIONS =================
  app.post("/api/payments/submit", requireAuth, async (c) => {
    const u = c.get("user");
    const payLimited = checkScopedRateLimit(c, "pay", 10, 15 * 60_000, `${u.email}:${getClientIp(c)}`, false);
    if (payLimited) return payLimited;

    const body = await readJsonBody(c);
    const phone = sanitizeText(body.phone, 24);
    const code = sanitizeText(body.code, 20).replace(/\s+/g, "").toUpperCase();
    const rawPlanType = sanitizeText(body.planType, 40) as PlanTypeId;
    const planType: PlanTypeId = rawPlanType in PAYMENT_PLANS ? rawPlanType : "worker";
    const plan = PAYMENT_PLANS[planType];

    if (!/^(07|01|\+?254)\d{7,9}$/.test(phone.replace(/\s/g, ""))) {
      return c.json({ error: "Enter a valid M-Pesa phone number" }, 400);
    }
    if (!/^[A-Z0-9]{10}$/.test(code)) {
      return c.json({ error: "The M-Pesa code has 10 letters and numbers" }, 400);
    }

    const dup = db
      .prepare("SELECT id FROM payments WHERE code = ? AND status != 'declined'")
      .get(code);
    if (dup) {
      return c.json({ error: "That code has already been used" }, 409);
    }

    const now = Date.now();
    const payDay = getToday(now);
    const id = "P" + now;

    db.prepare(
      `INSERT INTO payments (id, user_email, phone, code, pay_day, status, plan_type, amount, billing_cycle, until_ts, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, 0, ?, ?)`
    ).run(id, u.email, phone, code, payDay, plan.id, plan.amount, plan.cycleLabel, now, now);

    notifyUser(
      ADM,
      `💰 New ${plan.title} (${plan.cycleLabel}, KSh ${plan.amount.toLocaleString()}) payment to authenticate from ${u.name} (${u.email}), M-Pesa code ${code}.`,
      { category: "payment", subject: `Payment Auth Needed: ${plan.title} · ${code}`, createdAt: now }
    );
    notifyUser(
      u.email,
      `⏳ Gigmails: Your ${plan.title} payment (code ${code}, KSh ${plan.amount.toLocaleString()}) was received. Admin must authenticate and approve it before activation.`,
      { category: "payment", subject: `Payment Pending Admin Auth: ${code}`, createdAt: now }
    );

    hooks?.publish?.(
      { type: "admins" },
      { type: "payment:submitted", paymentId: id, email: u.email, code, amount: plan.amount }
    );
    hooks?.publish?.(
      { type: "user", email: u.email },
      { type: "payment:updated", paymentId: id, status: "pending" }
    );
    hooks?.publish?.(
      { type: "user", email: u.email },
      { type: "notification:new", category: "payment" }
    );

    return c.json({ ok: true, id, planType: plan.id, amount: plan.amount }, 201);
  });

  app.post("/api/payments/demo", requireAuth, (c) => {
    return c.json(
      {
        error: "All Worker and Business payments must be submitted via M-Pesa for Admin authentication.",
      },
      403
    );
  });

  app.get("/api/notifications", requireAuth, (c) => {
    const u = c.get("user");
    const limitRaw = Number(c.req.query("limit") || 50);
    const limit = Math.min(200, Math.max(10, Number.isFinite(limitRaw) ? Math.round(limitRaw) : 50));
    const offsetRaw = Number(c.req.query("offset") || 0);
    const offset = Math.max(0, Number.isFinite(offsetRaw) ? Math.round(offsetRaw) : 0);

    const rows = db
      .prepare(
        `SELECT id, to_email, category, subject, gig_id, sender_email, text, is_read, created_at
         FROM notifications WHERE to_email = ? ORDER BY created_at DESC LIMIT ? OFFSET ?`
      )
      .all(u.email, limit + 1, offset) as {
      id: number;
      to_email: string;
      category: string;
      subject: string;
      gig_id: string;
      sender_email: string;
      text: string;
      is_read: number;
      created_at: number;
    }[];
    const hasMore = rows.length > limit;
    return c.json({
      notifications: rows.slice(0, limit).map((r) => ({
        id: r.id,
        to: r.to_email,
        from: r.sender_email || "alerts@gigmails.com",
        category: r.category || "system",
        subject: r.subject || "",
        gigId: r.gig_id || "",
        text: r.text,
        read: r.is_read,
        t: r.created_at,
      })),
      hasMore,
      alertPrefs: getUserAlertPrefs(u.email),
    });
  });

  app.post("/api/notifications/read-all", requireAuth, (c) => {
    const u = c.get("user");
    db.prepare("UPDATE notifications SET is_read = 1 WHERE to_email = ?").run(u.email);
    invalidateUnreadCountCache(u.email);
    hooks?.publish?.({ type: "user", email: u.email }, { type: "notification:read" });
    return c.json({ ok: true });
  });

  app.post("/api/notifications/:id/read", requireAuth, (c) => {
    const u = c.get("user");
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) {
      return c.json({ error: "Invalid notification id" }, 400);
    }
    db.prepare("UPDATE notifications SET is_read = 1 WHERE id = ? AND to_email = ?").run(id, u.email);
    invalidateUnreadCountCache(u.email);
    hooks?.publish?.({ type: "user", email: u.email }, { type: "notification:read", id });
    return c.json({ ok: true });
  });

  app.post("/api/notifications/simulate-matches", requireAuth, async (c) => {
    const u = c.get("user");
    const body = await readJsonBody(c);
    const includeDemo = Boolean(body.includeDemo);
    const userRow = db
      .prepare("SELECT alert_prefs_json, loc_filter_json, saved_searches_json FROM users WHERE email = ?")
      .get(u.email) as {
      alert_prefs_json: string;
      loc_filter_json: string;
      saved_searches_json: string;
    };
    const prefs = parseAlertPrefs(userRow?.alert_prefs_json);
    let lf = { country: "", county: "", town: "", estate: "" };
    let saved: string[] = [];
    try {
      lf = JSON.parse(userRow?.loc_filter_json || "{}");
      saved = JSON.parse(userRow?.saved_searches_json || "[]");
    } catch {
      // ignore
    }

    const today = getToday();
    const liveGigs = db
      .prepare(
        `SELECT id, owner_email, title, cat, emp, loc, country, county, town, estate, pay, work_date, desc, skills
         FROM gigs
         WHERE removed_by_admin = 0 AND spam_routed = 0 AND publish_status = 'published'
           AND cancelled = 0 AND work_date >= ? AND owner_email != ?
         ORDER BY work_date ASC, created_at DESC LIMIT 60`
      )
      .all(today, u.email) as {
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
    }[];

    const existingMatchIds = new Set(
      (
        db
          .prepare(
            "SELECT DISTINCT gig_id FROM notifications WHERE to_email = ? AND category = 'gig_match' AND gig_id != ''"
          )
          .all(u.email) as { gig_id: string }[]
      ).map((r) => r.gig_id)
    );

    let createdCount = 0;
    for (const g of liveGigs) {
      if (!includeDemo && existingMatchIds.has(g.id)) continue;
      const { matched, reason } = gigMatchesUserAlert(g, prefs, lf, saved);
      if (!matched) continue;
      notifyUser(
        u.email,
        `${g.emp} posted "${g.title}" (${g.cat}) in ${g.loc} on ${g.work_date} at KSh ${g.pay.toLocaleString()}. Match: ${reason}.`,
        {
          category: "gig_match",
          subject: `New Gig Match: ${g.title} · KSh ${g.pay.toLocaleString()}`,
          gigId: g.id,
          senderEmail: "alerts@gigmails.com",
          skipPrefCheck: true,
        }
      );
      createdCount += 1;
      if (createdCount >= (includeDemo ? 1 : 3)) break;
    }

    if (includeDemo) {
      const userApp = db
        .prepare(
          `SELECT a.gig_id, a.status, g.title FROM applications a JOIN gigs g ON g.id = a.gig_id
           WHERE a.user_email = ? ORDER BY a.updated_at DESC LIMIT 1`
        )
        .get(u.email) as { gig_id: string; status: string; title: string } | undefined;
      const sampleGig = userApp || liveGigs[0];
      if (sampleGig) {
        const targetGigId = "gig_id" in sampleGig ? sampleGig.gig_id : sampleGig.id;
        const targetTitle = sampleGig.title;
        const statusText = userApp
          ? `Your application for "${targetTitle}" is currently ${userApp.status}. Next update alerts arrive here automatically.`
          : `Simulated status change: Application for "${targetTitle}" moved from Submitted to Shortlisted.`;
        notifyUser(u.email, statusText, {
          category: "status_change",
          subject: userApp
            ? `Application Status: ${userApp.status} — ${targetTitle}`
            : `Application Status Updated: Shortlisted — ${targetTitle}`,
          gigId: targetGigId,
          senderEmail: "alerts@gigmails.com",
          skipPrefCheck: true,
        });
        createdCount += 1;
      }
    }

    if (createdCount > 0) {
      hooks?.publish?.(
        { type: "user", email: u.email },
        { type: "notification:new", category: "gig_match" }
      );
    }
    return c.json({ ok: true, createdCount });
  });

  // ================= USER SETTINGS & RESET =================
  app.patch("/api/user/settings", requireAuth, async (c) => {
    const u = c.get("user");
    const b = await readJsonBody(c);

    if (typeof b.theme === "string" && ["", "light", "dark"].includes(b.theme)) {
      db.prepare("UPDATE users SET theme = ? WHERE email = ?").run(b.theme, u.email);
    }
    if (Array.isArray(b.avail)) {
      const clean = b.avail.filter((n: unknown) => Number.isInteger(n) && Number(n) >= 0 && Number(n) <= 6);
      db.prepare("UPDATE users SET avail_json = ? WHERE email = ?").run(JSON.stringify(clean), u.email);
    }
    if (Array.isArray(b.saved)) {
      const clean = b.saved
        .map((s: unknown) => sanitizeText(s, 120))
        .filter(Boolean)
        .slice(0, 50);
      db.prepare("UPDATE users SET saved_searches_json = ? WHERE email = ?").run(
        JSON.stringify(clean),
        u.email
      );
    }
    if (b.lf && typeof b.lf === "object" && !Array.isArray(b.lf)) {
      const lfObj = b.lf as Record<string, unknown>;
      const cleanLf = {
        country: sanitizeText(lfObj.country, 80),
        county: sanitizeText(lfObj.county, 80),
        town: sanitizeText(lfObj.town, 80),
        estate: sanitizeText(lfObj.estate, 80),
      };
      db.prepare("UPDATE users SET loc_filter_json = ? WHERE email = ?").run(
        JSON.stringify(cleanLf),
        u.email
      );
    }
    if (b.alertPrefs && typeof b.alertPrefs === "object" && !Array.isArray(b.alertPrefs)) {
      const apObj = b.alertPrefs as Record<string, unknown>;
      const cleanPrefs: AlertPrefs = {
        matchEmail: apObj.matchEmail !== false,
        statusEmail: apObj.statusEmail !== false,
        categories: Array.isArray(apObj.categories)
          ? apObj.categories.map((cat: unknown) => sanitizeText(cat, 80)).filter(Boolean).slice(0, 30)
          : [],
        minPay:
          Number.isFinite(Number(apObj.minPay)) && Number(apObj.minPay) > 0
            ? Math.round(Number(apObj.minPay))
            : 0,
      };
      db.prepare("UPDATE users SET alert_prefs_json = ? WHERE email = ?").run(
        JSON.stringify(cleanPrefs),
        u.email
      );
    }

    hooks?.publish?.({ type: "user", email: u.email }, { type: "state:changed" });
    return c.json({ ok: true });
  });

  app.post("/api/user/reset", requireAuth, (c) => {
    const u = c.get("user");
    runTransaction(() => {
      db.prepare("DELETE FROM user_gig_flags WHERE user_email = ?").run(u.email);
      db.prepare("DELETE FROM applications WHERE user_email = ?").run(u.email);
      db.prepare("DELETE FROM messages WHERE user_email = ?").run(u.email);
      db.prepare("DELETE FROM drafts WHERE user_email = ?").run(u.email);
      db.prepare("DELETE FROM user_contacts WHERE user_email = ?").run(u.email);
      db.prepare("DELETE FROM transactions WHERE user_email = ?").run(u.email);
      db.prepare("DELETE FROM custom_gig_types WHERE user_email = ?").run(u.email);
      db.prepare(
        "DELETE FROM user_gig_flags WHERE gig_id IN (SELECT id FROM gigs WHERE owner_email = ? AND is_sample = 0)"
      ).run(u.email);
      db.prepare(
        "DELETE FROM applications WHERE gig_id IN (SELECT id FROM gigs WHERE owner_email = ? AND is_sample = 0)"
      ).run(u.email);
      db.prepare(
        "DELETE FROM messages WHERE gig_id IN (SELECT id FROM gigs WHERE owner_email = ? AND is_sample = 0)"
      ).run(u.email);
      db.prepare(
        "DELETE FROM gig_translations WHERE gig_id IN (SELECT id FROM gigs WHERE owner_email = ? AND is_sample = 0)"
      ).run(u.email);
      db.prepare("DELETE FROM gigs WHERE owner_email = ? AND is_sample = 0").run(u.email);
      db.prepare(
        `UPDATE users SET sub_plan = 'Worker', sub_until = 0, theme = '', avail_json = '[1,2,3,4,5]',
         saved_searches_json = '[]', loc_filter_json = '{"country":"","county":"","town":"","estate":""}'
         WHERE email = ?`
      ).run(u.email);
    });
    invalidateUnreadCountCache(u.email);
    invalidateRemovedGigIdsCache();
    invalidateApprovedTypesCache();
    hooks?.publish?.({ type: "user", email: u.email }, { type: "state:changed" });
    return c.json({ ok: true });
  });

  // ================= ADMIN ROUTES =================
  app.get("/api/admin/overview", requireAuth, requireAdmin, (c) => {
    const q = sanitizeText(c.req.query("q"), 100).toLowerCase();
    const u = c.get("user");
    const gigsLimitRaw = Number(c.req.query("gigsLimit") || 40);
    const gigsLimit = Math.min(200, Math.max(10, Number.isFinite(gigsLimitRaw) ? Math.round(gigsLimitRaw) : 40));
    const gigsOffset = Math.max(0, Number(c.req.query("gigsOffset") || 0) || 0);

    const paymentsLimitRaw = Number(c.req.query("paymentsLimit") || 50);
    const paymentsLimit = Math.min(200, Math.max(10, Number.isFinite(paymentsLimitRaw) ? Math.round(paymentsLimitRaw) : 50));
    const paymentsOffset = Math.max(0, Number(c.req.query("paymentsOffset") || 0) || 0);

    const usersLimitRaw = Number(c.req.query("usersLimit") || 50);
    const usersLimit = Math.min(200, Math.max(10, Number.isFinite(usersLimitRaw) ? Math.round(usersLimitRaw) : 50));
    const usersOffset = Math.max(0, Number(c.req.query("usersOffset") || 0) || 0);

    const gigRows = (
      q
        ? db
            .prepare(
              `SELECT * FROM gigs
               WHERE lower(title || ' ' || emp || ' ' || id || ' ' || cat) LIKE ?
               ORDER BY created_at DESC LIMIT ? OFFSET ?`
            )
            .all(`%${q}%`, gigsLimit + 1, gigsOffset)
        : db
            .prepare("SELECT * FROM gigs ORDER BY created_at DESC LIMIT ? OFFSET ?")
            .all(gigsLimit + 1, gigsOffset)
    ) as Record<string, unknown>[];
    const hasMoreGigs = gigRows.length > gigsLimit;
    const filteredGigs = gigRows.slice(0, gigsLimit).map((r) => mapGigRow(r, u.email, true));

    const customTypes = db
      .prepare(
        "SELECT id, user_email, name, super_cat, description, pay, status FROM custom_gig_types ORDER BY created_at DESC LIMIT 100"
      )
      .all() as {
      id: number;
      user_email: string;
      name: string;
      super_cat: string;
      description: string;
      pay: number;
      status: string;
    }[];

    const usersRows = db
      .prepare(
        `SELECT email, name, gender, sub_plan, sub_until, suspended
         FROM users WHERE email != 'system@gigmails.com'
         ORDER BY created_at DESC LIMIT ? OFFSET ?`
      )
      .all(usersLimit + 1, usersOffset) as {
      email: string;
      name: string;
      gender: string;
      sub_plan: string;
      sub_until: number;
      suspended: number;
    }[];
    const hasMoreUsers = usersRows.length > usersLimit;

    const now = Date.now();
    const activePayEmails = new Set(
      (
        db
          .prepare(
            `SELECT DISTINCT user_email FROM payments
             WHERE until_ts > ? AND status IN ('approved', 'demo')
               AND plan_type IN ('worker', 'worker_annual', '')`
          )
          .all(now) as { user_email: string }[]
      ).map((r) => r.user_email)
    );

    const paymentsRows = db
      .prepare(
        `SELECT id, user_email, phone, code, pay_day, status, plan_type, amount, billing_cycle, until_ts
         FROM payments
         ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC
         LIMIT ? OFFSET ?`
      )
      .all(paymentsLimit + 1, paymentsOffset) as {
      id: string;
      user_email: string;
      phone: string;
      code: string;
      pay_day: string;
      status: string;
      plan_type: string;
      amount: number;
      billing_cycle: string;
      until_ts: number;
    }[];
    const hasMorePayments = paymentsRows.length > paymentsLimit;

    const removedIds = getRemovedGigIdsCached();
    const verEmps = getVerifiedEmployersCached();
    const paynum = getPaynumCached();
    const purgeRow = db
      .prepare("SELECT value FROM system_settings WHERE key = 'last_purge_stats'")
      .get() as { value: string } | undefined;

    const pendingPaymentsRow = db
      .prepare("SELECT COUNT(*) as c FROM payments WHERE status = 'pending'")
      .get() as { c: number } | undefined;
    const pendingTypesRow = db
      .prepare("SELECT COUNT(*) as c FROM custom_gig_types WHERE status = 'Pending review'")
      .get() as { c: number } | undefined;

    return c.json({
      counts: {
        removed: removedIds.length,
        typesWaiting: Number(pendingTypesRow?.c || 0),
        paymentsWaiting: Number(pendingPaymentsRow?.c || 0),
      },
      gigs: filteredGigs,
      hasMoreGigs,
      removedIds,
      verEmps,
      types: customTypes.map((t) => ({
        id: t.id,
        em: t.user_email,
        n: t.name,
        sc: t.super_cat,
        ds: t.description,
        py: t.pay,
        st: t.status,
      })),
      users: usersRows.slice(0, usersLimit).map((usr) => {
        const bizActive = usr.sub_plan === "Business" && Number(usr.sub_until || 0) > now;
        return {
          email: usr.email,
          name: usr.name,
          gender: usr.gender,
          subPlan: bizActive ? "Business" : "Worker",
          businessActive: bizActive,
          suspended: usr.suspended === 1,
          accessToday: activePayEmails.has(usr.email),
        };
      }),
      hasMoreUsers,
      payments: paymentsRows.slice(0, paymentsLimit).map((p) => ({
        id: p.id,
        email: p.user_email,
        phone: p.phone,
        code: p.code,
        day: p.pay_day,
        st: p.status,
        planType: p.plan_type || "worker",
        amount: Number(p.amount ?? WORKER_PLAN_PRICE),
        cycle: p.billing_cycle || "12h",
      })),
      hasMorePayments,
      paynum,
      applySettings: getApplySettingsCached(),
      blockedIps: db
        .prepare(
          `SELECT ip, reason, strikes, blocked_until, manual, last_path, updated_at
           FROM blocked_ips ORDER BY updated_at DESC LIMIT 100`
        )
        .all()
        .map((r) => ({
          ip: String(r.ip),
          reason: String(r.reason || ""),
          strikes: Number(r.strikes || 1),
          blockedUntil: Number(r.blocked_until || 0),
          manual: Number(r.manual) === 1,
          lastPath: String(r.last_path || ""),
          updatedAt: Number(r.updated_at || 0),
        })),
      lastPurge: purgeRow ? JSON.parse(purgeRow.value) : null,
    });
  });

  app.post("/api/admin/gigs/:id/toggle-remove", requireAuth, requireAdmin, (c) => {
    const gigId = sanitizeText(c.req.param("id"), 60);
    const row = db.prepare("SELECT removed_by_admin FROM gigs WHERE id = ?").get(gigId) as
      | { removed_by_admin: number }
      | undefined;
    if (!row) {
      return c.json({ error: "Gig not found" }, 404);
    }
    const next = row.removed_by_admin ? 0 : 1;
    db.prepare("UPDATE gigs SET removed_by_admin = ?, updated_at = ? WHERE id = ?").run(
      next,
      Date.now(),
      gigId
    );
    invalidateRemovedGigIdsCache();
    hooks?.publish?.({ type: "all" }, { type: "admin:update", kind: "gigs", gigId });
    return c.json({ ok: true, removed: next === 1 });
  });

  app.post("/api/admin/employers/toggle-verify", requireAuth, requireAdmin, async (c) => {
    const body = await readJsonBody(c);
    const emp = sanitizeText(body.employer, 120);
    if (!emp) {
      return c.json({ error: "Employer required" }, 400);
    }
    const cur = db
      .prepare("SELECT 1 FROM verified_employers WHERE employer_name = ?")
      .get(emp);
    if (cur) {
      db.prepare("DELETE FROM verified_employers WHERE employer_name = ?").run(emp);
    } else {
      db.prepare("INSERT INTO verified_employers (employer_name) VALUES (?)").run(emp);
    }
    invalidateVerifiedEmployersCache();
    hooks?.publish?.({ type: "all" }, { type: "admin:update", kind: "verified" });
    return c.json({ ok: true, verified: !cur });
  });

  app.post("/api/admin/types/:id/decide", requireAuth, requireAdmin, async (c) => {
    const body = await readJsonBody(c);
    const typeId = Number(c.req.param("id"));
    const decision = body.decision === "ok" ? "Approved" : "Rejected";
    if (!Number.isInteger(typeId)) {
      return c.json({ error: "Invalid type id" }, 400);
    }
    db.prepare("UPDATE custom_gig_types SET status = ? WHERE id = ?").run(decision, typeId);
    invalidateApprovedTypesCache();
    hooks?.publish?.({ type: "all" }, { type: "admin:update", kind: "types" });
    return c.json({ ok: true, status: decision });
  });

  app.post("/api/admin/users/toggle-suspend", requireAuth, requireAdmin, async (c) => {
    const body = await readJsonBody(c);
    const email = sanitizeText(body.email, 120).toLowerCase();
    if (!email || email === ADM) {
      return c.json({ error: "Cannot suspend primary admin" }, 400);
    }
    const row = db.prepare("SELECT suspended FROM users WHERE email = ?").get(email) as
      | { suspended: number }
      | undefined;
    if (!row) {
      return c.json({ error: "User not found" }, 404);
    }
    const next = row.suspended ? 0 : 1;
    db.prepare("UPDATE users SET suspended = ? WHERE email = ?").run(next, email);
    invalidateSessionsByEmail(email);
    if (next === 1) {
      db.prepare("DELETE FROM sessions WHERE user_email = ?").run(email);
      hooks?.disconnectUser?.(email);
    }
    hooks?.publish?.({ type: "admins" }, { type: "admin:update", kind: "users" });
    return c.json({ ok: true, suspended: next === 1 });
  });

  app.post("/api/admin/payments/:id/decide", requireAuth, requireAdmin, async (c) => {
    const body = await readJsonBody(c);
    const payId = sanitizeText(c.req.param("id"), 60);
    const decision = body.decision === "ok" ? "ok" : "no";
    const p = db
      .prepare(
        "SELECT id, user_email, phone, code, status, plan_type, amount, billing_cycle FROM payments WHERE id = ?"
      )
      .get(payId) as
      | {
          id: string;
          user_email: string;
          phone: string;
          code: string;
          status: string;
          plan_type: string;
          amount: number;
          billing_cycle: string;
        }
      | undefined;

    if (!p || p.status !== "pending") {
      return c.json({ error: "Pending payment not found" }, 404);
    }

    const planKey = (p.plan_type in PAYMENT_PLANS ? p.plan_type : "worker") as PlanTypeId;
    const plan = PAYMENT_PLANS[planKey];
    const storedAmt = Number(p.amount ?? plan.amount);
    const now = Date.now();
    let finalUntil = 0;

    if (decision === "ok") {
      runTransaction(() => {
        let until = now + plan.durationMs;
        if (plan.id === "apply_boost") {
          const cfg = getApplySettingsCached();
          until = now + cfg.windowHours * 3600_000;
          db.prepare(
            `INSERT INTO apply_boosts (user_email, payment_id, extra_limit, window_start, expires_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).run(p.user_email, payId, cfg.boostExtra, now, until, now);
        } else if (plan.planName === "Business") {
          const curUser = db
            .prepare("SELECT sub_until FROM users WHERE email = ?")
            .get(p.user_email) as { sub_until: number } | undefined;
          const baseTs = Math.max(now, Number(curUser?.sub_until || 0));
          until = baseTs + plan.durationMs;
          db.prepare("UPDATE users SET sub_plan = 'Business', sub_until = ? WHERE email = ?").run(
            until,
            p.user_email
          );
        } else {
          const curPay = db
            .prepare(
              `SELECT MAX(until_ts) as max_until FROM payments
               WHERE user_email = ? AND status = 'approved' AND plan_type IN ('worker', 'worker_annual', '')`
            )
            .get(p.user_email) as { max_until: number | null };
          const baseTs = Math.max(now, Number(curPay?.max_until || 0));
          until = baseTs + plan.durationMs;
        }
        finalUntil = until;

        db.prepare("UPDATE payments SET status = 'approved', until_ts = ?, updated_at = ? WHERE id = ?").run(
          until,
          now,
          payId
        );

        const untilDisplay = formatNairobiTime(until);
        const cfg = getApplySettingsCached();
        notifyUser(
          p.user_email,
          plan.id === "apply_boost"
            ? `✅ Gigmails: Your Apply Boost payment (code ${p.code}, KSh ${storedAmt.toLocaleString()}) was approved by Admin. +${cfg.boostExtra} daily applications added until ${untilDisplay}.`
            : plan.planName === "Business"
            ? `✅ Gigmails: Your ${plan.title} payment (code ${p.code}, KSh ${storedAmt.toLocaleString()}) was approved by Admin. General Advert Posting is now active until ${untilDisplay}.`
            : `✅ Gigmails: Your ${plan.title} payment (code ${p.code}, KSh ${storedAmt.toLocaleString()}) was approved by Admin. Replies to task owners and contacts are active until ${untilDisplay}.`,
          { category: "payment", subject: `${plan.title} Activated: ${p.code}`, createdAt: now }
        );
      });
    } else {
      db.prepare("UPDATE payments SET status = 'declined', updated_at = ? WHERE id = ?").run(now, payId);
      notifyUser(
        p.user_email,
        `❌ Gigmails: Your ${plan.title} payment (code ${p.code}, KSh ${storedAmt.toLocaleString()}) was declined by Admin. Please check your M-Pesa confirmation code and submit again.`,
        { category: "payment", subject: `Payment Declined: ${p.code}`, createdAt: now }
      );
    }

    hooks?.publish?.(
      { type: "user", email: p.user_email },
      {
        type: "payment:decided",
        paymentId: payId,
        status: decision === "ok" ? "approved" : "declined",
        planType: plan.id,
        until: finalUntil,
      }
    );
    if (decision === "ok" && plan.id === "apply_boost") {
      const targetUserRow = db
        .prepare("SELECT is_admin FROM users WHERE email = ?")
        .get(p.user_email) as { is_admin: number } | undefined;
      hooks?.publish?.(
        { type: "user", email: p.user_email },
        {
          type: "apply:quota",
          applyQuota: getUserApplyQuota(
            p.user_email,
            Number(targetUserRow?.is_admin) === 1 && p.user_email === ADM,
            now
          ),
        }
      );
    }
    hooks?.publish?.(
      { type: "user", email: p.user_email },
      { type: "notification:new", category: "payment" }
    );
    hooks?.publish?.({ type: "admins" }, { type: "admin:update", kind: "payments", paymentId: payId });

    return c.json({ ok: true });
  });

  app.post("/api/admin/settings", requireAuth, requireAdmin, async (c) => {
    const body = await readJsonBody(c);
    if (typeof body.paynum === "string") {
      const paynum = sanitizeText(body.paynum, 80);
      db.prepare(
        `INSERT INTO system_settings (key, value) VALUES ('paynum', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      ).run(paynum);
      invalidatePaynumCache();
    }

    const upsertNumSetting = (key: string, val: unknown, min: number, max: number) => {
      if (val === undefined || val === null || val === "") return;
      const n = Number(val);
      if (Number.isFinite(n) && n >= min && n <= max) {
        db.prepare(
          `INSERT INTO system_settings (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        ).run(key, String(Math.round(n)));
      }
    };
    upsertNumSetting("apply_base_limit", body.applyBaseLimit, 1, 100);
    upsertNumSetting("apply_window_hours", body.applyWindowHours, 1, 168);
    upsertNumSetting("apply_boost_price", body.applyBoostPrice, 1, 10000);
    upsertNumSetting("apply_boost_extra", body.applyBoostExtra, 1, 200);
    invalidateApplySettingsCache();

    hooks?.publish?.({ type: "all" }, { type: "admin:update", kind: "settings" });
    return c.json({ ok: true, applySettings: getApplySettingsCached() });
  });

  app.get("/api/admin/blocked-ips", requireAuth, requireAdmin, (c) => {
    const rows = db
      .prepare(
        `SELECT ip, reason, strikes, blocked_until, manual, last_path, updated_at
         FROM blocked_ips ORDER BY updated_at DESC LIMIT 100`
      )
      .all()
      .map((r) => ({
        ip: String(r.ip),
        reason: String(r.reason || ""),
        strikes: Number(r.strikes || 1),
        blockedUntil: Number(r.blocked_until || 0),
        manual: Number(r.manual) === 1,
        lastPath: String(r.last_path || ""),
        updatedAt: Number(r.updated_at || 0),
      }));
    return c.json({ blockedIps: rows });
  });

  app.post("/api/admin/blocked-ips/block", requireAuth, requireAdmin, async (c) => {
    const body = await readJsonBody(c);
    const ip = sanitizeText(body.ip, 80);
    const reason = sanitizeText(body.reason, 180) || "Manually blocked by Admin";
    if (!ip || ip === "unknown") {
      return c.json({ error: "Enter a valid IP address" }, 400);
    }
    const now = Date.now();
    db.prepare(
      `INSERT INTO blocked_ips (ip, reason, strikes, blocked_until, manual, last_path, created_at, updated_at)
       VALUES (?, ?, 1, ?, 1, '', ?, ?)
       ON CONFLICT(ip) DO UPDATE SET
         reason = excluded.reason,
         manual = 1,
         blocked_until = excluded.blocked_until,
         updated_at = excluded.updated_at`
    ).run(ip, reason, now + 365 * 86400_000, now, now);
    hooks?.publish?.({ type: "admins" }, { type: "admin:update", kind: "firewall" });
    return c.json({ ok: true });
  });

  app.post("/api/admin/blocked-ips/unblock", requireAuth, requireAdmin, async (c) => {
    const body = await readJsonBody(c);
    const ip = sanitizeText(body.ip, 80);
    if (!ip) {
      return c.json({ error: "IP address required" }, 400);
    }
    db.prepare("DELETE FROM blocked_ips WHERE ip = ?").run(ip);
    hooks?.publish?.({ type: "admins" }, { type: "admin:update", kind: "firewall" });
    return c.json({ ok: true });
  });

  app.post("/api/admin/purge", requireAuth, requireAdmin, (c) => {
    const summary = purgeExpiredGigs(true);
    hooks?.publish?.({ type: "all" }, { type: "admin:update", kind: "purge" });
    return c.json({ ok: true, summary });
  });

  // ================= GEMINI TRANSLATION =================
  app.post("/api/translate", requireAuth, async (c) => {
    const body = await readJsonBody(c);
    const gigId = sanitizeText(body.gigId, 60);
    const lang = sanitizeText(body.lang, 40);
    const allowedLangs = ["Chinese", "French", "German", "Spanish", "Swahili"];
    if (!gigId || !allowedLangs.includes(lang)) {
      return c.json({ error: "Invalid gig or language" }, 400);
    }

    const cached = db
      .prepare(
        "SELECT title, desc, about, expect FROM gig_translations WHERE gig_id = ? AND lang = ?"
      )
      .get(gigId, lang) as
      | { title: string; desc: string; about: string; expect: string }
      | undefined;
    if (cached) {
      return c.json(cached);
    }

    const gig = db
      .prepare("SELECT title, desc, about, expect FROM gigs WHERE id = ?")
      .get(gigId) as { title: string; desc: string; about: string; expect: string } | undefined;
    if (!gig) {
      return c.json({ error: "Gig not found" }, 404);
    }

    const ai = getAiClient(getEnv);
    if (!ai) {
      return c.json({ error: "Translation service unavailable: API key not configured." }, 503);
    }

    const model = getEnv().GEMINI_MODEL?.trim() || "gemini-4-hydrogen";

    try {
      const response = await ai.models.generateContent({
        model,
        contents:
          `Translate these job-gig fields into ${lang}. Keep it simple and clear. ` +
          JSON.stringify({
            title: gig.title,
            desc: gig.desc,
            about: gig.about || gig.desc,
            expect: gig.expect || "",
          }),
        config: {
          ...(model.startsWith("gemini-4") || model.startsWith("gemini-2.5")
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              desc: { type: Type.STRING },
              about: { type: Type.STRING },
              expect: { type: Type.STRING },
            },
            required: ["title", "desc", "about", "expect"],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? "{}").trim());
      const translated = {
        title: String(parsed.title || gig.title),
        desc: String(parsed.desc || gig.desc),
        about: String(parsed.about || gig.about),
        expect: String(parsed.expect || gig.expect),
      };

      db.prepare(
        `INSERT OR REPLACE INTO gig_translations (gig_id, lang, title, desc, about, expect, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(gigId, lang, translated.title, translated.desc, translated.about, translated.expect, Date.now());

      return c.json(translated);
    } catch (err) {
      console.error("Gemini translation error:", err instanceof Error ? err.message : "unknown");
      return c.json({ error: "Translation failed. Try again." }, 502);
    }
  });

  // Unknown API routes must always return JSON 404 (never SPA index.html)
  app.all("/api", (c) => c.json({ error: "Not found" }, 404));
  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

  return app;
}
