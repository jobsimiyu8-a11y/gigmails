import React, {
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BUSINESS_MONTHLY_PRICE,
  CATS,
  FOLD,
  GIGMAILS_INBOX,
  MAIL_RETENTION_DAYS,
  SAFETY_JOB_FEE_NOTICE,
  ST,
  TODAY,
  WORKER_ANNUAL_PRICE,
  WORKER_PLAN_PRICE,
  categoryMatchesExact,
  fd,
  getGigOwnerAddress,
  getGigUrgencyStatus,
  hm,
  mon,
  type GigRecord,
  type PlanTypeId,
} from "./shared/gigmailsData";
import {
  ApiError,
  apiFetch,
  setAuthToken,
  type ApplyQuotaInfo,
  type AuthUser,
  type DraftEntry,
  type FullStateResponse,
  type LocFilter,
  type RealtimeEvent,
  type SyncResponse,
  type TranslationResult,
} from "./api/client";
import { AuthScreen } from "./components/AuthScreen";
import { BrandLogo } from "./components/BrandLogo";
import { GigRow } from "./components/GigRow";
import {
  ActionIcon,
  FolderIcon,
  MenuIcon,
  PencilIcon,
  RefreshIcon,
  SearchIcon,
} from "./components/InboxIcons";
import { clearUserCache, readUserCache, writeUserCache } from "./lib/cache";
import { RealtimeClient, type RealtimeStatus } from "./lib/realtime";

const ComposeModal = React.lazy(() => import("./components/ComposeModal"));
const GigDetail = React.lazy(() => import("./components/GigDetail"));
const Panels = React.lazy(() => import("./components/Panels"));

const LK: (keyof LocFilter)[] = ["country", "county", "town", "estate"];
const EMPTY_LF: LocFilter = { country: "", county: "", town: "", estate: "" };

const PANEL_FALLBACK = (
  <div className="pn">
    <div className="skel" style={{ height: "28px", width: "45%" }} />
    <div className="skel" style={{ marginTop: "12px", height: "110px" }} />
    <div className="skel" style={{ marginTop: "10px", height: "80px" }} />
  </div>
);

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [booting, setBooting] = useState(false);
  const [data, setData] = useState<FullStateResponse | null>(null);

  // Navigation & View state
  const [cat, setCat] = useState<string | null>(null);
  const [fold, setFold] = useState<string>("inbox");
  const [openId, setOpenId] = useState<string | null>(null);
  const [panel, setPanel] = useState<string | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [page, setPage] = useState<number>(1);
  const [flt, setFlt] = useState({ av: "", min: "", sort: "date" });
  const [qs, setQs] = useState("");
  const deferredQs = useDeferredValue(qs);
  const [lf, setLf] = useState<LocFilter>(EMPTY_LF);

  // Real-time & UI chrome state
  const [rtStatus, setRtStatus] = useState<RealtimeStatus>("disconnected");
  const [realtimeTick, setRealtimeTick] = useState(0);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [defaultPayPlan, setDefaultPayPlan] = useState<PlanTypeId>("worker");
  const [focusedGigId, setFocusedGigId] = useState<string | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [sbCompact, setSbCompact] = useState(false);
  const [sbDrawer, setSbDrawer] = useState(false);
  const [mcmOpen, setMcmOpen] = useState(false);
  const [mcmAlignRight, setMcmAlignRight] = useState(false);
  const [toastState, setToastState] = useState<{
    msg: string;
    onUndo?: () => Promise<void> | void;
  } | null>(null);
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 768px)").matches
      : true
  );
  const toastTimerRef = useRef<number | null>(null);
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);
  const asideRef = useRef<HTMLElement | null>(null);
  const mcRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const wasDrawerOpenRef = useRef(false);

  // Compose window state
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeDraft, setComposeDraft] = useState<DraftEntry>({});
  const [composeDraftId, setComposeDraftId] = useState<number | null>(null);

  // Translations cache
  const [translations, setTranslations] = useState<
    Record<string, TranslationResult>
  >({});
  const [currentLangMap, setCurrentLangMap] = useState<Record<string, string>>(
    {}
  );

  // Refs for stable real-time sync orchestration
  const userRef = useRef<AuthUser | null>(null);
  userRef.current = user;
  const lastSyncAtRef = useRef<number>(0);
  const syncInFlightRef = useRef(false);
  const syncQueuedRef = useRef(false);
  const rtClientRef = useRef<RealtimeClient | null>(null);

  const toast = useCallback(
    (msg: string, onUndo?: () => Promise<void> | void) => {
      setToastState({ msg, onUndo });
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = window.setTimeout(
        () => {
          setToastState(null);
        },
        onUndo ? 5200 : 2800
      );
    },
    []
  );

  const handleForceLogout = useCallback(
    (reason?: string) => {
      rtClientRef.current?.stop();
      rtClientRef.current = null;
      const curEmail = userRef.current?.email;
      clearUserCache(curEmail);
      setAuthToken(null);
      setUser(null);
      setData(null);
      setComposeOpen(false);
      setOpenId(null);
      setPanel(null);
      setBooting(false);
      setRtStatus("disconnected");
      delete document.documentElement.dataset.theme;
      if (reason) toast(reason);
    },
    [toast]
  );

  const refreshState = useCallback(async () => {
    const res = await apiFetch<FullStateResponse>("/api/state");
    lastSyncAtRef.current = Math.max(
      lastSyncAtRef.current,
      res.serverTime || Date.now()
    );
    setData(res);
    if (res.state.lf) {
      setLf(res.state.lf);
    }
    if (userRef.current?.email) {
      writeUserCache(userRef.current.email, res);
    }
    setRealtimeTick((t) => t + 1);
    return res;
  }, []);

  const applySyncDelta = useCallback((syncRes: SyncResponse) => {
    lastSyncAtRef.current = Math.max(
      lastSyncAtRef.current,
      syncRes.serverTime || Date.now()
    );
    let paidChanged = false;
    setData((prev) => {
      if (!prev) return prev;
      paidChanged = prev.access.paid !== syncRes.access.paid;
      const deletedSet = new Set(syncRes.deletedGigIds || []);
      const gigMap = new Map<string, GigRecord>();
      for (const g of prev.gigs) {
        if (!deletedSet.has(g.id)) {
          gigMap.set(g.id, g);
        }
      }
      for (const g of syncRes.gigs || []) {
        if (!deletedSet.has(g.id)) {
          gigMap.set(g.id, g);
        }
      }
      const nextGigs = Array.from(gigMap.values()).sort((a, b) =>
        (a.date + a.st).localeCompare(b.date + b.st)
      );

      const nextMsgs = { ...prev.state.msgs };
      for (const msg of syncRes.messagesNew || []) {
        const list = nextMsgs[msg.gigId] ? [...nextMsgs[msg.gigId]] : [];
        const dup = list.some(
          (m) =>
            m.m === msg.m &&
            (m.senderEmail || "") === (msg.senderEmail || "") &&
            m.t === msg.t
        );
        if (!dup) {
          list.push({
            m: msg.m,
            t: msg.t,
            senderEmail: msg.senderEmail,
            senderName: msg.senderName,
            recipientEmail: msg.recipientEmail,
            createdAt: msg.createdAt,
          });
          nextMsgs[msg.gigId] = list;
        }
      }

      const nextState = {
        ...prev.state,
        stars: syncRes.flags.stars,
        snz: syncRes.flags.snz,
        trash: syncRes.flags.trash,
        spam: syncRes.flags.spam,
        read: syncRes.flags.read,
        archived: syncRes.flags.archived ?? prev.state.archived ?? [],
        labels: syncRes.flags.labels,
        apps: { ...prev.state.apps, ...syncRes.appsChanged },
        ownerApps: {
          ...(prev.state.ownerApps || {}),
          ...syncRes.ownerAppsChanged,
        },
        msgs: nextMsgs,
        sub: syncRes.access.subPlan || prev.state.sub,
      };

      const next: FullStateResponse = {
        ...prev,
        serverTime: syncRes.serverTime,
        gigs: nextGigs,
        state: nextState,
        mod: syncRes.mod,
        access: syncRes.access,
        applyQuota: syncRes.applyQuota ?? prev.applyQuota,
        unreadNotifications: syncRes.unreadNotifications,
      };
      if (userRef.current?.email) {
        writeUserCache(userRef.current.email, next);
      }
      return next;
    });
    setRealtimeTick((t) => t + 1);
    if (paidChanged) {
      void refreshState().catch(() => {});
    }
  }, [refreshState]);

  const syncDelta = useCallback(async () => {
    if (!userRef.current) return;
    if (syncInFlightRef.current) {
      syncQueuedRef.current = true;
      return;
    }
    syncInFlightRef.current = true;
    try {
      const since = Math.max(0, lastSyncAtRef.current - 1500);
      const res = await apiFetch<SyncResponse>(`/api/sync?since=${since}`);
      applySyncDelta(res);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        handleForceLogout(err.message);
      }
    } finally {
      syncInFlightRef.current = false;
      if (syncQueuedRef.current) {
        syncQueuedRef.current = false;
        void syncDelta();
      }
    }
  }, [applySyncDelta, handleForceLogout]);

  const syncDeltaRef = useRef(syncDelta);
  syncDeltaRef.current = syncDelta;

  // Theme sync
  useEffect(() => {
    const theme = data?.state.theme;
    if (theme) {
      document.documentElement.dataset.theme = theme;
    } else {
      delete document.documentElement.dataset.theme;
    }
  }, [data?.state.theme]);

  // Live unread notifications counter in browser tab title
  useEffect(() => {
    const unread = data?.unreadNotifications || 0;
    document.title =
      user && unread > 0 ? `(${unread}) GM Gigmails` : "GM Gigmails";
  }, [user, data?.unreadNotifications]);

  // Auto-lock access or Business Plan immediately when expiry timestamp passes
  useEffect(() => {
    if (!user || !data || user.admin) return;
    const now = Date.now();
    const candidates = [data.access.until, data.access.subUntil].filter(
      (t) => typeof t === "number" && t > now
    );
    if (!candidates.length) return;
    const nextExpiry = Math.min(...candidates);
    const delay = Math.min(2_147_483_647, Math.max(500, nextExpiry - now + 250));
    const timer = window.setTimeout(() => {
      void refreshState().catch(() => {});
    }, delay);
    return () => window.clearTimeout(timer);
  }, [user, data?.access.until, data?.access.subUntil, refreshState]);

  // Close More Categories dropdown on outside click
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest(".mc")) {
        setMcmOpen(false);
      }
    };
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, []);

  // Boot sequence after login — instant SWR cache hydration + background/direct fetch (no splash sleep)
  const handleAuthenticated = useCallback(
    async (authedUser: AuthUser) => {
      setUser(authedUser);
      setCat(null);
      setFold("inbox");
      setOpenId(null);
      setPanel(null);
      setSel([]);
      setPage(1);
      setQs("");

      const cached = readUserCache(authedUser.email);
      if (cached) {
        setData(cached);
        setLf(cached.state.lf || EMPTY_LF);
        lastSyncAtRef.current = cached.serverTime || Date.now();
        setBooting(false);
        void apiFetch<FullStateResponse>("/api/state")
          .then((res) => {
            lastSyncAtRef.current = Math.max(
              lastSyncAtRef.current,
              res.serverTime || Date.now()
            );
            setData(res);
            setLf(res.state.lf || EMPTY_LF);
            writeUserCache(authedUser.email, res);
            setRealtimeTick((t) => t + 1);
          })
          .catch((err) => {
            if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
              handleForceLogout(err.message);
            }
          });
        return;
      }

      setBooting(true);
      try {
        const res = await apiFetch<FullStateResponse>("/api/state");
        lastSyncAtRef.current = res.serverTime || Date.now();
        setData(res);
        setLf(res.state.lf || EMPTY_LF);
        writeUserCache(authedUser.email, res);
      } catch (err) {
        toast(err instanceof Error ? err.message : "Failed to load workspace");
        setAuthToken(null);
        setUser(null);
      } finally {
        setBooting(false);
      }
    },
    [toast, handleForceLogout]
  );

  // Real-time WebSocket Hibernation client (with automatic /api/sync polling fallback on Node)
  useEffect(() => {
    if (!user) {
      rtClientRef.current?.stop();
      rtClientRef.current = null;
      return;
    }

    const client = new RealtimeClient({
      onEvent: (ev: RealtimeEvent) => {
        if (ev.type === "ws:ready") return;
        if (ev.type === "apply:quota" && ev.applyQuota) {
          const nextQuota = ev.applyQuota as ApplyQuotaInfo;
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  applyQuota: nextQuota,
                  access: { ...prev.access, applyQuota: nextQuota },
                }
              : prev
          );
          return;
        }
        if (ev.type === "payment:decided") {
          if (ev.status === "approved") {
            toast("M-Pesa payment approved! Your access is now active.");
          } else if (ev.status === "declined") {
            toast("M-Pesa payment declined by Admin — check Pay screen.");
          }
        } else if (ev.type === "payment:submitted" && userRef.current?.admin) {
          toast("New M-Pesa payment waiting for Admin approval.");
        }
        setRealtimeTick((t) => t + 1);
        void syncDeltaRef.current();
      },
      onSyncNeeded: () => {
        void syncDeltaRef.current();
      },
      onStatus: (status) => {
        setRtStatus(status);
      },
      onSessionEnded: (reason) => {
        handleForceLogout(reason || "Your session has ended.");
      },
    });

    rtClientRef.current = client;
    client.start();

    return () => {
      client.stop();
      if (rtClientRef.current === client) {
        rtClientRef.current = null;
      }
    };
  }, [user?.email, toast, handleForceLogout]);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px)");
    const onChange = (e: MediaQueryListEvent) => {
      setIsDesktop(e.matches);
      if (e.matches) {
        setSbDrawer(false);
      }
    };
    setIsDesktop(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (!mcmOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (mcRef.current && !mcRef.current.contains(e.target as Node)) {
        setMcmOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMcmOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [mcmOpen]);

  useEffect(() => {
    if (!isDesktop && sbDrawer) {
      wasDrawerOpenRef.current = true;
      const drawerEl = asideRef.current;
      const getFocusable = () =>
        drawerEl
          ? Array.from(
              drawerEl.querySelectorAll<HTMLElement>(
                'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
              )
            )
          : [];
      const focusTimer = window.setTimeout(() => {
        const list = getFocusable();
        list[0]?.focus();
      }, 0);
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          e.preventDefault();
          setSbDrawer(false);
          return;
        }
        if (e.key === "Tab") {
          const list = getFocusable();
          if (!list.length) return;
          const first = list[0];
          const last = list[list.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      };
      document.addEventListener("keydown", onKeyDown);
      return () => {
        window.clearTimeout(focusTimer);
        document.removeEventListener("keydown", onKeyDown);
      };
    } else if (wasDrawerOpenRef.current) {
      wasDrawerOpenRef.current = false;
      if (!isDesktop && !composeOpen) {
        menuBtnRef.current?.focus();
      }
    }
  }, [sbDrawer, isDesktop, composeOpen]);

  const handleLogout = async () => {
    rtClientRef.current?.stop();
    rtClientRef.current = null;
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } catch {
      // Ignore errors on logout cleanup
    }
    clearUserCache(user?.email);
    setAuthToken(null);
    setUser(null);
    setData(null);
    setComposeOpen(false);
    setOpenId(null);
    setPanel(null);
    setRtStatus("disconnected");
    delete document.documentElement.dataset.theme;
  };

  // Domain helpers derived from backend data
  const gigs = data?.gigs || [];
  const state = data?.state;
  const mod = data?.mod || { removed: [], ver: [], types: [], paynum: "" };
  const paid = Boolean(data?.access.paid || user?.admin);
  const accUntil = data?.access.until || 0;
  const subPlan = data?.access.subPlan || state?.sub || "Worker";
  const subUntil = data?.access.subUntil || 0;
  const businessActive = Boolean(data?.access.businessActive || user?.admin);
  const applyQuota = data?.applyQuota || data?.access.applyQuota;
  const unreadNotifications = data?.unreadNotifications || 0;

  const handleQuotaUpdate = useCallback((q: ApplyQuotaInfo) => {
    setData((prev) =>
      prev
        ? {
            ...prev,
            applyQuota: q,
            access: { ...prev.access, applyQuota: q },
          }
        : prev
    );
  }, []);

  const isMine = useCallback(
    (g: GigRecord) => Boolean(g.ownerEmail && user && g.ownerEmail === user.email),
    [user]
  );

  const rem = useCallback((g: GigRecord) => g.total - g.taken, []);

  const avs = useCallback(
    (g: GigRecord): [string, string] => {
      if (g.cancel) return ["CANCELLED", "grey"];
      if (g.date < TODAY) return ["EXPIRED", "grey"];
      const r = rem(g);
      return r <= 0
        ? ["FULL", "red"]
        : r === 1 && g.total > 1
        ? ["LIMITED", "amber"]
        : ["AVAILABLE", "green"];
    },
    [rem]
  );

  const locked = useCallback(
    (g: GigRecord) => !paid && (g.kind || "task") === "task" && !isMine(g),
    [paid, isMine]
  );

  const sched = useCallback(
    (g: GigRecord) => {
      if (!state) return false;
      if (g.publishStatus === "scheduled") return true;
      const a = state.apps[g.id];
      return (
        Boolean(a) &&
        a.s !== "Withdrawn" &&
        a.s !== "Rejected" &&
        ST.indexOf(a.s) >= 3
      );
    },
    [state]
  );

  const snoozed = useCallback(
    (g: GigRecord) => Boolean(state?.snz[g.id] && state.snz[g.id] > Date.now()),
    [state]
  );

  const inFold = useCallback(
    (g: GigRecord, targetFold: string) => {
      if (!state || !user) return false;
      const t = state.trash.includes(g.id);
      const sp = state.spam.includes(g.id);
      const isArch = (state.archived || []).includes(g.id);
      if (!user.admin && mod.removed.includes(g.id)) return false;
      if (targetFold === "trash") return t;
      if (targetFold === "spam") return sp && !t;
      if (t || sp) return false;

      if (g.publishStatus === "scheduled") {
        return targetFold === "scheduled" || targetFold === "all";
      }

      const hasIncomingReply = (state.msgs[g.id] || []).some(
        (m) => m.recipientEmail === user.email
      );
      const hasOwnerApps = Boolean(
        isMine(g) && (state.ownerApps?.[g.id]?.length || 0) > 0
      );
      const hasReplies = hasIncomingReply || hasOwnerApps;

      switch (targetFold) {
        case "inbox":
          return (!state.apps[g.id] || hasReplies) && !snoozed(g) && !isArch;
        case "outbox":
          return (
            Boolean(state.apps[g.id]) ||
            (state.msgs[g.id] || []).some((m) => m.senderEmail === user.email) ||
            isMine(g)
          );
        case "starred":
          return state.stars.includes(g.id);
        case "snoozed":
          return snoozed(g);
        case "scheduled":
          return sched(g);
        case "archived":
          return isArch;
        case "all":
          return true;
        default:
          return false;
      }
    },
    [state, user, mod.removed, isMine, snoozed, sched]
  );

  const matchesSearch = useCallback(
    (g: GigRecord) => {
      if (!deferredQs || !state) return true;
      let q = deferredQs.toLowerCase();
      const m = q.match(/min:(\d+)/);
      const mx = q.match(/max:(\d+)/);
      if (m) {
        if (g.pay < Number(m[1])) return false;
        q = q.replace(m[0], "");
      }
      if (mx) {
        if (g.pay > Number(mx[1])) return false;
        q = q.replace(mx[0], "");
      }

      const inMatches = [...q.matchAll(/\bin:([a-z0-9_-]+)/g)];
      for (const im of inMatches) {
        const target = im[1];
        if (!inFold(g, target)) return false;
        q = q.replace(im[0], "");
      }

      const fromMatches = [...q.matchAll(/\bfrom:([^\s,]+)/g)];
      for (const fm of fromMatches) {
        const term = fm[1];
        const senderHay = [g.emp, getGigOwnerAddress(g), g.ownerEmail || ""]
          .join(" ")
          .toLowerCase();
        if (!senderHay.includes(term)) return false;
        q = q.replace(fm[0], "");
      }

      const labelMatches = [...q.matchAll(/\blabel:([^\s,]+)/g)];
      for (const lm of labelMatches) {
        const term = lm[1];
        if (!(state.labels[g.id] || "").toLowerCase().includes(term)) {
          return false;
        }
        q = q.replace(lm[0], "");
      }

      const hay = [
        g.title,
        g.cat,
        g.emp,
        getGigOwnerAddress(g),
        g.recipientEmail || GIGMAILS_INBOX,
        g.loc,
        g.country,
        g.skills,
        g.desc,
        g.date,
        fd(g.date),
        hm(g.st),
        `${g.hrs} hours`,
        state.apps[g.id]?.s || "",
        state.labels[g.id] || "",
      ]
        .join(" ")
        .toLowerCase();

      return q
        .split(/[\s,]+/)
        .filter(Boolean)
        .every((w) =>
          w === "today"
            ? g.date === TODAY
            : w === "available"
            ? avs(g)[0] === "AVAILABLE"
            : w === "full"
            ? avs(g)[0] === "FULL"
            : w === "is:starred"
            ? state.stars.includes(g.id)
            : w === "is:unread"
            ? !state.read.includes(g.id)
            : w === "is:archived"
            ? (state.archived || []).includes(g.id)
            : hay.includes(w)
        );
    },
    [deferredQs, state, avs, inFold]
  );

  const filteredList = useMemo(() => {
    let l = gigs.filter((g) => inFold(g, fold));
    if (cat && (fold === "inbox" || fold === "all")) {
      l = l.filter((g) => categoryMatchesExact(g.cat, cat));
    }
    if (fold === "inbox" || fold === "all") {
      l = l.filter((g) =>
        LK.every(
          (k) =>
            !lf[k] || (g[k] || "").toLowerCase().includes(lf[k].toLowerCase())
        )
      );
    }
    l = l.filter(matchesSearch);
    if (flt.av) l = l.filter((g) => avs(g)[0] === flt.av);
    if (flt.min) l = l.filter((g) => g.pay >= Number(flt.min));
    l.sort((a, b) =>
      flt.sort === "pay"
        ? b.pay - a.pay
        : flt.sort === "pos"
        ? rem(b) - rem(a)
        : (a.date + a.st).localeCompare(b.date + b.st)
    );
    return l;
  }, [gigs, inFold, fold, cat, lf, matchesSearch, flt, avs, rem]);

  const countFolder = useCallback(
    (f: string) => {
      if (!state) return 0;
      if (f === "drafts") return state.drafts.length;
      return gigs
        .filter((g) => inFold(g, f))
        .filter((g) => (f === "inbox" ? !state.read.includes(g.id) : true))
        .length;
    },
    [gigs, state, inFold]
  );

  const locOptions = useCallback(
    (k: keyof LocFilter) => {
      const prevKeys = LK.slice(0, LK.indexOf(k));
      return [
        ...new Set(
          gigs
            .filter((g) =>
              prevKeys.every(
                (x) =>
                  !lf[x] ||
                  (g[x] || "").toLowerCase() === lf[x].toLowerCase()
              )
            )
            .map((g) => g[k])
            .filter(Boolean)
        ),
      ].sort();
    },
    [gigs, lf]
  );

  const openCompose = (draft: DraftEntry = {}, dId: number | null = null) => {
    setComposeDraft(draft);
    setComposeDraftId(dId);
    setComposeOpen(true);
  };

  const handleOpenGig = useCallback((gigId: string) => {
    setOpenId(gigId);
  }, []);

  const handleToggleCheck = useCallback((gigId: string, checked: boolean) => {
    setSel((prev) =>
      checked
        ? prev.includes(gigId)
          ? prev
          : [...prev, gigId]
        : prev.filter((x) => x !== gigId)
    );
  }, []);

  const handleToggleStarById = useCallback(
    async (gigId: string) => {
      let prevStars: string[] | null = null;
      setData((prev) => {
        if (!prev) return prev;
        prevStars = prev.state.stars;
        const exists = prev.state.stars.includes(gigId);
        const nextStars = exists
          ? prev.state.stars.filter((x) => x !== gigId)
          : [...prev.state.stars, gigId];
        const next: FullStateResponse = {
          ...prev,
          state: { ...prev.state, stars: nextStars },
        };
        if (userRef.current?.email) writeUserCache(userRef.current.email, next);
        return next;
      });
      try {
        await apiFetch(`/api/gigs/${encodeURIComponent(gigId)}/flag`, {
          method: "POST",
          body: JSON.stringify({ action: "star" }),
        });
        void syncDeltaRef.current();
      } catch (err) {
        if (prevStars) {
          const rollbackStars = prevStars;
          setData((prev) => {
            if (!prev) return prev;
            const next = {
              ...prev,
              state: { ...prev.state, stars: rollbackStars },
            };
            if (userRef.current?.email) writeUserCache(userRef.current.email, next);
            return next;
          });
        }
        toast(err instanceof Error ? err.message : "Could not star gig");
      }
    },
    [toast]
  );

  const handleToggleStar = useCallback(
    (e: React.MouseEvent, gigId: string) => {
      e.stopPropagation();
      void handleToggleStarById(gigId);
    },
    [handleToggleStarById]
  );

  const sendBatchRequest = useCallback(
    async (
      action: string,
      targetIds: string[],
      extraLabel?: string
    ): Promise<void> => {
      await apiFetch("/api/gigs/batch", {
        method: "POST",
        body: JSON.stringify({
          action,
          ids: targetIds,
          label: extraLabel,
        }),
      });
      void syncDeltaRef.current();
    },
    []
  );

  const handleBatch = useCallback(
    async (action: string, extraLabel?: string) => {
      if (!sel.length) return;
      const targetIds = [...sel];
      const targetSet = new Set(targetIds);
      const snapshot = data;
      setSel([]);

      setData((prev) => {
        if (!prev) return prev;
        const st = prev.state;
        let stars = st.stars;
        let snz = st.snz;
        let spam = st.spam;
        let trash = st.trash;
        let read = st.read;
        let archived = st.archived || [];
        let labels = st.labels;
        let nextGigs = prev.gigs;

        if (action === "b-star") {
          stars = [...new Set([...stars, ...targetIds])];
        } else if (action === "b-unstar") {
          stars = stars.filter((id) => !targetSet.has(id));
        } else if (action === "b-archive") {
          archived = [...new Set([...archived, ...targetIds])];
        } else if (action === "b-unarchive") {
          archived = archived.filter((id) => !targetSet.has(id));
        } else if (action === "b-snz") {
          const until = Date.now() + 86_400_000;
          snz = { ...snz };
          for (const id of targetIds) snz[id] = until;
        } else if (action === "b-unsnz") {
          snz = { ...snz };
          for (const id of targetIds) delete snz[id];
        } else if (action === "b-spam") {
          spam = [...new Set([...spam, ...targetIds])];
          trash = trash.filter((id) => !targetSet.has(id));
        } else if (action === "b-unspam") {
          spam = spam.filter((id) => !targetSet.has(id));
        } else if (action === "b-trash") {
          trash = [...new Set([...trash, ...targetIds])];
          spam = spam.filter((id) => !targetSet.has(id));
        } else if (action === "b-res") {
          trash = trash.filter((id) => !targetSet.has(id));
        } else if (action === "b-del") {
          trash = trash.filter((id) => !targetSet.has(id));
          spam = spam.filter((id) => !targetSet.has(id));
          stars = stars.filter((id) => !targetSet.has(id));
          archived = archived.filter((id) => !targetSet.has(id));
          nextGigs = prev.gigs.filter((g) => !targetSet.has(g.id));
        } else if (action === "b-read") {
          read = [...new Set([...read, ...targetIds])];
        } else if (action === "b-unread") {
          read = read.filter((id) => !targetSet.has(id));
        } else if (action === "b-label") {
          labels = { ...labels };
          const cleanLabel = (extraLabel || "").trim();
          for (const id of targetIds) {
            if (cleanLabel) labels[id] = cleanLabel;
            else delete labels[id];
          }
        }

        const next: FullStateResponse = {
          ...prev,
          gigs: nextGigs,
          state: { ...st, stars, snz, spam, trash, read, archived, labels },
        };
        if (userRef.current?.email) writeUserCache(userRef.current.email, next);
        return next;
      });

      const undoInverse: Record<string, string> = {
        "b-archive": "b-unarchive",
        "b-spam": "b-unspam",
        "b-trash": "b-res",
      };
      const inverseAction = undoInverse[action];
      const undoHandler = inverseAction
        ? async () => {
            try {
              await sendBatchRequest(inverseAction, targetIds);
              await refreshState();
              toast("Action undone");
            } catch {
              toast("Could not undo action");
            }
          }
        : undefined;

      if (action === "b-archive") toast(`Archived ${targetIds.length}`, undoHandler);
      else if (action === "b-unarchive") toast("Moved back to Inbox");
      else if (action === "b-snz") toast("Snoozed 1 day");
      else if (action === "b-unsnz") toast("Moved back to Inbox");
      else if (action === "b-spam") toast("Reported as spam", undoHandler);
      else if (action === "b-unspam") toast("Moved out of Spam");
      else if (action === "b-trash") toast("Moved to Trash", undoHandler);
      else if (action === "b-res") toast("Restored from Trash");
      else if (action === "b-del") toast("Deleted forever");
      else if (action === "b-read") toast("Marked as read");
      else if (action === "b-unread") toast("Marked as unread");
      else if (action === "b-label") {
        toast(extraLabel ? `Labeled "${extraLabel}"` : "Label cleared");
      }

      try {
        await sendBatchRequest(action, targetIds, extraLabel);
      } catch (err) {
        if (snapshot) {
          setData(snapshot);
          if (userRef.current?.email) writeUserCache(userRef.current.email, snapshot);
        }
        toast(err instanceof Error ? err.message : "Batch action failed");
      }
    },
    [sel, data, sendBatchRequest, refreshState, toast]
  );

  const handleQuickAction = useCallback(
    async (
      e: React.MouseEvent | null,
      gigId: string,
      action: "archive" | "unarchive" | "read" | "unread" | "spam" | "trash"
    ) => {
      if (e) e.stopPropagation();
      const snapshot = data;
      setData((prev) => {
        if (!prev) return prev;
        const st = prev.state;
        let archived = st.archived || [];
        let read = st.read;
        let spam = st.spam;
        let trash = st.trash;

        if (action === "archive") {
          archived = [...new Set([...archived, gigId])];
        } else if (action === "unarchive") {
          archived = archived.filter((id) => id !== gigId);
        } else if (action === "read") {
          read = [...new Set([...read, gigId])];
        } else if (action === "unread") {
          read = read.filter((id) => id !== gigId);
        } else if (action === "spam") {
          spam = [...new Set([...spam, gigId])];
          trash = trash.filter((id) => id !== gigId);
        } else if (action === "trash") {
          trash = [...new Set([...trash, gigId])];
          spam = spam.filter((id) => id !== gigId);
        }

        const next: FullStateResponse = {
          ...prev,
          state: { ...st, archived, read, spam, trash },
        };
        if (userRef.current?.email) writeUserCache(userRef.current.email, next);
        return next;
      });

      const inverseMap: Partial<Record<typeof action, string>> = {
        archive: "unarchive",
        spam: "unspam",
        trash: "untrash",
      };
      const inv = inverseMap[action];
      const undoFn = inv
        ? async () => {
            try {
              await apiFetch(`/api/gigs/${encodeURIComponent(gigId)}/flag`, {
                method: "POST",
                body: JSON.stringify({ action: inv }),
              });
              await refreshState();
              toast("Action undone");
            } catch {
              toast("Could not undo action");
            }
          }
        : undefined;

      if (action === "archive") toast("Archived", undoFn);
      else if (action === "unarchive") toast("Moved back to Inbox");
      else if (action === "read") toast("Marked as read");
      else if (action === "unread") toast("Marked as unread");
      else if (action === "spam") toast("Reported as spam", undoFn);
      else if (action === "trash") toast("Moved to Trash", undoFn);

      try {
        await apiFetch(`/api/gigs/${encodeURIComponent(gigId)}/flag`, {
          method: "POST",
          body: JSON.stringify({ action }),
        });
        void syncDeltaRef.current();
      } catch (err) {
        if (snapshot) {
          setData(snapshot);
          if (userRef.current?.email) writeUserCache(userRef.current.email, snapshot);
        }
        toast(err instanceof Error ? err.message : "Action failed");
      }
    },
    [data, refreshState, toast]
  );

  const handleTranslate = async (gigId: string, lang: string) => {
    if (lang === "English") {
      setCurrentLangMap((prev) => {
        const next = { ...prev };
        delete next[gigId];
        return next;
      });
      return;
    }
    if (translations[gigId + lang]) {
      setCurrentLangMap((prev) => ({ ...prev, [gigId]: lang }));
      return;
    }
    toast("Translating…");
    try {
      const res = await apiFetch<TranslationResult>("/api/translate", {
        method: "POST",
        body: JSON.stringify({ gigId, lang }),
      });
      setTranslations((prev) => ({ ...prev, [gigId + lang]: res }));
      setCurrentLangMap((prev) => ({ ...prev, [gigId]: lang }));
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "Translation failed. Try again."
      );
    }
  };

  const handleExportCsv = () => {
    const csv =
      "id,employer,title,location,date,pay,status\n" +
      filteredList
        .map((g) =>
          [g.id, g.emp, g.title, g.loc, g.date, g.pay, avs(g)[0]]
            .map((x) => `"${String(x).replace(/"/g, '""')}"`)
            .join(",")
        )
        .join("\n");
    const u = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const l = document.createElement("a");
    l.href = u;
    l.download = "gigmails.csv";
    l.click();
    URL.revokeObjectURL(u);
  };

  const updateLocFilter = (key: keyof LocFilter, value: string) => {
    const next = { ...lf, [key]: value.trim() };
    setLf(next);
    setPage(1);
    void apiFetch("/api/user/settings", {
      method: "PATCH",
      body: JSON.stringify({ lf: next }),
    }).catch(() => {});
  };

  const clearLocFilter = () => {
    setLf(EMPTY_LF);
    setPage(1);
    void apiFetch("/api/user/settings", {
      method: "PATCH",
      body: JSON.stringify({ lf: EMPTY_LF }),
    }).catch(() => {});
  };

  // Shared 1s tick when any visible/open gig has an active live countdown; 60s otherwise
  const activeGigForTick = openId ? gigs.find((g) => g.id === openId) : null;
  const listForTick = useMemo(() => {
    const startIdx = (Math.max(1, page) - 1) * 50;
    return filteredList.slice(startIdx, startIdx + 50);
  }, [filteredList, page]);
  const needsLiveTick = useMemo(() => {
    if (!user || !data) return false;
    if (activeGigForTick) {
      const info = getGigUrgencyStatus(
        activeGigForTick,
        nowMs,
        Math.max(0, activeGigForTick.total - activeGigForTick.taken),
        false
      );
      if (info.needsLiveTick) return true;
    }
    return listForTick.some(
      (g) =>
        getGigUrgencyStatus(
          g,
          nowMs,
          Math.max(0, g.total - g.taken),
          false
        ).needsLiveTick
    );
  }, [user, data, activeGigForTick, listForTick, nowMs]);

  useEffect(() => {
    if (!user) return;
    const intervalMs = needsLiveTick ? 1000 : 60_000;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [user, needsLiveTick]);

  // Keyboard shortcuts (j/k/x/s/e/#/r//?/Escape), disabled inside editable controls
  useEffect(() => {
    if (!user) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase() || "";
      const isEditing =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        Boolean(target?.isContentEditable);

      if (e.key === "Escape") {
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
        if (
          isEditing &&
          searchInputRef.current &&
          target === searchInputRef.current
        ) {
          searchInputRef.current.blur();
          return;
        }
      }

      if (isEditing || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }

      if (shortcutsOpen || composeOpen) return;

      if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (panel || openId || fold === "drafts") return;

      if (e.key === "r") {
        e.preventDefault();
        void refreshState().then(() => toast("Feed refreshed"));
        return;
      }

      if (!listForTick.length) return;
      const curIdx = focusedGigId
        ? listForTick.findIndex((g) => g.id === focusedGigId)
        : -1;

      if (e.key === "j") {
        e.preventDefault();
        const nextIdx = curIdx < 0 ? 0 : Math.min(listForTick.length - 1, curIdx + 1);
        setFocusedGigId(listForTick[nextIdx].id);
      } else if (e.key === "k") {
        e.preventDefault();
        const prevIdx = curIdx <= 0 ? 0 : curIdx - 1;
        setFocusedGigId(listForTick[prevIdx].id);
      } else if ((e.key === "Enter" || e.key === "o") && curIdx >= 0) {
        e.preventDefault();
        setOpenId(listForTick[curIdx].id);
      } else if (e.key === "x" && curIdx >= 0) {
        e.preventDefault();
        const id = listForTick[curIdx].id;
        setSel((prev) =>
          prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
        );
      } else if (e.key === "s" && curIdx >= 0) {
        e.preventDefault();
        void handleToggleStarById(listForTick[curIdx].id);
      } else if (e.key === "e" && curIdx >= 0) {
        e.preventDefault();
        const g = listForTick[curIdx];
        const archived = (state?.archived || []).includes(g.id);
        void handleQuickAction(null, g.id, archived ? "unarchive" : "archive");
      } else if (e.key === "#" && curIdx >= 0) {
        e.preventDefault();
        void handleQuickAction(null, listForTick[curIdx].id, "trash");
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [
    user,
    shortcutsOpen,
    composeOpen,
    panel,
    openId,
    fold,
    listForTick,
    focusedGigId,
    state?.archived,
    refreshState,
    toast,
    handleToggleStarById,
    handleQuickAction,
  ]);

  // Auth / Splash gates
  if (!user) {
    return (
      <>
        <AuthScreen onAuthenticated={(u) => void handleAuthenticated(u)} />
        {toastState && (
          <div
            id="toast"
            className={toastState.onUndo ? "has-undo" : undefined}
            style={{ display: "block" }}
          >
            <span>{toastState.msg}</span>
          </div>
        )}
      </>
    );
  }

  if (booting || !data || !state) {
    return (
      <div id="app">
        <header className="gm-hdr">
          <BrandLogo variant="compact" />
          <div
            className="skel"
            style={{ flex: 1, height: "42px", borderRadius: "999px" }}
          />
        </header>
        <div className="body">
          <aside id="sb">
            <div
              className="skel"
              style={{
                height: "48px",
                width: "148px",
                borderRadius: "16px",
                marginBottom: "10px",
              }}
            />
            {Array.from({ length: 6 }, (_, i) => (
              <div
                key={i}
                className="skel"
                style={{ height: "30px", margin: "6px 0", borderRadius: "999px" }}
              />
            ))}
          </aside>
          <main id="mn">
            <div className="skel" style={{ height: "36px", margin: "8px 16px" }} />
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="skel-row">
                <div className="skel" style={{ width: "18px", height: "18px" }} />
                <div className="skel" style={{ width: "130px", height: "14px" }} />
                <div className="skel" style={{ flex: 1, height: "14px" }} />
                <div className="skel" style={{ width: "80px", height: "14px" }} />
              </div>
            ))}
          </main>
        </div>
      </div>
    );
  }

  // Toolbar buttons in exact order
  const toolbarButtons: [string, string, string][] = [
    ["sel", "Select", "Select"],
    ["ref", "Refresh", "Refresh"],
    ["today", "Today’s", "Today’s Tasks"],
    ["cal", "Calendar", "Calendar"],
    ["con", "Contacts", "Contacts"],
    ["email", "Email", "Email Alerts"],
    ["notif", "Notifications", "Notifications"],
    ["more", "More", "More"],
    ["sup", "Support", "Support"],
    ["set", "Settings", "Settings"],
    ["wallet", "Wallet", "Wallet"],
    ["sub", "Upgrade", "Upgrade Account"],
  ];
  if (user.admin) {
    toolbarButtons.splice(5, 0, ["admin", "Admin", "Admin"]);
  }

  // Featured wrapping categories + full list in More Categories menu
  const featuredCats = CATS.slice(0, 12);
  const activeExtraCat =
    cat && !featuredCats.some((c) => categoryMatchesExact(c[0], cat))
      ? CATS.find((c) => categoryMatchesExact(c[0], cat)) || null
      : null;
  const visibleCats = activeExtraCat
    ? [...featuredCats, activeExtraCat]
    : featuredCats;

  // Pagination & view list (50 items per page)
  const ps = 50;
  const pc = Math.max(1, Math.ceil(filteredList.length / ps));
  const safePage = Math.min(page, pc);
  const pageItems = filteredList.slice((safePage - 1) * ps, safePage * ps);
  const isTrash = fold === "trash";
  const isSpam = fold === "spam";
  const isSnoozedFold = fold === "snoozed";
  const isStarredFold = fold === "starred";
  const activeGig = openId ? gigs.find((g) => g.id === openId) : null;
  const selectedHasArchived = sel.some((id) =>
    (state.archived || []).includes(id)
  );
  const selectedHasUnarchived = sel.some(
    (id) => !(state.archived || []).includes(id)
  );

  // Wiki metrics
  const wikiGigs = gigs.filter(
    (g) =>
      (!cat || categoryMatchesExact(g.cat, cat)) &&
      g.date >= TODAY &&
      g.publishStatus !== "scheduled"
  );
  const wikiAvg = wikiGigs.length
    ? Math.round(wikiGigs.reduce((a, g) => a + g.pay, 0) / wikiGigs.length)
    : 0;
  const wikiCatMeta = cat
    ? CATS.find((c) => categoryMatchesExact(c[0], cat))
    : null;

  const locLevel = LK.reduce((acc, k, idx) => (lf[k] ? idx + 1 : acc), 0);
  const locLabels: [keyof LocFilter, string][] = [
    ["country", "Country"],
    ["county", "County"],
    ["town", "Town"],
    ["estate", "Estate"],
  ];

  const searchInputNode = (
    <div className="q-wrap">
      <span className="q-ic">
        <SearchIcon size={18} />
      </span>
      <input
        ref={searchInputRef}
        id="q"
        placeholder="Search gigs, wages, from:, label:, in:, is:unread, is:archived…"
        aria-label="Search"
        title="Try: security guard nairobi today min:1500 is:unread is:archived from:savanna label:urgent"
        value={qs}
        onChange={(e) => {
          const val = e.target.value;
          setQs(val);
          setPage(1);
          setPanel(null);
          setOpenId(null);
          if (val.trim() && fold !== "all" && fold !== "inbox") {
            setFold("all");
          }
        }}
      />
    </div>
  );

  return (
    <>
      <div id="app">
        <header className="gm-hdr">
          <button
            ref={menuBtnRef}
            type="button"
            className="ic menu-btn"
            id="hb"
            aria-label={
              isDesktop
                ? sbCompact
                  ? "Expand sidebar"
                  : "Collapse sidebar"
                : sbDrawer
                ? "Close menu"
                : "Open menu"
            }
            aria-expanded={!isDesktop ? sbDrawer : !sbCompact}
            aria-controls="sb"
            onClick={() => {
              if (!isDesktop) {
                setSbDrawer((v) => !v);
              } else {
                setSbCompact((v) => !v);
              }
            }}
          >
            <MenuIcon size={20} />
          </button>
          <BrandLogo variant="compact" />

          {isDesktop ? searchInputNode : <span className="hdr-sp" />}

          {rtStatus === "reconnecting" && (
            <span className="rt-pill" title="Restoring live sync connection">
              Reconnecting…
            </span>
          )}

          <button
            type="button"
            className="av"
            title={user.email}
            aria-label={`Account (${user.name})`}
            onClick={() => {
              setPanel("me");
              setOpenId(null);
            }}
          >
            {(user.name[0] || "U").toUpperCase()}
          </button>
        </header>

        <div className="ws-content">
          <div className="ws-top-strip">
            {!isDesktop && searchInputNode}

            <div
              className={`tb ${user.admin ? "has-admin" : ""}`}
              id="tb"
              role="toolbar"
              aria-label="Quick actions"
            >
              {toolbarButtons.map(([k, shortLabel, titleLabel]) => (
                <button
                  key={k}
                  type="button"
                  title={titleLabel}
                  className={k === "sub" ? "up" : undefined}
                  onClick={() => {
                    if (k === "sel") {
                      setPanel(null);
                      setOpenId(null);
                      setSel(filteredList.map((g) => g.id));
                    } else if (k === "ref") {
                      setPanel(null);
                      setOpenId(null);
                      void refreshState().then(() => toast("Feed refreshed"));
                    } else {
                      if (k === "sub") {
                        setDefaultPayPlan("business_monthly");
                      } else if (k === "pay") {
                        setDefaultPayPlan("worker");
                      }
                      setPanel(k);
                      setOpenId(null);
                    }
                  }}
                >
                  <span className="tb-ic">
                    <ActionIcon name={k} size={20} />
                    {(k === "notif" || k === "email") &&
                      unreadNotifications > 0 && (
                        <sup className="tb-badge">{unreadNotifications}</sup>
                      )}
                  </span>
                  <span className="tb-lb">{shortLabel}</span>
                </button>
              ))}
            </div>

            <div className="cats">
              <div className="cs" id="cs">
                {visibleCats.map((c) => (
                  <button
                    key={c[0]}
                    type="button"
                    className={`cat-pill ${cat === c[0] ? "on" : ""}`}
                    onClick={() => {
                      setCat((cur) => (cur === c[0] ? null : c[0]));
                      setPanel(null);
                      setOpenId(null);
                      if (fold !== "all") setFold("inbox");
                      setPage(1);
                      setMcmOpen(false);
                    }}
                  >
                    {c[0]}
                  </button>
                ))}
                <div className="mc" ref={mcRef}>
                  <button
                    type="button"
                    className="pill cat-more"
                    aria-expanded={mcmOpen}
                    aria-controls="mcm"
                    onClick={() => {
                      if (!mcmOpen && mcRef.current) {
                        const rect = mcRef.current.getBoundingClientRect();
                        setMcmAlignRight(rect.left + 250 > window.innerWidth - 12);
                      }
                      setMcmOpen((v) => !v);
                    }}
                  >
                    More Categories ▾
                  </button>
                  <div
                    className={`menu ${mcmAlignRight ? "menu-r" : ""}`.trim()}
                    id="mcm"
                    hidden={!mcmOpen}
                  >
                    {CATS.map((c) => (
                      <button
                        key={c[0]}
                        type="button"
                        className={cat === c[0] ? "on" : undefined}
                        onClick={() => {
                          setCat(c[0]);
                          setPanel(null);
                          setOpenId(null);
                          if (fold !== "all") setFold("inbox");
                          setPage(1);
                          setMcmOpen(false);
                        }}
                      >
                        {c[1]} {c[0]}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {!isDesktop && sbDrawer && (
            <div
              className="sb-backdrop"
              aria-hidden="true"
              onClick={() => setSbDrawer(false)}
            />
          )}

          <div className="body">
            <aside
              ref={asideRef}
              id="sb"
              aria-label="Folders navigation"
              aria-hidden={!isDesktop && !sbDrawer ? true : undefined}
              className={`${sbCompact ? "sm" : ""} ${
                sbDrawer ? "dr" : ""
              }`.trim()}
            >
              {FOLD.map(([k, , label]) =>
                k === "compose" ? (
                  <button
                    key={k}
                    type="button"
                    className="comp"
                    title={`Compose a GigMail to ${GIGMAILS_INBOX}`}
                    onClick={() => {
                      setSbDrawer(false);
                      openCompose({}, null);
                    }}
                  >
                    <span className="nv-ic">
                      <PencilIcon size={20} />
                    </span>
                    <span className="lb">Compose</span>
                  </button>
                ) : (
                  <button
                    key={k}
                    type="button"
                    className={`nv ${
                      (k === "sub" ? panel === "sub" : fold === k && !panel)
                        ? "on"
                        : ""
                    }`}
                    onClick={() => {
                      setPanel(k === "sub" ? "sub" : null);
                      if (k !== "sub") setFold(k);
                      setOpenId(null);
                      setSel([]);
                      setPage(1);
                      setSbDrawer(false);
                    }}
                  >
                    <span className="nv-ic">
                      <FolderIcon name={k} size={20} />
                    </span>
                    <span className="lb">{label}</span>
                    {(["inbox", "outbox", "drafts", "scheduled"].includes(k) ||
                      (["starred", "snoozed", "spam", "trash"].includes(k) &&
                        countFolder(k) > 0)) &&
                      !sbCompact && <em>{countFolder(k)}</em>}
                  </button>
                )
              )}
              <div className="promo">
                <b>Go Premium · Business</b>
                <div className="promo-desc">
                  {businessActive
                    ? "General Advert Posting active!"
                    : `Post general adverts as mails (KSh ${BUSINESS_MONTHLY_PRICE}/mo)`}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (businessActive) {
                      openCompose({ kind: "advert" }, null);
                    } else {
                      setDefaultPayPlan("business_monthly");
                      setPanel("sub");
                      setOpenId(null);
                    }
                    setSbDrawer(false);
                  }}
                >
                  {businessActive ? "Post Advert Mail" : "Upgrade Now"}
                </button>
              </div>
            </aside>

            <main id="mn">
            {panel ? (
              <Suspense fallback={PANEL_FALLBACK}>
                <Panels
                  panel={panel}
                  user={user}
                  gigs={gigs}
                  state={state}
                  mod={mod}
                  paid={paid}
                  accUntil={accUntil}
                  subPlan={subPlan}
                  subUntil={subUntil}
                  businessActive={businessActive}
                  payments={data.access.payments}
                  defaultPayPlan={defaultPayPlan}
                  applyQuota={applyQuota}
                  realtimeTick={realtimeTick}
                  onAccessExpired={() => void refreshState()}
                  onBack={() => {
                    setPanel(null);
                    setOpenId(null);
                  }}
                  onSelectPanel={(p) => {
                    if (p === "pay") setDefaultPayPlan("worker");
                    setPanel(p);
                    setOpenId(null);
                  }}
                  onSelectFold={(f) => {
                    setPanel(null);
                    setOpenId(null);
                    setFold(f);
                    setPage(1);
                  }}
                  onOpenGig={(gigId) => {
                    setPanel(null);
                    setOpenId(gigId);
                  }}
                  onOpenComposePrefill={(d) => openCompose(d, null)}
                  onRunSavedSearch={(qStr) => {
                    setQs(qStr);
                    setPanel(null);
                    setOpenId(null);
                    setFold("all");
                    setPage(1);
                  }}
                  onExportCsv={handleExportCsv}
                  onLogout={handleLogout}
                  onRefresh={async () => {
                    await refreshState();
                  }}
                  toast={toast}
                />
              </Suspense>
            ) : activeGig ? (
              <Suspense fallback={PANEL_FALLBACK}>
                <GigDetail
                  gig={activeGig}
                  user={user}
                  state={state}
                  mod={mod}
                  paid={paid}
                  applyQuota={applyQuota}
                  nowMs={nowMs}
                  avs={avs}
                  rem={rem}
                  locked={locked}
                  translations={translations}
                  currentLang={currentLangMap[activeGig.id]}
                  onTranslate={(id, lang) => void handleTranslate(id, lang)}
                  onBack={() => setOpenId(null)}
                  onOpenPay={(plan) => {
                    setDefaultPayPlan(plan || "worker");
                    setPanel("pay");
                    setOpenId(null);
                  }}
                  onOptimisticStar={(id) => void handleToggleStarById(id)}
                  onQuotaUpdate={handleQuotaUpdate}
                  onRefresh={async () => {
                    await refreshState();
                  }}
                  toast={toast}
                />
              </Suspense>
            ) : fold === "drafts" ? (
              <div className="pn">
                <h2>📝 Private Drafts</h2>
                <p style={{ color: "var(--mu)", marginTop: 0 }}>
                  Unsent gigs from Compose are saved privately here so you can
                  finish and send them publicly to <b>{GIGMAILS_INBOX}</b>{" "}
                  anytime (cleaned automatically after {MAIL_RETENTION_DAYS}{" "}
                  days).
                </p>
                {state.drafts.length ? (
                  state.drafts.map((d, i) => (
                    <div
                      key={d.id ?? i}
                      className="card"
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "10px",
                        flexWrap: "wrap",
                      }}
                    >
                      <div>
                        <small style={{ color: "var(--rd)", fontWeight: 600 }}>
                          Draft
                        </small>{" "}
                        · <b>{d.title || "(no title)"}</b> · {d.cat || "General"}
                        {d.pay ? ` · ${mon(Number(d.pay))}` : ""}
                        <div style={{ fontSize: "12px", color: "var(--mu)" }}>
                          To: {GIGMAILS_INBOX}
                          {d.desc ? ` — ${String(d.desc).slice(0, 80)}` : ""}
                        </div>
                      </div>
                      <div style={{ display: "flex", gap: "6px" }}>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => openCompose(d, d.id ?? null)}
                        >
                          Resume &amp; Send
                        </button>
                        <button
                          type="button"
                          className="pill"
                          onClick={async () => {
                            if (d.id !== undefined) {
                              const prevDrafts = state.drafts;
                              setData((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      state: {
                                        ...prev.state,
                                        drafts: prev.state.drafts.filter(
                                          (x) => x.id !== d.id
                                        ),
                                      },
                                    }
                                  : prev
                              );
                              toast("Draft deleted");
                              try {
                                await apiFetch(`/api/drafts/${d.id}`, {
                                  method: "DELETE",
                                });
                                void syncDeltaRef.current();
                              } catch (err) {
                                setData((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        state: {
                                          ...prev.state,
                                          drafts: prevDrafts,
                                        },
                                      }
                                    : prev
                                );
                                toast(
                                  err instanceof Error
                                    ? err.message
                                    : "Could not delete draft"
                                );
                              }
                            }
                          }}
                        >
                          🗑️ Delete
                        </button>
                      </div>
                    </div>
                  ))
                ) : (
                  "No drafts. Unfinished gigs from Compose are saved here."
                )}
              </div>
            ) : (
              <>
                <div className="act">
                  <input
                    type="checkbox"
                    aria-label="Select all"
                    checked={
                      pageItems.length > 0 && sel.length === pageItems.length
                    }
                    onChange={(e) => {
                      setSel(
                        e.target.checked ? pageItems.map((g) => g.id) : []
                      );
                    }}
                  />
                  <button
                    type="button"
                    className="pill ref-pill"
                    aria-label="Refresh feed"
                    title="Refresh"
                    onClick={() =>
                      void refreshState().then(() => toast("Feed refreshed"))
                    }
                  >
                    <RefreshIcon size={18} />
                  </button>
                  {sel.length > 0 && (
                    <>
                      {selectedHasUnarchived && !isTrash && !isSpam && (
                        <button
                          type="button"
                          className="pill"
                          onClick={() => void handleBatch("b-archive")}
                        >
                          🗄️ Archive
                        </button>
                      )}
                      {selectedHasArchived && !isTrash && !isSpam && (
                        <button
                          type="button"
                          className="pill"
                          onClick={() => void handleBatch("b-unarchive")}
                        >
                          📥 Unarchive
                        </button>
                      )}
                      <button
                        type="button"
                        className="pill"
                        onClick={() =>
                          void handleBatch(isStarredFold ? "b-unstar" : "b-star")
                        }
                      >
                        {isStarredFold ? "☆ Unstar" : "⭐ Star"}
                      </button>
                      <button
                        type="button"
                        className="pill"
                        onClick={() =>
                          void handleBatch(isSnoozedFold ? "b-unsnz" : "b-snz")
                        }
                      >
                        {isSnoozedFold ? "⏰ Unsnooze" : "🕒 Snooze 1d"}
                      </button>
                      <button
                        type="button"
                        className="pill"
                        onClick={() =>
                          void handleBatch(isSpam ? "b-unspam" : "b-spam")
                        }
                      >
                        {isSpam ? "✅ Not spam" : "⚠️ Spam"}
                      </button>
                      <button
                        type="button"
                        className="pill"
                        onClick={() =>
                          void handleBatch(isTrash ? "b-res" : "b-trash")
                        }
                      >
                        {isTrash ? "♻️ Restore" : "🗑️ Delete"}
                      </button>
                      {isTrash && (
                        <button
                          type="button"
                          className="pill"
                          onClick={() => void handleBatch("b-del")}
                        >
                          🗑️ Delete forever
                        </button>
                      )}
                      <button
                        type="button"
                        className="pill"
                        onClick={() => void handleBatch("b-read")}
                      >
                        Mark read
                      </button>
                      <button
                        type="button"
                        className="pill"
                        onClick={() => void handleBatch("b-unread")}
                      >
                        Mark unread
                      </button>
                      <select
                        aria-label="Apply label to selected"
                        value=""
                        onChange={(e) => {
                          const v = e.target.value;
                          if (v === "__clear__") {
                            void handleBatch("b-label", "");
                          } else if (v) {
                            void handleBatch("b-label", v);
                          }
                        }}
                      >
                        <option value="">🏷 Label…</option>
                        <option value="Urgent">Urgent</option>
                        <option value="Follow-up">Follow-up</option>
                        <option value="Shortlisted">Shortlisted</option>
                        <option value="Saved">Saved</option>
                        <option value="__clear__">Clear label</option>
                      </select>
                    </>
                  )}
                  <span className="act-sp" />
                  <select
                    id="fa"
                    aria-label="Availability filter"
                    value={flt.av}
                    onChange={(e) =>
                      setFlt((prev) => ({ ...prev, av: e.target.value }))
                    }
                  >
                    <option value="">Any availability</option>
                    {["AVAILABLE", "LIMITED", "FULL", "EXPIRED"].map((x) => (
                      <option key={x} value={x}>
                        {x}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    id="fm"
                    aria-label="Minimum pay in KSh"
                    placeholder="Min KSh"
                    value={flt.min}
                    onChange={(e) =>
                      setFlt((prev) => ({ ...prev, min: e.target.value }))
                    }
                  />
                  <select
                    id="fs"
                    aria-label="Sort order"
                    value={flt.sort}
                    onChange={(e) =>
                      setFlt((prev) => ({ ...prev, sort: e.target.value }))
                    }
                  >
                    <option value="date">Soonest</option>
                    <option value="pay">Highest pay</option>
                    <option value="pos">Most positions</option>
                  </select>
                  <button
                    type="button"
                    className="pill"
                    onClick={async () => {
                      const clean = qs.trim();
                      if (!clean) {
                        toast("Type a search first");
                        return;
                      }
                      const nextSaved = [
                        ...new Set([...(state.saved || []), clean]),
                      ];
                      await apiFetch("/api/user/settings", {
                        method: "PATCH",
                        body: JSON.stringify({ saved: nextSaved }),
                      });
                      await refreshState();
                      toast("Search saved (see Settings)");
                    }}
                  >
                    Save search
                  </button>
                </div>

                {fold === "outbox" && (
                  <div className="wiki">
                    📤 <b>Private Outbox ({user.email}):</b> All gigs &amp; adverts
                    you have privately replied or applied to, plus items you
                    composed to <b>{GIGMAILS_INBOX}</b> ({MAIL_RETENTION_DAYS}-day
                    disappearing mail retention).
                  </div>
                )}

                {fold === "spam" && (
                  <div className="wiki" style={{ background: "var(--ol)" }}>
                    ⚠️ <b>Private Spam:</b> Gigmails is purely for gigs and jobs
                    (except Business Plan adverts). Spam is private to you and{" "}
                    <b>automatically cleaned globally within 3 hours</b>.
                  </div>
                )}

                {fold === "trash" && (
                  <div className="wiki" style={{ background: "var(--ol)" }}>
                    🗑️ <b>Private Trash:</b> Deleted gigs and spam remain private
                    here for <b>{MAIL_RETENTION_DAYS} days</b> before permanent
                    removal. Select items to <b>♻️ Restore</b> or{" "}
                    <b>Delete forever</b>.
                  </div>
                )}

                {fold === "snoozed" && (
                  <div className="wiki">
                    🕒 <b>Snoozed:</b> Snoozed gigs temporarily leave your Inbox
                    and return automatically as unread when the snooze timer
                    expires.
                  </div>
                )}

                {fold === "scheduled" && (
                  <div className="wiki">
                    📅 <b>Scheduled:</b> Shows your scheduled-send GigMails
                    queued for <b>{GIGMAILS_INBOX}</b> and confirmed booked work
                    shifts.
                  </div>
                )}

                {(fold === "inbox" || fold === "all") && (
                  <>
                    <div className="where-bar">
                      <b className="where-title">Where?</b>
                      <div className="where-inputs">
                        {locLabels.map(([k, placeholder]) => (
                          <React.Fragment key={k}>
                            <input
                              list={`dl_${k}`}
                              placeholder={placeholder}
                              aria-label={placeholder}
                              value={lf[k]}
                              onChange={(e) =>
                                updateLocFilter(k, e.target.value)
                              }
                            />
                            <datalist id={`dl_${k}`}>
                              {locOptions(k).map((opt) => (
                                <option key={opt} value={opt} />
                              ))}
                            </datalist>
                          </React.Fragment>
                        ))}
                        <button
                          type="button"
                          className="pill"
                          onClick={clearLocFilter}
                        >
                          Clear
                        </button>
                      </div>
                      <small className="where-hint">
                        {
                          [
                            "Showing all areas",
                            "Countrywide",
                            "County-wide",
                            "Town-wide",
                            "Estate only",
                          ][locLevel]
                        }
                        . Fill only the levels you want: country, county, town,
                        estate.
                      </small>
                    </div>

                    <div className="safety-banner" role="note">
                      🛡️ <b>Safety first:</b> {SAFETY_JOB_FEE_NOTICE}
                    </div>

                    {paid ? (
                      <div className="plan-notice plan-active">
                        <div>
                          🔓 Access is active{" "}
                          {user.admin
                            ? "(admin)"
                            : `until ${new Date(accUntil).toLocaleString()}`}
                          . You can reply to task owners and see their contacts.
                        </div>
                        {applyQuota && !user.admin && (
                          <div className="apply-quota-meter">
                            <b>
                              Applications today: {applyQuota.used}/
                              {applyQuota.limit}
                            </b>{" "}
                            <span>
                              ({applyQuota.remaining} left)
                            </span>
                            {applyQuota.remaining <= 1 && (
                              <button
                                type="button"
                                className="pill"
                                onClick={() => {
                                  setDefaultPayPlan("apply_boost");
                                  setPanel("pay");
                                  setOpenId(null);
                                }}
                              >
                                Boost +{applyQuota.boostExtra} ·{" "}
                                {mon(applyQuota.boostPrice)}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="plan-notice">
                        <div className="plan-text">
                          <b>Worker Plan:</b> browsing every inbox is free.
                          Replying to task owners and viewing contacts costs{" "}
                          <b>{mon(WORKER_PLAN_PRICE)}</b> for 12 hours (or{" "}
                          {mon(WORKER_ANNUAL_PRICE)}/year), activated upon Admin
                          approval. Task owners are exempt.
                        </div>
                        <button
                          type="button"
                          className="plan-pay-btn"
                          onClick={() => {
                            setDefaultPayPlan("worker");
                            setPanel("pay");
                            setOpenId(null);
                          }}
                        >
                          Worker Plan · Pay {mon(WORKER_PLAN_PRICE)}
                        </button>
                      </div>
                    )}

                    <div className="cat-panel">
                      <div className="cat-panel-text">
                        <b>
                          Gigmails ·{" "}
                          {cat && wikiCatMeta
                            ? wikiCatMeta[0]
                            : `All ${CATS.length} categories`}
                        </b>{" "}
                        — {wikiGigs.length} live gigs · avg {mon(wikiAvg)} ·{" "}
                        {cat && wikiCatMeta
                          ? `typical market rate ${mon(wikiCatMeta[2])}/day · skills: ${wikiCatMeta[3]}`
                          : "pick a category for its pay guide and skills"}
                        . Taskers find gigs here; task owners post them with
                        Compose. Search tips:{" "}
                        <i>security guard nairobi today min:1500 available</i>
                      </div>
                      <div className="cat-panel-actions">
                        <button
                          type="button"
                          className="pill"
                          onClick={() => {
                            setPanel("gp");
                            setOpenId(null);
                          }}
                        >
                          Browse catalogue
                        </button>
                        <button
                          type="button"
                          className="pill"
                          onClick={() => {
                            setPanel("addgig");
                            setOpenId(null);
                          }}
                        >
                          + ADD GIG
                        </button>
                      </div>
                    </div>
                  </>
                )}

                {pageItems.length > 0 ? (
                  pageItems.map((g) => {
                    const [stLabel, stColor] = avs(g);
                    const isRead = state.read.includes(g.id);
                    const isStarred = state.stars.includes(g.id);
                    const isChecked = sel.includes(g.id);
                    const isVer = g.verified || mod.ver.includes(g.emp);
                    const remain = rem(g);
                    const appStatus = state.apps[g.id]?.s;
                    const labelText = state.labels[g.id];
                    const msgCount = (state.msgs[g.id] || []).length;
                    const ownerAppCount = isMine(g)
                      ? state.ownerApps?.[g.id]?.length || 0
                      : 0;
                    const isArchived = (state.archived || []).includes(g.id);
                    const isFocused = focusedGigId === g.id;
                    return (
                      <GigRow
                        key={g.id}
                        gig={g}
                        isRead={isRead}
                        isStarred={isStarred}
                        isArchived={isArchived}
                        isChecked={isChecked}
                        isFocused={isFocused}
                        isVer={isVer}
                        remain={remain}
                        stLabel={stLabel}
                        stColor={stColor}
                        appStatus={appStatus}
                        labelText={labelText}
                        msgCount={msgCount}
                        ownerAppCount={ownerAppCount}
                        isSnoozedFold={isSnoozedFold}
                        snoozeUntil={state.snz[g.id]}
                        nowMs={nowMs}
                        onOpen={handleOpenGig}
                        onToggleCheck={handleToggleCheck}
                        onToggleStar={handleToggleStar}
                        onQuickAction={handleQuickAction}
                      />
                    );
                  })
                ) : (
                  <div className="empty-fold">
                    <div className="empty-fold-title">
                      {qs.trim()
                        ? `No matches for "${qs.trim()}"`
                        : fold === "outbox"
                        ? "Your Outbox is empty."
                        : fold === "starred"
                        ? "No starred gigs yet."
                        : fold === "snoozed"
                        ? "No snoozed gigs right now."
                        : fold === "scheduled"
                        ? "Nothing scheduled yet."
                        : fold === "spam"
                        ? "Spam folder is clean."
                        : fold === "trash"
                        ? "Trash is empty."
                        : "Nothing here yet."}
                    </div>
                    <p className="empty-fold-sub">
                      {qs.trim()
                        ? "Try clearing your search query or switching to All Gigs."
                        : fold === "outbox"
                        ? "Gigs you apply to or compose will appear here automatically."
                        : fold === "starred"
                        ? "Click ☆ on any gig row or press 's' to save it here for quick access."
                        : fold === "snoozed"
                        ? "Snooze any gig from its detail page to bring it back later as unread."
                        : fold === "scheduled"
                        ? "Use Schedule send in Compose or wait for confirmed bookings."
                        : fold === "spam"
                        ? "Reported spam is auto-removed globally within 3 hours."
                        : fold === "trash"
                        ? `Deleted mails stay here for ${MAIL_RETENTION_DAYS} days before automatic removal.`
                        : "Try another category or clear location filters."}
                    </p>
                    <div style={{ display: "flex", gap: "8px", justifyContent: "center", flexWrap: "wrap" }}>
                      {(qs.trim() || cat || LK.some((k) => Boolean(lf[k]))) && (
                        <button
                          type="button"
                          className="pill"
                          onClick={() => {
                            setQs("");
                            setCat(null);
                            clearLocFilter();
                          }}
                        >
                          Clear filters
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn o"
                        onClick={() => {
                          setPanel("addgig");
                          setOpenId(null);
                        }}
                      >
                        ➕ ADD GIG
                      </button>
                    </div>
                  </div>
                )}

                <div className="act" style={{ position: "static" }}>
                  <span>
                    Showing{" "}
                    {filteredList.length ? (safePage - 1) * ps + 1 : 0}–
                    {Math.min(safePage * ps, filteredList.length)} of{" "}
                    {filteredList.length} gigs
                  </span>
                  <button
                    type="button"
                    className="pill"
                    title="Keyboard shortcuts (?)"
                    onClick={() => setShortcutsOpen(true)}
                  >
                    ⌨️ Shortcuts (?)
                  </button>
                  <span style={{ flex: 1 }} />
                  {Array.from({ length: pc }, (_, i) => {
                    const pNum = i + 1;
                    const active = pNum === safePage;
                    return (
                      <button
                        key={pNum}
                        type="button"
                        className={`pill ${active ? "on" : ""}`}
                        style={
                          active
                            ? { background: "var(--g)", color: "#fff" }
                            : undefined
                        }
                        onClick={() => setPage(pNum)}
                      >
                        {pNum}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
            </main>
          </div>
        </div>

        {!isDesktop && !composeOpen && (
          <button
            type="button"
            className="fab-comp"
            aria-label="Compose GigMail"
            onClick={() => openCompose({}, null)}
          >
            <PencilIcon size={20} />
            <span>Compose</span>
          </button>
        )}

        <nav className="mo" id="mo" aria-label="Bottom navigation">
          {[
            ["inbox", "Inbox"],
            ["outbox", "Outbox"],
            ["compose", "Compose"],
            ["scheduled", "Booked"],
            ["wallet", "Wallet"],
          ].map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={
                (k === "wallet" && panel === "wallet") ||
                (k !== "wallet" && k !== "compose" && fold === k && !panel)
                  ? "on"
                  : undefined
              }
              onClick={() => {
                if (k === "compose") {
                  openCompose({}, null);
                } else if (k === "wallet") {
                  setPanel("wallet");
                  setOpenId(null);
                } else {
                  setPanel(null);
                  setOpenId(null);
                  setFold(k);
                  setPage(1);
                }
              }}
            >
              {k === "wallet" ? (
                <ActionIcon name="wallet" size={18} />
              ) : (
                <FolderIcon name={k} size={18} />
              )}
              <span>{label}</span>
            </button>
          ))}
        </nav>
      </div>

      <Suspense fallback={null}>
        {composeOpen && (
          <ComposeModal
            open={composeOpen}
            userEmail={user.email}
            businessActive={businessActive}
            approvedTypes={mod.types}
            initialDraft={composeDraft}
            draftId={composeDraftId}
            onClose={() => setComposeOpen(false)}
            onOpenUpgrade={() => {
              setComposeOpen(false);
              setDefaultPayPlan("business_monthly");
              setPanel("sub");
              setOpenId(null);
            }}
            onPublished={async (newId, meta) => {
              setComposeOpen(false);
              setPanel(null);
              if (meta?.spamRouted) {
                setFold("spam");
              } else if (meta?.publishStatus === "scheduled") {
                setFold("scheduled");
              } else {
                setFold("inbox");
              }
              await refreshState();
              setOpenId(newId);
            }}
            onDraftSaved={async (savedId) => {
              setComposeDraftId(savedId || null);
              await refreshState();
            }}
            toast={toast}
          />
        )}
      </Suspense>

      {shortcutsOpen && (
        <div
          className="sc-modal-bg"
          role="dialog"
          aria-modal="true"
          aria-label="Keyboard shortcuts"
          onClick={() => setShortcutsOpen(false)}
        >
          <div className="sc-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sc-modal-hd">
              <b>⌨️ Keyboard shortcuts</b>
              <button
                type="button"
                className="pill"
                onClick={() => setShortcutsOpen(false)}
              >
                ✕ Close
              </button>
            </div>
            <div className="sc-grid">
              <div><kbd>j</kbd> / <kbd>k</kbd></div>
              <div>Move down / up in gig list</div>
              <div><kbd>Enter</kbd> or <kbd>o</kbd></div>
              <div>Open focused gig</div>
              <div><kbd>x</kbd></div>
              <div>Select / unselect focused gig</div>
              <div><kbd>s</kbd></div>
              <div>Star / unstar focused gig</div>
              <div><kbd>e</kbd></div>
              <div>Archive / unarchive focused gig</div>
              <div><kbd>#</kbd></div>
              <div>Move focused gig to Trash</div>
              <div><kbd>r</kbd></div>
              <div>Refresh feed</div>
              <div><kbd>/</kbd></div>
              <div>Focus search bar</div>
              <div><kbd>?</kbd></div>
              <div>Toggle this shortcuts help</div>
            </div>
          </div>
        </div>
      )}

      {toastState && (
        <div
          id="toast"
          className={toastState.onUndo ? "has-undo" : undefined}
          style={{ display: "block" }}
        >
          <span>{toastState.msg}</span>
          {toastState.onUndo && (
            <button
              type="button"
              className="toast-undo"
              onClick={() => {
                const fn = toastState.onUndo;
                setToastState(null);
                if (toastTimerRef.current) {
                  window.clearTimeout(toastTimerRef.current);
                }
                if (fn) void fn();
              }}
            >
              Undo
            </button>
          )}
        </div>
      )}
    </>
  );
}
