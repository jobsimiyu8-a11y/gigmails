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
  limit?: number;
  used?: number;
  resetsAt?: number;
  upgradePrice?: number;
  constructor(
    message: string,
    status: number,
    code?: string,
    extra?: { limit?: number; used?: number; resetsAt?: number; upgradePrice?: number }
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.limit = extra?.limit;
    this.used = extra?.used;
    this.resetsAt = extra?.resetsAt;
    this.upgradePrice = extra?.upgradePrice;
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
      typeof data.code === "string" ? data.code : undefined,
      {
        limit: typeof data.limit === "number" ? data.limit : undefined,
        used: typeof data.used === "number" ? data.used : undefined,
        resetsAt: typeof data.resetsAt === "number" ? data.resetsAt : undefined,
        upgradePrice: typeof data.upgradePrice === "number" ? data.upgradePrice : undefined,
      }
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
  createdAt?: number;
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

export interface ApplySettings {
  windowHours: number;
  baseLimit: number;
  boostPrice: number;
  boostExtra: number;
}

export interface BlockedIpRecord {
  ip: string;
  reason: string;
  strikes: number;
  blockedUntil: number;
  manual: boolean;
  lastPath: string;
  updatedAt: number;
}

export interface UserStatePayload {
  stars: string[];
  archived?: string[];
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
  serverTime?: number;
  hasMoreGigs?: boolean;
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
    applyQuota?: ApplyQuotaInfo;
  };
  applyQuota?: ApplyQuotaInfo;
  unreadNotifications: number;
}

export interface SyncResponse {
  serverTime: number;
  gigs: GigRecord[];
  deletedGigIds: string[];
  flags: {
    stars: string[];
    archived?: string[];
    snz: Record<string, number>;
    trash: string[];
    spam: string[];
    read: string[];
    labels: Record<string, string>;
  };
  appsChanged: Record<string, AppEntry>;
  ownerAppsChanged: Record<string, OwnerAppEntry[]>;
  messagesNew: (MessageEntry & { gigId: string })[];
  notificationsNew: NotificationItem[];
  unreadNotifications: number;
  access: FullStateResponse["access"];
  applyQuota?: ApplyQuotaInfo;
  mod: ModStatePayload;
}

export interface WsTicketResponse {
  ticket: string;
  expiresAt: number;
  wsPath: string;
  wsSupported: boolean;
}

export interface RealtimeEvent {
  type: string;
  ts?: number;
  gigId?: string;
  paymentId?: string;
  status?: string;
  planType?: string;
  until?: number;
  kind?: string;
  category?: string;
  applicantEmail?: string;
  email?: string;
  code?: string;
  amount?: number;
  [key: string]: unknown;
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

export interface NotificationsListResponse {
  notifications: NotificationItem[];
  hasMore?: boolean;
  alertPrefs?: AlertPrefs;
}

export interface MessagesListResponse {
  messages: MessageEntry[];
  hasMore?: boolean;
}

export interface AdminOverviewResponse {
  counts: {
    removed: number;
    typesWaiting: number;
    paymentsWaiting: number;
  };
  gigs: GigRecord[];
  hasMoreGigs?: boolean;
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
  hasMoreUsers?: boolean;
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
  hasMorePayments?: boolean;
  paynum: string;
  applySettings?: ApplySettings;
  blockedIps?: BlockedIpRecord[];
  lastPurge: PurgeStats | null;
}

export interface TranslationResult {
  title: string;
  desc: string;
  about: string;
  expect: string;
}
