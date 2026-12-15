import type { GigRecord } from "../shared/gigmailsData";

let memoryToken: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function apiFetch<T = unknown>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (memoryToken) {
    headers.set("Authorization", `Bearer ${memoryToken}`);
  }

  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }
  if (!res.ok) {
    throw new ApiError(
      String(data.error || `Request failed (${res.status})`),
      res.status,
      typeof data.code === "string" ? data.code : undefined
    );
  }
  return data as T;
}

export interface AuthUser {
  email: string;
  name: string;
  gender: string;
  admin: boolean;
}

export interface AppEntry {
  s: string;
  log: string[];
  why: string;
  sk: string;
}

export interface OwnerAppEntry extends AppEntry {
  applicantEmail: string;
  applicantName: string;
  updatedAt: number;
}

export interface MessageEntry {
  m: string;
  t: string;
  senderEmail?: string;
  senderName?: string;
  recipientEmail?: string;
}

export interface DraftEntry {
  id?: number;
  kind?: string;
  title?: string;
  emp?: string;
  cat?: string;
  total?: string | number;
  pay?: string | number;
  basis?: string;
  date?: string;
  st?: string | number;
  hrs?: string | number;
  country?: string;
  county?: string;
  town?: string;
  estate?: string;
  loc?: string;
  skills?: string;
  exp?: string;
  docs?: string;
  deadline?: string;
  terms?: string;
  contact?: string;
  vis?: string;
  desc?: string;
  about?: string;
  expect?: string;
}

export interface CustomTypeEntry {
  id: number;
  n: string;
  sc: string;
  ds: string;
  py: number;
  st: string;
}

export interface LocFilter {
  country: string;
  county: string;
  town: string;
  estate: string;
}

export interface AlertPrefs {
  matchEmail: boolean;
  statusEmail: boolean;
  categories: string[];
  minPay: number;
}

export interface UserStatePayload {
  stars: string[];
  snz: Record<string, number>;
  trash: string[];
  spam: string[];
  apps: Record<string, AppEntry>;
  ownerApps?: Record<string, OwnerAppEntry[]>;
  drafts: DraftEntry[];
  read: string[];
  msgs: Record<string, MessageEntry[]>;
  tx: { ref: string; amt: number; note: string; d: string }[];
  contacts: string[];
  sub: string;
  theme: string;
  compact: number;
  avail: number[];
  saved: string[];
  lf: LocFilter;
  alertPrefs?: AlertPrefs;
  labels: Record<string, string>;
  custom: CustomTypeEntry[];
}

export interface ModStatePayload {
  removed: string[];
  ver: string[];
  types: { n: string; ds: string; sc: string }[];
  paynum: string;
}

export interface PaymentEntry {
  id: string;
  phone: string;
  code: string;
  day: string;
  st: string;
  until: number;
  planType?: string;
  amount?: number;
  cycle?: string;
}

export interface FullStateResponse {
  gigs: GigRecord[];
  state: UserStatePayload;
  mod: ModStatePayload;
  access: {
    paid: boolean;
    until: number;
    subPlan: string;
    subUntil: number;
    businessActive: boolean;
    payments: PaymentEntry[];
  };
  unreadNotifications: number;
}

export interface NotificationItem {
  id: number;
  to: string;
  from: string;
  category: "gig_match" | "status_change" | "reply" | "payment" | "system" | string;
  subject: string;
  gigId: string;
  text: string;
  read: number;
  t: number;
}

export interface PurgeStats {
  purgedGigs: number;
  purgedSpam?: number;
  purgedDrafts?: number;
  purgedMessages?: number;
  purgedTrashFlags?: number;
  purgedFlags?: number;
  purgedNotifications: number;
  cutoffDate: string;
  ranAt: number;
}

export interface AdminOverviewResponse {
  counts: {
    removed: number;
    typesWaiting: number;
    paymentsWaiting: number;
  };
  gigs: GigRecord[];
  removedIds: string[];
  verEmps: string[];
  types: {
    id: number;
    em: string;
    n: string;
    sc: string;
    ds: string;
    py: number;
    st: string;
  }[];
  users: {
    email: string;
    name: string;
    gender: string;
    subPlan?: string;
    businessActive?: boolean;
    suspended: boolean;
    accessToday: boolean;
  }[];
  payments: {
    id: string;
    email: string;
    phone: string;
    code: string;
    day: string;
    st: string;
    planType?: string;
    amount?: number;
    cycle?: string;
  }[];
  paynum: string;
  lastPurge: PurgeStats | null;
}

export interface TranslationResult {
  title: string;
  desc: string;
  about: string;
  expect: string;
}
