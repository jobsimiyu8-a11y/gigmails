-- GM Gigmails — Cloudflare D1 (SQLite) Free Tier Schema
-- Designed for text-only storage with automatic 45-day hard purge

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  email TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  gender TEXT NOT NULL DEFAULT '',
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  suspended INTEGER NOT NULL DEFAULT 0,
  sub_plan TEXT NOT NULL DEFAULT 'Free',
  theme TEXT NOT NULL DEFAULT '',
  compact INTEGER NOT NULL DEFAULT 0,
  avail_json TEXT NOT NULL DEFAULT '[1,2,3,4,5]',
  saved_searches_json TEXT NOT NULL DEFAULT '[]',
  loc_filter_json TEXT NOT NULL DEFAULT '{"country":"","county":"","town":"","estate":""}',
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
  until_ts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (user_email) REFERENCES users(email) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  to_email TEXT NOT NULL,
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
