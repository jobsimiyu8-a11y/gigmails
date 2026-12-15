import "dotenv/config";
import express from "express";
import type { Request, Response, NextFunction } from "express";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import {
  ACCESS_DURATION_MS,
  ADM,
  CAT2,
  DOM,
  GIGMAILS_INBOX,
  PAYMENT_PLANS,
  PROH,
  REG,
  ST,
  TODAY,
  getGigOwnerAddress,
  isGigOrJobRelated,
  isPro,
  type GigRecord,
  type PlanTypeId,
} from "./src/shared/gigmailsData.ts";
import {
  db,
  hashPassword,
  hashToken,
  initSchema,
  processScheduledAndSnoozed,
  purgeExpiredGigs,
  seedInitialData,
  verifyPassword,
} from "./server/db.ts";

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

interface AuthedUser {
  email: string;
  name: string;
  gender: string;
  admin: boolean;
}

interface AuthedRequest extends Request {
  user?: AuthedUser;
  tokenHash?: string;
}

function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || "unknown";
}

function sanitizeText(val: unknown, maxLen = 2000): string {
  if (typeof val !== "string") return "";
  return val.trim().slice(0, maxLen);
}

function screenContent(text: string, regConfirmed = false): string {
  if (PROH.test(text)) {
    return "Blocked: this matches a prohibited gig type. See More ▸ Prohibited gigs.";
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

function createSession(email: string): string {
  const token = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashToken(token);
  const now = Date.now();
  const expiresAt = now + 7 * 86400 * 1000;
  db.prepare(
    "INSERT INTO sessions (token_hash, user_email, expires_at, created_at) VALUES (?, ?, ?, ?)"
  ).run(tokenHash, email, expiresAt, now);
  return token;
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
  if (prefs.categories.length > 0 && !prefs.categories.includes(gig.cat)) {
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
  if (prefs.categories.includes(gig.cat)) reasons.push(`Category: ${gig.cat}`);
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

function notifyMatchingUsersForGig(gig: {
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
}): number {
  if (gig.publish_status && gig.publish_status !== "published") return 0;
  if (gig.spam_routed) return 0;

  const watchers = db
    .prepare(
      `SELECT email, alert_prefs_json, loc_filter_json, saved_searches_json
       FROM users
       WHERE suspended = 0 AND email != ? AND email != 'system@gigmails.com'`
    )
    .all(gig.owner_email) as {
    email: string;
    alert_prefs_json: string;
    loc_filter_json: string;
    saved_searches_json: string;
  }[];

  let sent = 0;
  for (const w of watchers) {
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

    const ok = notifyUser(
      w.email,
      `${gig.emp} posted "${gig.title}" (${gig.cat}) in ${gig.loc} for ${gig.work_date} at KSh ${gig.pay.toLocaleString()}. Match reason: ${reason}.`,
      {
        category: "gig_match",
        subject: `New Gig Match: ${gig.title} · KSh ${gig.pay.toLocaleString()}`,
        gigId: gig.id,
        senderEmail: "alerts@gigmails.com",
        skipPrefCheck: true,
      }
    );
    if (ok) sent += 1;
  }
  return sent;
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || "";
  const match = header.match(/^Bearer\s+([a-f0-9]{64})$/i);
  if (!match) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const tokenHash = hashToken(match[1]);
  const now = Date.now();
  const row = db
    .prepare(
      `SELECT u.email, u.name, u.gender, u.is_admin, u.suspended
       FROM sessions s
       JOIN users u ON u.email = s.user_email
       WHERE s.token_hash = ? AND s.expires_at > ?`
    )
    .get(tokenHash, now) as
    | { email: string; name: string; gender: string; is_admin: number; suspended: number }
    | undefined;

  if (!row) {
    res.status(401).json({ error: "Session expired or invalid" });
    return;
  }
  if (row.suspended) {
    res.status(403).json({ error: "This account is suspended by an admin." });
    return;
  }
  req.user = {
    email: row.email,
    name: row.name,
    gender: row.gender,
    admin: row.is_admin === 1 && row.email === ADM,
  };
  req.tokenHash = tokenHash;
  next();
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user?.admin || req.user.email !== ADM) {
    res.status(403).json({ error: "Admin access required" });
    return;
  }
  next();
}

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
  };
}

function getGigAvailStatus(gig: {
  cancelled: number;
  work_date: string;
  total: number;
  taken: number;
}): string {
  if (gig.cancelled) return "CANCELLED";
  if (gig.work_date < TODAY) return "EXPIRED";
  const rem = gig.total - gig.taken;
  if (rem <= 0) return "FULL";
  if (rem === 1 && gig.total > 1) return "LIMITED";
  return "AVAILABLE";
}

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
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

// Simple in-memory rate limit for auth endpoints
const authRateMap = new Map<string, { count: number; resetAt: number }>();
function checkAuthRateLimit(req: Request, res: Response): boolean {
  const ip = getClientIp(req);
  const now = Date.now();
  const entry = authRateMap.get(ip);
  if (!entry || now > entry.resetAt) {
    authRateMap.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  entry.count += 1;
  if (entry.count > 40) {
    res.status(429).json({ error: "Too many requests. Please wait a moment." });
    return false;
  }
  return true;
}

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "64kb" }));

// Health check
app.get("/api/health", (_req, res) => {
  const stats = db.prepare("SELECT value FROM system_settings WHERE key = 'last_purge_stats'").get() as
    | { value: string }
    | undefined;
  res.json({
    ok: true,
    retentionDays: 45,
    lastPurge: stats ? JSON.parse(stats.value) : null,
  });
});

// ================= AUTH ROUTES =================
app.post("/api/auth/lookup", (req, res) => {
  if (!checkAuthRateLimit(req, res)) return;
  let u = sanitizeText(req.body?.input, 120).toLowerCase();
  u = u.replace("@gigsmail.com", DOM);
  if (!u) {
    res.status(400).json({ error: "Enter your email or username" });
    return;
  }
  if (u.includes("@") && !u.endsWith(DOM) && u !== ADM) {
    res.status(400).json({ error: `Use your ${DOM} address` });
    return;
  }
  if (!u.includes("@")) u += DOM;

  if (u === ADM) {
    const envPass = process.env.ADMIN_PASSCODE?.trim();
    const adminRow = db
      .prepare("SELECT password_hash, suspended FROM users WHERE email = ?")
      .get(ADM) as { password_hash: string; suspended: number } | undefined;
    if (adminRow?.suspended) {
      res.status(403).json({ error: "This account is suspended by an admin." });
      return;
    }
    const needsAdminSetup = !envPass && (!adminRow || !adminRow.password_hash);
    res.json({ email: ADM, username: ADM, needsAdminSetup });
    return;
  }

  const user = db
    .prepare("SELECT email, suspended FROM users WHERE email = ?")
    .get(u) as { email: string; suspended: number } | undefined;
  if (!user) {
    res.status(404).json({ error: "Couldn’t find your Gigmails Account" });
    return;
  }
  if (user.suspended) {
    res.status(403).json({ error: "This account is suspended by an admin." });
    return;
  }
  res.json({ email: u, username: u.replace(DOM, ""), needsAdminSetup: false });
});

app.post("/api/auth/login", (req, res) => {
  if (!checkAuthRateLimit(req, res)) return;
  const email = sanitizeText(req.body?.email, 120).toLowerCase();
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!email || !password) {
    res.status(400).json({ error: "Enter your password" });
    return;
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
    res.status(401).json({ error: "Couldn’t find your Gigmails Account" });
    return;
  }
  if (user.suspended) {
    res.status(403).json({ error: "This account is suspended by an admin." });
    return;
  }

  if (email === ADM) {
    const envPass = process.env.ADMIN_PASSCODE?.trim();
    if (envPass) {
      const envBuf = Buffer.from(envPass, "utf8");
      const pwdBuf = Buffer.from(password, "utf8");
      if (envBuf.length !== pwdBuf.length || !crypto.timingSafeEqual(envBuf, pwdBuf)) {
        res.status(401).json({ error: "Wrong password. Try again." });
        return;
      }
    } else {
      if (!user.password_hash) {
        res.status(409).json({ error: "Admin password not yet claimed. Use setup form." });
        return;
      }
      if (!verifyPassword(password, user.salt, user.password_hash)) {
        res.status(401).json({ error: "Wrong password. Try again." });
        return;
      }
    }
  } else {
    if (!verifyPassword(password, user.salt, user.password_hash)) {
      res.status(401).json({ error: "Wrong password. Try again." });
      return;
    }
  }

  const token = createSession(user.email);
  res.json({
    token,
    user: {
      email: user.email,
      name: user.name,
      gender: user.gender,
      admin: user.is_admin === 1 && user.email === ADM,
    },
  });
});

app.post("/api/auth/admin-claim", (req, res) => {
  if (!checkAuthRateLimit(req, res)) return;
  const email = sanitizeText(req.body?.email, 120).toLowerCase();
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const confirm = typeof req.body?.confirm === "string" ? req.body.confirm : "";

  if (email !== ADM) {
    res.status(403).json({ error: "Reserved for primary admin account only." });
    return;
  }
  if (process.env.ADMIN_PASSCODE?.trim()) {
    res.status(403).json({ error: "Admin passcode is already managed via environment secrets." });
    return;
  }
  if (password.length < 8 || !/[a-z]/i.test(password) || !/\d/.test(password)) {
    res.status(400).json({ error: "Password needs 8+ characters with a letter and a number" });
    return;
  }
  if (password !== confirm) {
    res.status(400).json({ error: "Passwords don’t match" });
    return;
  }

  const salt = crypto.randomBytes(16).toString("hex");
  const pwdHash = hashPassword(password, salt);

  const result = db
    .prepare(
      `UPDATE users SET salt = ?, password_hash = ?
       WHERE email = ? AND (password_hash = '' OR password_hash IS NULL)`
    )
    .run(salt, pwdHash, ADM);

  if (Number(result.changes) === 0) {
    res.status(409).json({ error: "Admin password has already been claimed." });
    return;
  }

  const token = createSession(ADM);
  res.json({
    token,
    user: { email: ADM, name: "Admin", gender: "", admin: true },
  });
});

app.post("/api/auth/suggest", (req, res) => {
  const c = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
  const a = c(sanitizeText(req.body?.firstName, 40));
  const b = c(sanitizeText(req.body?.lastName, 40));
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
  res.json({ suggestions: out });
});

app.post("/api/auth/register", (req, res) => {
  if (!checkAuthRateLimit(req, res)) return;
  const firstName = sanitizeText(req.body?.firstName, 60);
  const lastName = sanitizeText(req.body?.lastName, 60);
  const gender = sanitizeText(req.body?.gender, 20);
  const username = sanitizeText(req.body?.username, 60).toLowerCase();
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const confirm = typeof req.body?.confirm === "string" ? req.body.confirm : "";

  if (username === ADM) {
    res.status(400).json({ error: "That address is reserved. Sign in instead." });
    return;
  }
  if (!firstName) {
    res.status(400).json({ error: "Enter your first name" });
    return;
  }
  if (gender !== "Male" && gender !== "Female") {
    res.status(400).json({ error: "Select your gender" });
    return;
  }
  if (!/^[a-z0-9]+(\.[a-z0-9]+)*$/.test(username) || username.length < 6 || username.length > 30) {
    res.status(400).json({ error: "Username: 6–30 letters, numbers or single periods" });
    return;
  }

  const email = username + DOM;
  const existing = db.prepare("SELECT email FROM users WHERE email = ?").get(email);
  if (existing) {
    const suggestion = username + (10 + Math.floor(Math.random() * 90));
    res.status(409).json({ error: `That username is taken. Try ${suggestion}` });
    return;
  }

  if (password.length < 8 || !/[a-z]/i.test(password) || !/\d/.test(password)) {
    res.status(400).json({ error: "Password needs 8+ characters with a letter and a number" });
    return;
  }
  if (password !== confirm) {
    res.status(400).json({ error: "Passwords don’t match" });
    return;
  }

  const fullName = `${firstName} ${lastName}`.trim();
  const salt = crypto.randomBytes(16).toString("hex");
  const pwdHash = hashPassword(password, salt);
  const now = Date.now();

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
    .all(TODAY) as {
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

  const token = createSession(email);
  res.status(201).json({
    token,
    user: { email, name: fullName, gender, admin: false },
  });
});

app.get("/api/auth/me", requireAuth, (req: AuthedRequest, res) => {
  res.json({ user: req.user });
});

app.post("/api/auth/logout", requireAuth, (req: AuthedRequest, res) => {
  if (req.tokenHash) {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(req.tokenHash);
  }
  res.json({ ok: true });
});

// ================= STATE HYDRATION =================
app.get("/api/state", requireAuth, (req: AuthedRequest, res) => {
  purgeExpiredGigs();
  processScheduledAndSnoozed();
  const u = req.user!;
  const payStatus = isUserPaid(u.email, u.admin);

  const gigRows = db
    .prepare(
      u.admin
        ? `SELECT * FROM gigs
           WHERE (publish_status = 'published' OR owner_email = ?)
             AND (spam_routed = 0 OR owner_email = ? OR owner_email = 'system@gigmails.com')
           ORDER BY work_date ASC, start_hour ASC`
        : `SELECT * FROM gigs
           WHERE removed_by_admin = 0
             AND (publish_status = 'published' OR owner_email = ?)
             AND (spam_routed = 0 OR owner_email = ? OR owner_email = 'system@gigmails.com')
           ORDER BY work_date ASC, start_hour ASC`
    )
    .all(u.email, u.email) as Record<string, unknown>[];

  // Ensure non-gig auto-routed spam entries appear in user's private Spam box by default unless restored or deleted
  const existingFlags = db
    .prepare("SELECT gig_id FROM user_gig_flags WHERE user_email = ?")
    .all(u.email) as { gig_id: string }[];
  const flaggedSet = new Set(existingFlags.map((f) => f.gig_id));
  const spamBootStmt = db.prepare(
    `INSERT OR IGNORE INTO user_gig_flags (user_email, gig_id, starred, snoozed_until, in_trash, trashed_at, in_spam, spam_at, is_read, label)
     VALUES (?, ?, 0, 0, 0, 0, 1, ?, 0, '')`
  );
  for (const r of gigRows) {
    if (Number(r.spam_routed || 0) === 1 && !flaggedSet.has(String(r.id))) {
      spamBootStmt.run(u.email, String(r.id), Number(r.spam_at || Date.now()));
    }
  }

  const gigs = gigRows.map((r) => mapGigRow(r, u.email, payStatus.paid));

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
    .prepare("SELECT * FROM user_gig_flags WHERE user_email = ?")
    .all(u.email) as {
    gig_id: string;
    starred: number;
    snoozed_until: number;
    in_trash: number;
    in_spam: number;
    is_read: number;
    label: string;
  }[];

  const stars: string[] = [];
  const snz: Record<string, number> = {};
  const trash: string[] = [];
  const purgedForever = new Set<string>();
  const spam: string[] = [];
  const read: string[] = [];
  const labels: Record<string, string> = {};

  for (const f of flagRows) {
    if (f.in_trash === 2) {
      purgedForever.add(f.gig_id);
      continue;
    }
    if (f.starred) stars.push(f.gig_id);
    if (f.snoozed_until > Date.now()) snz[f.gig_id] = f.snoozed_until;
    if (f.in_trash === 1) trash.push(f.gig_id);
    if (f.in_spam) spam.push(f.gig_id);
    if (f.is_read) read.push(f.gig_id);
    if (f.label) labels[f.gig_id] = f.label;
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
  const contacts = contactRows.map((c) => c.employer_name);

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
  const custom = customRows.map((c) => ({
    id: c.id,
    n: c.name,
    sc: c.super_cat,
    ds: c.description,
    py: c.pay,
    st: c.status,
  }));

  const approvedTypes = db
    .prepare(
      "SELECT name, description, super_cat FROM custom_gig_types WHERE status = 'Approved' ORDER BY created_at ASC"
    )
    .all() as { name: string; description: string; super_cat: string }[];

  const verRows = db.prepare("SELECT employer_name FROM verified_employers").all() as {
    employer_name: string;
  }[];
  const removedRows = db
    .prepare("SELECT id FROM gigs WHERE removed_by_admin = 1")
    .all() as { id: string }[];
  const paynumRow = db
    .prepare("SELECT value FROM system_settings WHERE key = 'paynum'")
    .get() as { value: string } | undefined;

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

  const unreadRow = db
    .prepare("SELECT COUNT(*) as c FROM notifications WHERE to_email = ? AND is_read = 0")
    .get(u.email) as { c: number };

  const rawPlan = userRow?.sub_plan === "Business" ? "Business" : "Worker";
  const subUntil = Number(userRow?.sub_until || 0);
  const businessActive = u.admin || (rawPlan === "Business" && subUntil > Date.now());
  const effectiveSubPlan = businessActive ? "Business" : "Worker";

  res.json({
    gigs: visibleGigs,
    state: {
      stars,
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
      removed: removedRows.map((r) => r.id),
      ver: verRows.map((v) => v.employer_name),
      types: approvedTypes.map((t) => ({ n: t.name, ds: t.description, sc: t.super_cat })),
      paynum: paynumRow?.value || "",
    },
    access: {
      paid: payStatus.paid,
      until: payStatus.until,
      subPlan: effectiveSubPlan,
      subUntil,
      businessActive,
      payments: myPayments.map((p) => ({
        id: p.id,
        phone: p.phone,
        code: p.code,
        day: p.pay_day,
        st: p.status,
        until: p.until_ts,
        planType: p.plan_type || "worker",
        amount: Number(p.amount || 10),
        cycle: p.billing_cycle || "12h",
      })),
    },
    unreadNotifications: unreadRow.c,
  });
});

// ================= GIGS & COMPOSE =================
app.post("/api/gigs", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const b = req.body || {};

  const kind = ["task", "offer", "wanted", "advert"].includes(b.kind)
    ? String(b.kind)
    : "task";

  if (kind === "advert" && !isBusinessActive(u.email, u.admin).active) {
    res.status(402).json({
      error:
        "Business Plan (KSh 299/month or KSh 3,588/year) is required for general advert posting.",
    });
    return;
  }

  const title = sanitizeText(b.title, 180);
  const emp = sanitizeText(b.emp, 120);
  const cat = sanitizeText(b.cat, 100) || "Other Gigs";
  const rawTotal = Number(b.total);
  const total = kind === "advert" ? (Number.isFinite(rawTotal) && rawTotal >= 1 ? rawTotal : 1) : rawTotal;
  const rawPay = Number(b.pay);
  const pay = kind === "advert" ? (Number.isFinite(rawPay) && rawPay >= 0 ? rawPay : 0) : rawPay;
  const basis =
    sanitizeText(b.basis, 50) || (kind === "advert" ? "advert" : "fixed assignment");
  const date = sanitizeText(b.date, 20) || (kind === "advert" ? TODAY : "");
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
  // All composed GigMails & Business adverts are strictly public inside their category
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
  if (!date || date < TODAY) errors.push("a date from today");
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
    res.status(400).json({ error: "Please add: " + errors.join(", ") });
    return;
  }

  const bad = screenContent(`${title} ${desc} ${skills} ${about} ${expect}`, regConfirmed);
  if (bad === "REG_CONFIRM_REQUIRED") {
    res.status(400).json({ error: "Cancelled: licence confirmation required.", code: "REG_CONFIRM" });
    return;
  }
  if (bad) {
    res.status(400).json({ error: bad });
    return;
  }

  const id = (kind === "advert" ? "AD-" : "G-") + Date.now().toString(36).toUpperCase();
  const fullLoc = `${estate}, ${town}, ${county}${streetLoc ? ` (${streetLoc})` : ""}`;
  const endHour = (((st + hrs) % 24) + 24) % 24;
  const now = Date.now();
  const scheduledAtRaw = Number(b.scheduledAt || 0);
  const isScheduled = Number.isFinite(scheduledAtRaw) && scheduledAtRaw > now + 30_000;
  const publishStatus = isScheduled ? "scheduled" : "published";
  const scheduledAt = isScheduled ? Math.round(scheduledAtRaw) : 0;
  const relevanceText = `${title} ${desc} ${skills} ${about} ${expect}`;
  // General adverts (Business Plan) are allowed non-gig content; standard compose must be gig/job related
  const spamRouted = kind === "advert" ? false : !isGigOrJobRelated(relevanceText, cat);

  db.prepare(`
    INSERT INTO gigs (
      id, owner_email, kind, cat, emp, title, desc, loc, country, county, town, estate,
      work_date, start_hour, end_hour, hrs, pay, basis, total, taken, skills, exp, docs,
      deadline, verified, rating, terms, contact, about, expect, vis, is_sample, cancelled,
      removed_by_admin, recipient_email, scheduled_at, publish_status, spam_routed, spam_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?)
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
    now
  );

  if (spamRouted) {
    db.prepare(
      `INSERT OR REPLACE INTO user_gig_flags (user_email, gig_id, starred, snoozed_until, in_trash, trashed_at, in_spam, spam_at, is_read, label)
       VALUES (?, ?, 0, 0, 0, 0, 1, ?, 0, 'Non-gig filtered')`
    ).run(u.email, id, now);
  } else if (publishStatus === "published") {
    notifyMatchingUsersForGig({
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
    });
  }

  if (Number.isInteger(b.draftId)) {
    db.prepare("DELETE FROM drafts WHERE id = ? AND user_email = ?").run(b.draftId, u.email);
  }

  res.status(201).json({
    id,
    recipient: GIGMAILS_INBOX,
    publishStatus,
    scheduledAt,
    spamRouted,
  });
});

app.post("/api/gigs/:id/publish-now", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const gigId = sanitizeText(req.params.id, 60);
  const row = db
    .prepare("SELECT * FROM gigs WHERE id = ?")
    .get(gigId) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: "Gig not found" });
    return;
  }
  if (String(row.owner_email) !== u.email && !u.admin) {
    res.status(403).json({ error: "Only the gig owner can send this now" });
    return;
  }
  db.prepare("UPDATE gigs SET publish_status = 'published', scheduled_at = 0 WHERE id = ?").run(gigId);
  notifyMatchingUsersForGig({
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
  });
  res.json({ ok: true });
});

app.post("/api/gigs/:id/unschedule", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const gigId = sanitizeText(req.params.id, 60);
  const row = db
    .prepare("SELECT * FROM gigs WHERE id = ?")
    .get(gigId) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: "Gig not found" });
    return;
  }
  if (String(row.owner_email) !== u.email && !u.admin) {
    res.status(403).json({ error: "Only the gig owner can unschedule" });
    return;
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
  const ins = db
    .prepare("INSERT INTO drafts (user_email, data_json, updated_at) VALUES (?, ?, ?)")
    .run(u.email, JSON.stringify(draftData).slice(0, 8000), Date.now());
  db.prepare("DELETE FROM gigs WHERE id = ?").run(gigId);
  res.json({ ok: true, draftId: Number(ins.lastInsertRowid) });
});

app.post("/api/gigs/:id/cancel", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const gigId = sanitizeText(req.params.id, 60);
  const row = db.prepare("SELECT owner_email FROM gigs WHERE id = ?").get(gigId) as
    | { owner_email: string }
    | undefined;
  if (!row) {
    res.status(404).json({ error: "Gig not found" });
    return;
  }
  if (row.owner_email !== u.email && !u.admin) {
    res.status(403).json({ error: "Only the gig owner can cancel this gig" });
    return;
  }
  db.prepare("UPDATE gigs SET cancelled = 1 WHERE id = ?").run(gigId);
  res.json({ ok: true });
});

// ================= GIG FLAGS & BATCH =================
function upsertFlag(
  email: string,
  gigId: string,
  patch: Partial<{
    starred: number;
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
        snoozed_until: number;
        in_trash: number;
        trashed_at: number;
        in_spam: number;
        spam_at: number;
        is_read: number;
        label: string;
      }
    | undefined;

  const next = {
    starred: patch.starred ?? cur?.starred ?? 0,
    snoozed_until: patch.snoozed_until ?? cur?.snoozed_until ?? 0,
    in_trash: patch.in_trash ?? cur?.in_trash ?? 0,
    trashed_at: patch.trashed_at ?? cur?.trashed_at ?? 0,
    in_spam: patch.in_spam ?? cur?.in_spam ?? 0,
    spam_at: patch.spam_at ?? cur?.spam_at ?? 0,
    is_read: patch.is_read ?? cur?.is_read ?? 0,
    label: patch.label ?? cur?.label ?? "",
  };

  db.prepare(
    `INSERT INTO user_gig_flags (user_email, gig_id, starred, snoozed_until, in_trash, trashed_at, in_spam, spam_at, is_read, label)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_email, gig_id) DO UPDATE SET
       starred = excluded.starred,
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
    next.snoozed_until,
    next.in_trash,
    next.trashed_at,
    next.in_spam,
    next.spam_at,
    next.is_read,
    next.label
  );
}

app.post("/api/gigs/:id/flag", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const gigId = sanitizeText(req.params.id, 60);
  const exists = db.prepare("SELECT id, owner_email, is_sample FROM gigs WHERE id = ?").get(gigId) as
    | { id: string; owner_email: string; is_sample: number }
    | undefined;
  if (!exists) {
    res.status(404).json({ error: "Gig not found" });
    return;
  }

  const action = sanitizeText(req.body?.action, 30);
  const cur = db
    .prepare("SELECT * FROM user_gig_flags WHERE user_email = ? AND gig_id = ?")
    .get(u.email, gigId) as { starred?: number } | undefined;

  if (action === "star") {
    upsertFlag(u.email, gigId, { starred: cur?.starred ? 0 : 1 });
  } else if (action === "snooze") {
    const customUntil = Number(req.body?.snoozeUntil || 0);
    let until = 0;
    if (Number.isFinite(customUntil) && customUntil > Date.now()) {
      until = Math.min(Date.now() + 30 * 864e5, Math.round(customUntil));
    } else {
      const days = Math.min(30, Math.max(1, Number(req.body?.days) || 1));
      until = Date.now() + days * 864e5;
    }
    upsertFlag(u.email, gigId, { snoozed_until: until });
  } else if (action === "unsnooze") {
    upsertFlag(u.email, gigId, { snoozed_until: 0, is_read: 0 });
  } else if (action === "spam") {
    upsertFlag(u.email, gigId, { in_spam: 1, spam_at: Date.now(), in_trash: 0, trashed_at: 0 });
  } else if (action === "unspam") {
    upsertFlag(u.email, gigId, { in_spam: 0, spam_at: 0, in_trash: 0 });
  } else if (action === "trash") {
    upsertFlag(u.email, gigId, { in_trash: 1, in_spam: 0, spam_at: 0, trashed_at: Date.now() });
  } else if (action === "untrash") {
    upsertFlag(u.email, gigId, { in_trash: 0, trashed_at: 0, in_spam: 0, spam_at: 0 });
  } else if (action === "deleteForever") {
    if (exists.owner_email === u.email && exists.is_sample === 0) {
      db.prepare("DELETE FROM gigs WHERE id = ?").run(gigId);
    } else {
      upsertFlag(u.email, gigId, {
        in_trash: 2,
        in_spam: 0,
        spam_at: 0,
        starred: 0,
        snoozed_until: 0,
      });
    }
  } else if (action === "read") {
    upsertFlag(u.email, gigId, { is_read: 1 });
  } else if (action === "label") {
    upsertFlag(u.email, gigId, { label: sanitizeText(req.body?.label, 60) });
  } else {
    res.status(400).json({ error: "Invalid flag action" });
    return;
  }

  res.json({ ok: true });
});

app.post("/api/gigs/batch", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const action = sanitizeText(req.body?.action, 20);
  const ids = Array.isArray(req.body?.ids)
    ? req.body.ids.map((x: unknown) => sanitizeText(x, 60)).filter(Boolean).slice(0, 200)
    : [];

  if (!ids.length) {
    res.json({ ok: true });
    return;
  }

  const now = Date.now();
  const existsStmt = db.prepare("SELECT id, owner_email, is_sample FROM gigs WHERE id = ?");
  db.exec("BEGIN");
  try {
    for (const id of ids) {
      const g = existsStmt.get(id) as { id: string; owner_email: string; is_sample: number } | undefined;
      if (!g) continue;
      if (action === "b-star") upsertFlag(u.email, id, { starred: 1 });
      else if (action === "b-unstar") upsertFlag(u.email, id, { starred: 0 });
      else if (action === "b-snz") upsertFlag(u.email, id, { snoozed_until: now + 864e5 });
      else if (action === "b-unsnz") upsertFlag(u.email, id, { snoozed_until: 0, is_read: 0 });
      else if (action === "b-spam")
        upsertFlag(u.email, id, { in_spam: 1, spam_at: now, in_trash: 0, trashed_at: 0 });
      else if (action === "b-unspam")
        upsertFlag(u.email, id, { in_spam: 0, spam_at: 0, in_trash: 0 });
      else if (action === "b-trash")
        upsertFlag(u.email, id, { in_trash: 1, in_spam: 0, spam_at: 0, trashed_at: now });
      else if (action === "b-res")
        upsertFlag(u.email, id, { in_trash: 0, trashed_at: 0, in_spam: 0, spam_at: 0 });
      else if (action === "b-del") {
        if (g.owner_email === u.email && g.is_sample === 0) {
          db.prepare("DELETE FROM gigs WHERE id = ?").run(id);
        } else {
          upsertFlag(u.email, id, {
            in_trash: 2,
            in_spam: 0,
            spam_at: 0,
            starred: 0,
            snoozed_until: 0,
          });
        }
      } else if (action === "b-read") upsertFlag(u.email, id, { is_read: 1 });
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  res.json({ ok: true });
});

// ================= APPLICATIONS & MESSAGES =================
app.post("/api/gigs/:id/apply", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const gigId = sanitizeText(req.params.id, 60);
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
      }
    | undefined;

  if (!gig) {
    res.status(404).json({ error: "Gig not found" });
    return;
  }
  if (gig.owner_email === u.email) {
    res.status(400).json({ error: "You cannot apply to your own gig" });
    return;
  }

  const av = getGigAvailStatus(gig);
  if (av !== "AVAILABLE" && av !== "LIMITED") {
    res.status(400).json({ error: "This gig is no longer open" });
    return;
  }

  const payStatus = isUserPaid(u.email, u.admin);
  if (!payStatus.paid && gig.kind === "task") {
    res.status(402).json({ error: "Pay KSh 10 to unlock replies for today" });
    return;
  }

  const existing = db
    .prepare("SELECT id FROM applications WHERE gig_id = ? AND user_email = ?")
    .get(gigId, u.email);
  if (existing) {
    res.status(409).json({ error: "You have already applied to this gig" });
    return;
  }

  const off = gig.kind === "offer" || gig.kind === "wanted" || gig.kind === "advert";
  const why = sanitizeText(req.body?.why, 1000);
  const skills = off ? "" : sanitizeText(req.body?.skills, 250);
  const licence = sanitizeText(req.body?.licence, 120);
  const q1 = Boolean(req.body?.q1);
  const q2 = Boolean(req.body?.q2);
  const q3 = Boolean(req.body?.q3);

  if (why.length < (off ? 10 : 20)) {
    res.status(400).json({
      error:
        gig.kind === "advert"
          ? "Write your inquiry to the advertiser (10+ characters)"
          : off
          ? "Say what you need, when and where"
          : "Explain why you are suitable (20+ characters)",
    });
    return;
  }
  if (!off) {
    if (skills.length < 3) {
      res.status(400).json({ error: "List your simple skills" });
      return;
    }
    if (isPro(gig) && !licence) {
      res.status(400).json({ error: "Professional gig: enter your licence or certificate number" });
      return;
    }
    if (!q1 || !q2 || !q3) {
      res.status(400).json({ error: "Please confirm you will be clean and well kempt, polite, and keep time" });
      return;
    }
  }

  const bad = screenContent(`${why} ${skills}`, true);
  if (bad) {
    res.status(400).json({ error: bad });
    return;
  }

  const now = Date.now();
  const displayTime = new Date(now).toLocaleString();
  const fullGig = db
    .prepare("SELECT title, owner_email FROM gigs WHERE id = ?")
    .get(gigId) as { title: string; owner_email: string };
  const targetOwner = fullGig?.owner_email || "system@gigmails.com";

  db.exec("BEGIN");
  try {
    db.prepare(
      `INSERT INTO applications (gig_id, user_email, status, log_json, why, skills, licence, created_at, updated_at)
       VALUES (?, ?, 'Submitted', '["Submitted"]', ?, ?, ?, ?, ?)`
    ).run(gigId, u.email, why, skills, licence, now, now);

    // Deliver the application message directly to the gig owner's inbox thread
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
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  res.status(201).json({
    ok: true,
    message:
      gig.kind === "advert"
        ? "Inquiry sent privately to advertiser's inbox. See Outbox."
        : off
        ? "Booking sent to owner's inbox. See Outbox."
        : "Reply sent to owner's inbox. See Outbox.",
  });
});

app.post("/api/gigs/:id/application/advance", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const gigId = sanitizeText(req.params.id, 60);
  const requestedApplicant = sanitizeText(req.body?.applicantEmail, 120).toLowerCase();

  const gig = db.prepare("SELECT * FROM gigs WHERE id = ?").get(gigId) as
    | { id: string; owner_email: string; title: string; pay: number; total: number; taken: number; work_date: string; start_hour: number; hrs: number }
    | undefined;
  if (!gig) {
    res.status(404).json({ error: "Gig not found" });
    return;
  }

  const targetEmail =
    requestedApplicant && (gig.owner_email === u.email || u.admin)
      ? requestedApplicant
      : u.email;

  const appRow = db
    .prepare("SELECT * FROM applications WHERE gig_id = ? AND user_email = ?")
    .get(gigId, targetEmail) as
    | { id: number; status: string; log_json: string }
    | undefined;

  if (!appRow) {
    res.status(404).json({ error: "Application not found" });
    return;
  }

  const idx = ST.indexOf(appRow.status);
  const nextStatus = ST[idx + 1];
  if (!nextStatus) {
    res.json({ ok: true, status: appRow.status });
    return;
  }

  const log: string[] = JSON.parse(appRow.log_json || '["Submitted"]');
  const now = Date.now();
  let warning = "";

  db.exec("BEGIN");
  try {
    if (nextStatus === "Accepted") {
      if (gig.total - gig.taken <= 0) {
        db.prepare("UPDATE applications SET status = 'Rejected', updated_at = ? WHERE id = ?").run(
          now,
          appRow.id
        );
        db.exec("COMMIT");
        res.status(409).json({
          error: "Can’t confirm: this gig is already full.",
          rejected: true,
        });
        return;
      }
      db.prepare("UPDATE gigs SET taken = taken + 1 WHERE id = ?").run(gigId);

      // Check schedule overlap conflict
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
        TODAY,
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
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  res.json({ ok: true, status: nextStatus, warning });
});

app.post("/api/gigs/:id/application/reject", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const gigId = sanitizeText(req.params.id, 60);
  const requestedApplicant = sanitizeText(req.body?.applicantEmail, 120).toLowerCase();
  const gig = db.prepare("SELECT owner_email, title FROM gigs WHERE id = ?").get(gigId) as
    | { owner_email: string; title: string }
    | undefined;
  const targetEmail =
    requestedApplicant && gig && (gig.owner_email === u.email || u.admin)
      ? requestedApplicant
      : u.email;
  const appRow = db
    .prepare("SELECT id, status FROM applications WHERE gig_id = ? AND user_email = ?")
    .get(gigId, targetEmail) as { id: number; status: string } | undefined;
  if (!appRow) {
    res.status(404).json({ error: "Application not found" });
    return;
  }
  if (ST.indexOf(appRow.status) > 2) {
    res.status(400).json({ error: "Cannot reject after acceptance" });
    return;
  }
  const now = Date.now();
  db.prepare("UPDATE applications SET status = 'Rejected', updated_at = ? WHERE id = ?").run(
    now,
    appRow.id
  );
  if (gig) {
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
  }
  res.json({ ok: true });
});

app.post("/api/gigs/:id/application/withdraw", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const gigId = sanitizeText(req.params.id, 60);
  const appRow = db
    .prepare("SELECT id, status FROM applications WHERE gig_id = ? AND user_email = ?")
    .get(gigId, u.email) as { id: number; status: string } | undefined;
  if (!appRow) {
    res.status(404).json({ error: "Application not found" });
    return;
  }
  const gig = db.prepare("SELECT title, owner_email FROM gigs WHERE id = ?").get(gigId) as
    | { title: string; owner_email: string }
    | undefined;
  const now = Date.now();
  db.exec("BEGIN");
  try {
    if (ST.indexOf(appRow.status) >= 3) {
      db.prepare("UPDATE gigs SET taken = MAX(0, taken - 1) WHERE id = ?").run(gigId);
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
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  res.json({ ok: true });
});

app.post("/api/gigs/:id/messages", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const gigId = sanitizeText(req.params.id, 60);
  const gig = db.prepare("SELECT id, owner_email, kind, title FROM gigs WHERE id = ?").get(gigId) as
    | { id: string; owner_email: string; kind: string; title: string }
    | undefined;
  if (!gig) {
    res.status(404).json({ error: "Gig not found" });
    return;
  }

  const payStatus = isUserPaid(u.email, u.admin);
  if (!payStatus.paid && gig.kind === "task" && gig.owner_email !== u.email) {
    res.status(402).json({ error: "Pay KSh 10 to unlock replies for today" });
    return;
  }

  const body = sanitizeText(req.body?.message, 1000);
  if (!body) {
    res.status(400).json({ error: "Message cannot be empty" });
    return;
  }
  const bad = screenContent(body, true);
  if (bad) {
    res.status(400).json({ error: bad });
    return;
  }

  let recipientEmail = gig.owner_email;
  if (gig.owner_email === u.email) {
    const reqTarget = sanitizeText(req.body?.recipientEmail, 120).toLowerCase();
    if (reqTarget && reqTarget !== u.email) {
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
  const displayTime = new Date(now).toLocaleString();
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
  }

  res.status(201).json({
    ok: true,
    m: body,
    t: displayTime,
    senderEmail: u.email,
    senderName: u.name,
    recipientEmail,
  });
});

// ================= DRAFTS, CONTACTS, CATALOGUE =================
app.post("/api/drafts", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const draftId = Number.isInteger(req.body?.id) ? Number(req.body.id) : null;
  const data = req.body?.data && typeof req.body.data === "object" ? req.body.data : {};
  const json = JSON.stringify(data).slice(0, 8000);
  const now = Date.now();

  if (draftId !== null) {
    const upd = db
      .prepare("UPDATE drafts SET data_json = ?, updated_at = ? WHERE id = ? AND user_email = ?")
      .run(json, now, draftId, u.email);
    if (Number(upd.changes) > 0) {
      res.json({ id: draftId });
      return;
    }
  }
  const ins = db
    .prepare("INSERT INTO drafts (user_email, data_json, updated_at) VALUES (?, ?, ?)")
    .run(u.email, json, now);
  res.status(201).json({ id: Number(ins.lastInsertRowid) });
});

app.delete("/api/drafts/:id", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const draftId = Number(req.params.id);
  if (!Number.isInteger(draftId)) {
    res.status(400).json({ error: "Invalid draft id" });
    return;
  }
  db.prepare("DELETE FROM drafts WHERE id = ? AND user_email = ?").run(draftId, u.email);
  res.json({ ok: true });
});

app.post("/api/contacts/toggle", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const employer = sanitizeText(req.body?.employer, 120);
  if (!employer) {
    res.status(400).json({ error: "Employer name required" });
    return;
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
  res.json({ ok: true, saved: !cur });
});

app.post("/api/catalogue/custom", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const n = sanitizeText(req.body?.name, 100);
  const sc = sanitizeText(req.body?.superCat, 100) || "Other / New Gig";
  const ds = sanitizeText(req.body?.description, 600);
  const py = Number(req.body?.pay);
  const rq = sanitizeText(req.body?.requirements, 400);
  const regConfirmed = Boolean(req.body?.regConfirmed);

  if (n.length < 3 || ds.length < 10 || !(py > 0)) {
    res
      .status(400)
      .json({ error: "Add a name, a description (10+ characters) and a payment in KES" });
    return;
  }
  if (
    CAT2.some((s) =>
      s[2].split("|").some((x) => x.split(":")[0].toLowerCase() === n.toLowerCase())
    )
  ) {
    res.status(409).json({ error: `“${n}” is already in the catalogue. Search for it instead.` });
    return;
  }

  const bad = screenContent(`${n} ${ds} ${rq}`, regConfirmed);
  if (bad === "REG_CONFIRM_REQUIRED") {
    res.status(400).json({ error: "Cancelled: licence confirmation required.", code: "REG_CONFIRM" });
    return;
  }
  if (bad) {
    res.status(400).json({ error: bad });
    return;
  }

  const fullDesc = `${ds}${rq ? ` Requirements: ${rq}` : ""} (KSh ${Math.round(py)})`;
  db.prepare(
    `INSERT INTO custom_gig_types (user_email, name, super_cat, description, pay, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'Pending review', ?)`
  ).run(u.email, n, sc, fullDesc, Math.round(py), Date.now());

  res.status(201).json({ ok: true });
});

// ================= PAYMENTS & NOTIFICATIONS =================
app.post("/api/payments/submit", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const phone = sanitizeText(req.body?.phone, 24);
  const code = sanitizeText(req.body?.code, 20).toUpperCase();
  const rawPlanType = sanitizeText(req.body?.planType, 40) as PlanTypeId;
  const planType: PlanTypeId = rawPlanType in PAYMENT_PLANS ? rawPlanType : "worker";
  const plan = PAYMENT_PLANS[planType];

  if (!/^(07|01|\+?254)\d{7,9}$/.test(phone.replace(/\s/g, ""))) {
    res.status(400).json({ error: "Enter a valid M-Pesa phone number" });
    return;
  }
  if (!/^[A-Z0-9]{10}$/.test(code)) {
    res.status(400).json({ error: "The M-Pesa code has 10 letters and numbers" });
    return;
  }

  const dup = db
    .prepare("SELECT id FROM payments WHERE code = ? AND status != 'declined'")
    .get(code);
  if (dup) {
    res.status(409).json({ error: "That code has already been used" });
    return;
  }

  const now = Date.now();
  const payDay = new Date(now).toISOString().slice(0, 10);
  const id = "P" + now;

  db.prepare(
    `INSERT INTO payments (id, user_email, phone, code, pay_day, status, plan_type, amount, billing_cycle, until_ts, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, 0, ?)`
  ).run(id, u.email, phone, code, payDay, plan.id, plan.amount, plan.cycleLabel, now);

  notifyUser(
    ADM,
    `💰 New ${plan.title} (${plan.cycleLabel}, KSh ${plan.amount.toLocaleString()}) payment to authenticate from ${u.name} (${u.email}), M-Pesa code ${code}.`,
    { category: "payment", subject: `Payment Auth Needed: ${plan.title} · ${code}` }
  );
  notifyUser(
    u.email,
    `⏳ Gigmails: Your ${plan.title} payment (code ${code}, KSh ${plan.amount.toLocaleString()}) was received. Admin must authenticate and approve it before activation.`,
    { category: "payment", subject: `Payment Pending Admin Auth: ${code}` }
  );

  res.status(201).json({ ok: true, id, planType: plan.id, amount: plan.amount });
});

app.post("/api/payments/demo", requireAuth, (_req, res) => {
  res.status(403).json({
    error: "All Worker and Business payments must be submitted via M-Pesa for Admin authentication.",
  });
});

app.get("/api/notifications", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const rows = db
    .prepare(
      `SELECT id, to_email, category, subject, gig_id, sender_email, text, is_read, created_at
       FROM notifications WHERE to_email = ? ORDER BY created_at DESC LIMIT 120`
    )
    .all(u.email) as {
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
  res.json({
    notifications: rows.map((r) => ({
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
    alertPrefs: getUserAlertPrefs(u.email),
  });
});

app.post("/api/notifications/read-all", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  db.prepare("UPDATE notifications SET is_read = 1 WHERE to_email = ?").run(u.email);
  res.json({ ok: true });
});

app.post("/api/notifications/:id/read", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Invalid notification id" });
    return;
  }
  db.prepare("UPDATE notifications SET is_read = 1 WHERE id = ? AND to_email = ?").run(id, u.email);
  res.json({ ok: true });
});

app.post("/api/notifications/simulate-matches", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const includeDemo = Boolean(req.body?.includeDemo);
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

  const liveGigs = db
    .prepare(
      `SELECT id, owner_email, title, cat, emp, loc, country, county, town, estate, pay, work_date, desc, skills
       FROM gigs
       WHERE removed_by_admin = 0 AND spam_routed = 0 AND publish_status = 'published'
         AND cancelled = 0 AND work_date >= ? AND owner_email != ?
       ORDER BY work_date ASC, created_at DESC LIMIT 60`
    )
    .all(TODAY, u.email) as {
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
    // Also simulate a sample application status change alert referencing user's latest app or a live gig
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

  res.json({ ok: true, createdCount });
});

// ================= USER SETTINGS & RESET =================
app.patch("/api/user/settings", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  const b = req.body || {};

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
  if (b.lf && typeof b.lf === "object") {
    const cleanLf = {
      country: sanitizeText(b.lf.country, 80),
      county: sanitizeText(b.lf.county, 80),
      town: sanitizeText(b.lf.town, 80),
      estate: sanitizeText(b.lf.estate, 80),
    };
    db.prepare("UPDATE users SET loc_filter_json = ? WHERE email = ?").run(
      JSON.stringify(cleanLf),
      u.email
    );
  }
  if (b.alertPrefs && typeof b.alertPrefs === "object") {
    const cleanPrefs: AlertPrefs = {
      matchEmail: b.alertPrefs.matchEmail !== false,
      statusEmail: b.alertPrefs.statusEmail !== false,
      categories: Array.isArray(b.alertPrefs.categories)
        ? b.alertPrefs.categories.map((c: unknown) => sanitizeText(c, 80)).filter(Boolean).slice(0, 30)
        : [],
      minPay:
        Number.isFinite(Number(b.alertPrefs.minPay)) && Number(b.alertPrefs.minPay) > 0
          ? Math.round(Number(b.alertPrefs.minPay))
          : 0,
    };
    db.prepare("UPDATE users SET alert_prefs_json = ? WHERE email = ?").run(
      JSON.stringify(cleanPrefs),
      u.email
    );
  }

  res.json({ ok: true });
});

app.post("/api/user/reset", requireAuth, (req: AuthedRequest, res) => {
  const u = req.user!;
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM user_gig_flags WHERE user_email = ?").run(u.email);
    db.prepare("DELETE FROM applications WHERE user_email = ?").run(u.email);
    db.prepare("DELETE FROM messages WHERE user_email = ?").run(u.email);
    db.prepare("DELETE FROM drafts WHERE user_email = ?").run(u.email);
    db.prepare("DELETE FROM user_contacts WHERE user_email = ?").run(u.email);
    db.prepare("DELETE FROM transactions WHERE user_email = ?").run(u.email);
    db.prepare("DELETE FROM custom_gig_types WHERE user_email = ?").run(u.email);
    db.prepare("DELETE FROM gigs WHERE owner_email = ? AND is_sample = 0").run(u.email);
    db.prepare(
      `UPDATE users SET sub_plan = 'Worker', sub_until = 0, theme = '', avail_json = '[1,2,3,4,5]',
       saved_searches_json = '[]', loc_filter_json = '{"country":"","county":"","town":"","estate":""}'
       WHERE email = ?`
    ).run(u.email);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  res.json({ ok: true });
});

// ================= ADMIN ROUTES =================
app.get("/api/admin/overview", requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const q = sanitizeText(req.query.q, 100).toLowerCase();
  const allGigs = db
    .prepare("SELECT * FROM gigs ORDER BY created_at DESC")
    .all() as Record<string, unknown>[];
  const filteredGigs = allGigs
    .filter((g) => {
      if (!q) return true;
      const hay = `${g.title} ${g.emp} ${g.id} ${g.cat}`.toLowerCase();
      return hay.includes(q);
    })
    .slice(0, 60)
    .map((r) => mapGigRow(r, req.user!.email, true));

  const customTypes = db
    .prepare("SELECT id, user_email, name, super_cat, description, pay, status FROM custom_gig_types ORDER BY created_at DESC")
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
      "SELECT email, name, gender, sub_plan, sub_until, suspended FROM users WHERE email != 'system@gigmails.com' ORDER BY created_at DESC"
    )
    .all() as {
    email: string;
    name: string;
    gender: string;
    sub_plan: string;
    sub_until: number;
    suspended: number;
  }[];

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

  const payments = db
    .prepare(
      `SELECT id, user_email, phone, code, pay_day, status, plan_type, amount, billing_cycle, until_ts
       FROM payments ORDER BY created_at DESC`
    )
    .all() as {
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

  const removedIds = (
    db.prepare("SELECT id FROM gigs WHERE removed_by_admin = 1").all() as { id: string }[]
  ).map((r) => r.id);
  const verEmps = (
    db.prepare("SELECT employer_name FROM verified_employers").all() as { employer_name: string }[]
  ).map((r) => r.employer_name);
  const paynumRow = db
    .prepare("SELECT value FROM system_settings WHERE key = 'paynum'")
    .get() as { value: string } | undefined;
  const purgeRow = db
    .prepare("SELECT value FROM system_settings WHERE key = 'last_purge_stats'")
    .get() as { value: string } | undefined;

  res.json({
    counts: {
      removed: removedIds.length,
      typesWaiting: customTypes.filter((t) => t.status === "Pending review").length,
      paymentsWaiting: payments.filter((p) => p.status === "pending").length,
    },
    gigs: filteredGigs,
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
    users: usersRows.map((u) => {
      const bizActive = u.sub_plan === "Business" && Number(u.sub_until || 0) > now;
      return {
        email: u.email,
        name: u.name,
        gender: u.gender,
        subPlan: bizActive ? "Business" : "Worker",
        businessActive: bizActive,
        suspended: u.suspended === 1,
        accessToday: activePayEmails.has(u.email),
      };
    }),
    payments: payments.map((p) => ({
      id: p.id,
      email: p.user_email,
      phone: p.phone,
      code: p.code,
      day: p.pay_day,
      st: p.status,
      planType: p.plan_type || "worker",
      amount: Number(p.amount || 10),
      cycle: p.billing_cycle || "12h",
    })),
    paynum: paynumRow?.value || "",
    lastPurge: purgeRow ? JSON.parse(purgeRow.value) : null,
  });
});

app.post("/api/admin/gigs/:id/toggle-remove", requireAuth, requireAdmin, (req, res) => {
  const gigId = sanitizeText(req.params.id, 60);
  const row = db.prepare("SELECT removed_by_admin FROM gigs WHERE id = ?").get(gigId) as
    | { removed_by_admin: number }
    | undefined;
  if (!row) {
    res.status(404).json({ error: "Gig not found" });
    return;
  }
  const next = row.removed_by_admin ? 0 : 1;
  db.prepare("UPDATE gigs SET removed_by_admin = ? WHERE id = ?").run(next, gigId);
  res.json({ ok: true, removed: next === 1 });
});

app.post("/api/admin/employers/toggle-verify", requireAuth, requireAdmin, (req, res) => {
  const emp = sanitizeText(req.body?.employer, 120);
  if (!emp) {
    res.status(400).json({ error: "Employer required" });
    return;
  }
  const cur = db
    .prepare("SELECT 1 FROM verified_employers WHERE employer_name = ?")
    .get(emp);
  if (cur) {
    db.prepare("DELETE FROM verified_employers WHERE employer_name = ?").run(emp);
  } else {
    db.prepare("INSERT INTO verified_employers (employer_name) VALUES (?)").run(emp);
  }
  res.json({ ok: true, verified: !cur });
});

app.post("/api/admin/types/:id/decide", requireAuth, requireAdmin, (req, res) => {
  const typeId = Number(req.params.id);
  const decision = req.body?.decision === "ok" ? "Approved" : "Rejected";
  if (!Number.isInteger(typeId)) {
    res.status(400).json({ error: "Invalid type id" });
    return;
  }
  db.prepare("UPDATE custom_gig_types SET status = ? WHERE id = ?").run(decision, typeId);
  res.json({ ok: true, status: decision });
});

app.post("/api/admin/users/toggle-suspend", requireAuth, requireAdmin, (req, res) => {
  const email = sanitizeText(req.body?.email, 120).toLowerCase();
  if (!email || email === ADM) {
    res.status(400).json({ error: "Cannot suspend primary admin" });
    return;
  }
  const row = db.prepare("SELECT suspended FROM users WHERE email = ?").get(email) as
    | { suspended: number }
    | undefined;
  if (!row) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  const next = row.suspended ? 0 : 1;
  db.prepare("UPDATE users SET suspended = ? WHERE email = ?").run(next, email);
  if (next === 1) {
    db.prepare("DELETE FROM sessions WHERE user_email = ?").run(email);
  }
  res.json({ ok: true, suspended: next === 1 });
});

app.post("/api/admin/payments/:id/decide", requireAuth, requireAdmin, (req, res) => {
  const payId = sanitizeText(req.params.id, 60);
  const decision = req.body?.decision === "ok" ? "ok" : "no";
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
    res.status(404).json({ error: "Pending payment not found" });
    return;
  }

  const planKey = (p.plan_type in PAYMENT_PLANS ? p.plan_type : "worker") as PlanTypeId;
  const plan = PAYMENT_PLANS[planKey];
  const now = Date.now();

  if (decision === "ok") {
    db.exec("BEGIN");
    try {
      let until = now + plan.durationMs;
      if (plan.planName === "Business") {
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

      db.prepare("UPDATE payments SET status = 'approved', until_ts = ? WHERE id = ?").run(
        until,
        payId
      );

      notifyUser(
        p.user_email,
        plan.planName === "Business"
          ? `✅ Gigmails: Your ${plan.title} payment (code ${p.code}, KSh ${plan.amount.toLocaleString()}) was approved by Admin. General Advert Posting is now active until ${new Date(until).toLocaleString()}.`
          : `✅ Gigmails: Your ${plan.title} payment (code ${p.code}, KSh ${plan.amount.toLocaleString()}) was approved by Admin. Replies to task owners and contacts are active until ${new Date(until).toLocaleString()}.`,
        { category: "payment", subject: `${plan.title} Activated: ${p.code}` }
      );
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  } else {
    db.prepare("UPDATE payments SET status = 'declined' WHERE id = ?").run(payId);
    notifyUser(
      p.user_email,
      `❌ Gigmails: Your ${plan.title} payment (code ${p.code}, KSh ${plan.amount.toLocaleString()}) was declined by Admin. Please check your M-Pesa confirmation code and submit again.`,
      { category: "payment", subject: `Payment Declined: ${p.code}` }
    );
  }
  res.json({ ok: true });
});

app.post("/api/admin/settings", requireAuth, requireAdmin, (req, res) => {
  const paynum = sanitizeText(req.body?.paynum, 80);
  db.prepare(
    `INSERT INTO system_settings (key, value) VALUES ('paynum', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(paynum);
  res.json({ ok: true });
});

app.post("/api/admin/purge", requireAuth, requireAdmin, (_req, res) => {
  const summary = purgeExpiredGigs(true);
  res.json({ ok: true, summary });
});

// ================= GEMINI TRANSLATION =================
app.post("/api/translate", requireAuth, async (req: AuthedRequest, res) => {
  const gigId = sanitizeText(req.body?.gigId, 60);
  const lang = sanitizeText(req.body?.lang, 40);
  const allowedLangs = ["Chinese", "French", "German", "Spanish", "Swahili"];
  if (!gigId || !allowedLangs.includes(lang)) {
    res.status(400).json({ error: "Invalid gig or language" });
    return;
  }

  const cached = db
    .prepare(
      "SELECT title, desc, about, expect FROM gig_translations WHERE gig_id = ? AND lang = ?"
    )
    .get(gigId, lang) as
    | { title: string; desc: string; about: string; expect: string }
    | undefined;
  if (cached) {
    res.json(cached);
    return;
  }

  const gig = db
    .prepare("SELECT title, desc, about, expect FROM gigs WHERE id = ?")
    .get(gigId) as { title: string; desc: string; about: string; expect: string } | undefined;
  if (!gig) {
    res.status(404).json({ error: "Gig not found" });
    return;
  }

  const ai = getAiClient();
  if (!ai) {
    res.status(503).json({ error: "Translation service unavailable: API key not configured." });
    return;
  }

  try {
    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents:
        `Translate these job-gig fields into ${lang}. Keep it simple and clear. ` +
        JSON.stringify({
          title: gig.title,
          desc: gig.desc,
          about: gig.about || gig.desc,
          expect: gig.expect || "",
        }),
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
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

    res.json(translated);
  } catch (err) {
    console.error("Gemini translation error:", err);
    res.status(502).json({ error: "Translation failed. Try again." });
  }
});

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
