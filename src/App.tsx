import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CATS,
  FOLD,
  GIGMAILS_INBOX,
  ST,
  TODAY,
  fd,
  getGigOwnerAddress,
  hm,
  mon,
  type GigRecord,
} from "./shared/gigmailsData";
import {
  apiFetch,
  setAuthToken,
  type AuthUser,
  type DraftEntry,
  type FullStateResponse,
  type LocFilter,
  type TranslationResult,
} from "./api/client";
import { AuthScreen } from "./components/AuthScreen";
import { ComposeModal } from "./components/ComposeModal";
import { GigDetail } from "./components/GigDetail";
import { Panels } from "./components/Panels";

const LK: (keyof LocFilter)[] = ["country", "county", "town", "estate"];
const EMPTY_LF: LocFilter = { country: "", county: "", town: "", estate: "" };

const SPLASH_STEPS = [
  "Loading your workspace…",
  "Synchronizing your gigs…",
  "Checking your schedule…",
  "Preparing your inbox…",
];

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [booting, setBooting] = useState(false);
  const [bootStep, setBootStep] = useState(0);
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
  const [lf, setLf] = useState<LocFilter>(EMPTY_LF);

  // UI chrome state
  const [sbCompact, setSbCompact] = useState(false);
  const [sbDrawer, setSbDrawer] = useState(false);
  const [mcmOpen, setMcmOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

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

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
    }, 2800);
  }, []);

  const refreshState = useCallback(async () => {
    const res = await apiFetch<FullStateResponse>("/api/state");
    setData(res);
    if (res.state.lf) {
      setLf(res.state.lf);
    }
    return res;
  }, []);

  // Theme sync
  useEffect(() => {
    const theme = data?.state.theme;
    if (theme) {
      document.documentElement.dataset.theme = theme;
    } else {
      delete document.documentElement.dataset.theme;
    }
  }, [data?.state.theme]);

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

  // Boot sequence after login
  const handleAuthenticated = useCallback(
    async (authedUser: AuthUser) => {
      setUser(authedUser);
      setBooting(true);
      setBootStep(1);
      try {
        const statePromise = apiFetch<FullStateResponse>("/api/state");
        for (let i = 1; i <= 4; i++) {
          setBootStep(i);
          await new Promise((r) => setTimeout(r, 150));
        }
        const res = await statePromise;
        setData(res);
        setLf(res.state.lf || EMPTY_LF);
        setCat(null);
        setFold("inbox");
        setOpenId(null);
        setPanel(null);
        setSel([]);
        setPage(1);
        setQs("");
      } catch (err) {
        toast(err instanceof Error ? err.message : "Failed to load workspace");
        setAuthToken(null);
        setUser(null);
      } finally {
        setBooting(false);
      }
    },
    [toast]
  );

  // Live 4s background polling for payment approvals, scheduled sends, snoozes, and notifications
  const prevPaidRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (!user || !data || booting) return;
    prevPaidRef.current = data.access.paid;
  }, [user, data?.access.paid, booting]);

  useEffect(() => {
    if (!user || booting) return;
    const timer = window.setInterval(() => {
      void apiFetch<FullStateResponse>("/api/state")
        .then((res) => {
          setData(res);
        })
        .catch(() => {});
    }, 4000);
    return () => window.clearInterval(timer);
  }, [user, booting]);

  const handleLogout = async () => {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } catch {
      // Ignore errors on logout cleanup
    }
    setAuthToken(null);
    setUser(null);
    setData(null);
    setComposeOpen(false);
    setOpenId(null);
    setPanel(null);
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
  const unreadNotifications = data?.unreadNotifications || 0;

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
      if (!user.admin && mod.removed.includes(g.id)) return false;
      if (targetFold === "trash") return t;
      if (targetFold === "spam") return sp && !t;
      if (t || sp) return false;

      if (g.publishStatus === "scheduled") {
        return targetFold === "scheduled";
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
          return (!state.apps[g.id] || hasReplies) && !snoozed(g);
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
      if (!qs || !state) return true;
      let q = qs.toLowerCase();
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
            : hay.includes(w)
        );
    },
    [qs, state, avs]
  );

  const filteredList = useMemo(() => {
    let l = gigs.filter((g) => inFold(g, fold));
    if (cat && (fold === "inbox" || fold === "all")) {
      l = l.filter((g) => g.cat === cat);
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

  const handleToggleStar = async (e: React.MouseEvent, gigId: string) => {
    e.stopPropagation();
    try {
      await apiFetch(`/api/gigs/${encodeURIComponent(gigId)}/flag`, {
        method: "POST",
        body: JSON.stringify({ action: "star" }),
      });
      await refreshState();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not star gig");
    }
  };

  const handleBatch = async (action: string) => {
    if (!sel.length) return;
    try {
      await apiFetch("/api/gigs/batch", {
        method: "POST",
        body: JSON.stringify({ action, ids: sel }),
      });
      setSel([]);
      if (action === "b-snz") toast("Snoozed 1 day");
      else if (action === "b-unsnz") toast("Moved back to Inbox");
      else if (action === "b-unspam") toast("Moved out of Spam");
      else if (action === "b-trash") toast("Moved to Trash");
      else if (action === "b-res") toast("Restored from Trash");
      else if (action === "b-del") toast("Deleted forever");
      await refreshState();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Batch action failed");
    }
  };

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

  // Auth / Splash gates
  if (!user) {
    return (
      <>
        <AuthScreen onAuthenticated={(u) => void handleAuthenticated(u)} />
        {toastMsg && (
          <div id="toast" style={{ display: "block" }}>
            {toastMsg}
          </div>
        )}
      </>
    );
  }

  if (booting || !data || !state) {
    const pct = Math.max(25, bootStep * 25);
    return (
      <div id="spl">
        <div className="ico" style={{ height: "110px" }} />
        <div className="wmk" style={{ height: "44px" }} />
        <div style={{ color: "var(--mu)" }}>
          Your Gig Inbox. Your Time. Your Earnings.
        </div>
        <div className="bar">
          <i id="pb" style={{ width: `${pct}%` }} />
          <span
            className="ico rn"
            id="rn"
            style={{ height: "22px", left: `${pct}%` }}
          />
        </div>
        <div id="pm" style={{ color: "var(--mu)", fontSize: "13px" }}>
          {SPLASH_STEPS[Math.max(0, bootStep - 1)] || SPLASH_STEPS[0]}
        </div>
      </div>
    );
  }

  // Toolbar buttons
  const toolbarButtons: [string, string, string][] = [
    ["sel", "☑️", "Select"],
    ["ref", "🔄", "Refresh"],
    ["today", "✅", "Today’s Tasks"],
    ["cal", "📅", "Calendar"],
    ["con", "👥", "Contacts"],
    ["email", "📧", "Email Alerts"],
    ["notif", "🔔", "Notifications"],
    ["more", "⋮", "More"],
    ["sup", "🎧", "Support"],
    ["set", "⚙️", "Settings"],
    ["wallet", "👛", "Wallet"],
    ["sub", "👑", "Upgrade Account"],
  ];
  if (user.admin) {
    toolbarButtons.splice(5, 0, ["admin", "🛡️", "Admin"]);
  }

  // Pagination & view list
  const ps = 25;
  const pc = Math.max(1, Math.ceil(filteredList.length / ps));
  const safePage = Math.min(page, pc);
  const pageItems = filteredList.slice((safePage - 1) * ps, safePage * ps);
  const isTrash = fold === "trash";
  const isSpam = fold === "spam";
  const isSnoozedFold = fold === "snoozed";
  const isStarredFold = fold === "starred";
  const activeGig = openId ? gigs.find((g) => g.id === openId) : null;

  // Wiki metrics
  const wikiGigs = gigs.filter(
    (g) => (!cat || g.cat === cat) && g.date >= TODAY && g.publishStatus !== "scheduled"
  );
  const wikiAvg = wikiGigs.length
    ? Math.round(wikiGigs.reduce((a, g) => a + g.pay, 0) / wikiGigs.length)
    : 0;
  const wikiCatMeta = cat ? CATS.find((c) => c[0] === cat) : null;

  const locLevel = LK.reduce((acc, k, idx) => (lf[k] ? idx + 1 : acc), 0);
  const locLabels: [keyof LocFilter, string][] = [
    ["country", "🌍 Country"],
    ["county", "County"],
    ["town", "Town"],
    ["estate", "Estate"],
  ];

  return (
    <>
      <div id="app">
        <header>
          <button
            type="button"
            className="ic"
            id="hb"
            style={{ fontSize: "22px", padding: "4px 8px", borderRadius: "50%" }}
            aria-label="Toggle sidebar"
            onClick={() => {
              if (window.innerWidth < 900) {
                setSbDrawer((v) => !v);
              } else {
                setSbCompact((v) => !v);
              }
            }}
          >
            ☰
          </button>
          <div className="brand">
            <span className="ico" style={{ height: "40px" }} />
            <span
              className="wmk2"
              style={{ height: "46px", marginLeft: "6px" }}
            />
          </div>
          <input
            id="q"
            placeholder="Search gigs, wages, locations, employers, dates and skills…"
            aria-label="Search"
            title="Try: security guard nairobi today min:1500 available is:starred"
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
          <div className="tb" id="tb">
            {toolbarButtons.map(([k, icon, label]) => (
              <button
                key={k}
                type="button"
                title={label}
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
                    setPanel(k);
                    setOpenId(null);
                  }
                }}
              >
                <span>
                  {icon}
                  {(k === "notif" || k === "email") && unreadNotifications > 0 && (
                    <sup
                      style={{
                        background: "var(--rd)",
                        color: "#fff",
                        borderRadius: "8px",
                        padding: "0 4px",
                        fontSize: "10px",
                      }}
                    >
                      {unreadNotifications}
                    </sup>
                  )}
                </span>
                <span className="hm" style={{ fontSize: "10px" }}>
                  {label.split(" ")[0]}
                </span>
              </button>
            ))}
            <button
              type="button"
              className="av"
              title={user.email}
              onClick={() => {
                setPanel("me");
                setOpenId(null);
              }}
            >
              {(user.name[0] || "U").toUpperCase()}
            </button>
          </div>
        </header>

        <div className="cats">
          <div className="cs" id="cs">
            {CATS.map((c) => (
              <button
                key={c[0]}
                type="button"
                className={cat === c[0] ? "on" : undefined}
                onClick={() => {
                  setCat((cur) => (cur === c[0] ? null : c[0]));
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
          <div className="mc">
            <button
              type="button"
              className="pill"
              onClick={() => setMcmOpen((v) => !v)}
            >
              More Categories ▾
            </button>
            <div className="menu" id="mcm" hidden={!mcmOpen}>
              {CATS.map((c) => (
                <button
                  key={c[0]}
                  type="button"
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

        <div className="body">
          <aside
            id="sb"
            className={`${sbCompact ? "sm" : ""} ${sbDrawer ? "dr" : ""}`.trim()}
          >
            {FOLD.map(([k, icon, label]) =>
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
                  <span>✏️</span>
                  <span className="lb">Compose</span>
                </button>
              ) : (
                <button
                  key={k}
                  type="button"
                  className={`nv ${fold === k && !panel ? "on" : ""}`}
                  onClick={() => {
                    setPanel(k === "sub" ? "sub" : null);
                    if (k !== "sub") setFold(k);
                    setOpenId(null);
                    setSel([]);
                    setPage(1);
                    setSbDrawer(false);
                  }}
                >
                  <span>{icon}</span>
                  <span className="lb">{label}</span>
                  {(["inbox", "outbox", "drafts", "scheduled"].includes(k) ||
                    (["starred", "snoozed", "spam", "trash"].includes(k) &&
                      countFolder(k) > 0)) &&
                    !sbCompact && <em>{countFolder(k)}</em>}
                </button>
              )
            )}
            <div className="promo">
              <div style={{ fontSize: "26px" }}>📢</div>
              <b>Go Premium · Business</b>
              <div>
                {businessActive
                  ? "General Advert Posting active!"
                  : "Post general adverts as mails (KSh 299/mo)"}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (businessActive) {
                    openCompose({ kind: "advert" }, null);
                  } else {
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
                onBack={() => {
                  setPanel(null);
                  setOpenId(null);
                }}
                onSelectPanel={(p) => {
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
            ) : activeGig ? (
              <GigDetail
                gig={activeGig}
                user={user}
                state={state}
                mod={mod}
                paid={paid}
                avs={avs}
                rem={rem}
                locked={locked}
                translations={translations}
                currentLang={currentLangMap[activeGig.id]}
                onTranslate={(id, lang) => void handleTranslate(id, lang)}
                onBack={() => setOpenId(null)}
                onOpenPay={() => {
                  setPanel("pay");
                  setOpenId(null);
                }}
                onRefresh={async () => {
                  await refreshState();
                }}
                toast={toast}
              />
            ) : fold === "drafts" ? (
              <div className="pn">
                <h2>📝 Private Drafts</h2>
                <p style={{ color: "var(--mu)", marginTop: 0 }}>
                  Unsent gigs from Compose are saved privately here so you can
                  finish and send them publicly to <b>{GIGMAILS_INBOX}</b>{" "}
                  anytime (cleaned automatically after 45 days).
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
                              await apiFetch(`/api/drafts/${d.id}`, {
                                method: "DELETE",
                              });
                              await refreshState();
                              toast("Draft deleted");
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
                    className="pill"
                    onClick={() =>
                      void refreshState().then(() => toast("Feed refreshed"))
                    }
                  >
                    🔄
                  </button>
                  {sel.length > 0 && (
                    <>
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
                    </>
                  )}
                  <span style={{ flex: 1 }} />
                  <select
                    id="fa"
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
                    placeholder="Min KSh"
                    value={flt.min}
                    onChange={(e) =>
                      setFlt((prev) => ({ ...prev, min: e.target.value }))
                    }
                  />
                  <select
                    id="fs"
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
                    💾 Save search
                  </button>
                </div>

                {fold === "outbox" && (
                  <div className="wiki">
                    📤 <b>Private Outbox ({user.email}):</b> All gigs &amp; adverts
                    you have privately replied or applied to, plus items you
                    composed to <b>{GIGMAILS_INBOX}</b> (45-day retention).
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
                    here for <b>45 days</b> before permanent removal. Select
                    items to <b>♻️ Restore</b> or <b>Delete forever</b>.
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
                    <div
                      className="act"
                      style={{ position: "static", background: "var(--gl)" }}
                    >
                      <b>📍 Where?</b>
                      {locLabels.map(([k, placeholder]) => (
                        <React.Fragment key={k}>
                          <input
                            list={`dl_${k}`}
                            placeholder={placeholder}
                            value={lf[k]}
                            onChange={(e) => updateLocFilter(k, e.target.value)}
                            style={{
                              padding: "5px 8px",
                              border: "1px solid var(--ln)",
                              borderRadius: "8px",
                              background: "var(--sf)",
                              width: "130px",
                            }}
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
                      <small>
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

                    {paid ? (
                      <div
                        className="wiki"
                        style={{
                          background: "#e6f4ea",
                          borderLeftColor: "#137333",
                        }}
                      >
                        🔓 Access is active{" "}
                        {user.admin
                          ? "(admin)"
                          : `until ${new Date(accUntil).toLocaleString()}`}
                        . You can reply to task owners and see their contacts.
                      </div>
                    ) : (
                      <div className="wiki" style={{ background: "var(--ol)" }}>
                        🔒 Worker Plan: browsing every inbox is free. Replying to
                        task owners and viewing contacts costs <b>KSh 10</b> for
                        12 hours (or KSh 3,650/year), activated upon Admin
                        approval. Task owners are exempt.{" "}
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            setPanel("pay");
                            setOpenId(null);
                          }}
                        >
                          Worker Plan · Pay KSh 10
                        </button>
                      </div>
                    )}

                    <div className="wiki">
                      📖{" "}
                      <b>
                        Gigmails ·{" "}
                        {cat && wikiCatMeta
                          ? `${wikiCatMeta[1]} ${cat}`
                          : `All ${CATS.length} categories`}
                      </b>{" "}
                      — {wikiGigs.length} live gigs · avg {mon(wikiAvg)} ·{" "}
                      {cat && wikiCatMeta
                        ? `typical market rate ${mon(wikiCatMeta[2])}/day · skills: ${wikiCatMeta[3]}`
                        : "pick a category for its pay guide and skills"}
                      . Taskers find gigs here; task owners post them with
                      Compose. Search tips:{" "}
                      <i>security guard nairobi today min:1500 available</i>
                      <br />
                      <button
                        type="button"
                        className="pill"
                        onClick={() => {
                          setPanel("gp");
                          setOpenId(null);
                        }}
                      >
                        📖 Browse catalogue
                      </button>{" "}
                      <button
                        type="button"
                        className="pill"
                        onClick={() => {
                          setPanel("addgig");
                          setOpenId(null);
                        }}
                      >
                        ➕ ADD GIG
                      </button>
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
                    return (
                      <div
                        key={g.id}
                        className={`row ${isRead ? "rd" : ""}`}
                        onClick={() => setOpenId(g.id)}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          aria-label="Select"
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            setSel((prev) =>
                              e.target.checked
                                ? [...prev, g.id]
                                : prev.filter((x) => x !== g.id)
                            );
                          }}
                        />
                        <button
                          type="button"
                          className={`star ${isStarred ? "on" : ""}`}
                          aria-label="Star"
                          onClick={(e) => void handleToggleStar(e, g.id)}
                        >
                          {isStarred ? "★" : "☆"}
                        </button>
                        <div className="t" style={{ fontWeight: 700 }}>
                          <span
                            className="ico"
                            style={{
                              height: "11px",
                              verticalAlign: "-1px",
                              marginRight: "4px",
                            }}
                          />
                          {g.emp}
                          {g.sample && <span className="smp">SAMPLE</span>}
                          {isVer && " ✔️"}
                        </div>
                        <div>
                          <span className="t">
                            {g.publishStatus === "scheduled" && (
                              <>
                                <span
                                  className="smp"
                                  style={{
                                    color: "var(--g)",
                                    borderColor: "var(--g)",
                                  }}
                                >
                                  🕒 SCHED
                                </span>{" "}
                              </>
                            )}
                            {(g.kind === "offer" ||
                              g.kind === "wanted" ||
                              g.kind === "advert") && (
                              <>
                                <span
                                  className="smp"
                                  style={{
                                    color:
                                      g.kind === "advert"
                                        ? "var(--g)"
                                        : "var(--o)",
                                    borderColor:
                                      g.kind === "advert"
                                        ? "var(--g)"
                                        : "var(--o)",
                                  }}
                                >
                                  {g.kind === "advert"
                                    ? "📢 ADVERT"
                                    : g.kind === "offer"
                                    ? "OFFER"
                                    : "WANTED"}
                                </span>{" "}
                              </>
                            )}
                            {g.title}
                          </span>
                          <span className="d">
                            {g.desc}
                            {labelText ? ` · 🏷 ${labelText}` : ""}
                            {appStatus ? ` · ${appStatus}` : ""}
                            {ownerAppCount > 0
                              ? ` · 📥 ${ownerAppCount} applicant${
                                  ownerAppCount > 1 ? "s" : ""
                                }`
                              : ""}
                            {msgCount > 0 ? ` · 💬 ${msgCount}` : ""}
                            {isSnoozedFold && state.snz[g.id]
                              ? ` · ⏰ ${new Date(state.snz[g.id]).toLocaleDateString()}`
                              : ""}
                          </span>
                        </div>
                        <div className="hd">📍 {g.loc}</div>
                        <div className="hd">📅 {fd(g.date)}</div>
                        <div className="hd">
                          🕐 {hm(g.st)}–{hm(g.en)}
                        </div>
                        <div className="hd">{g.hrs} hrs</div>
                        <div className="pay hd">{mon(g.pay)}</div>
                        <div
                          className={`st ${stColor}`}
                          title={`${remain} of ${g.total} positions left`}
                        >
                          ● {stLabel}
                          {(stLabel === "AVAILABLE" || stLabel === "LIMITED") &&
                            ` · ${remain}`}
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div
                    style={{
                      padding: "50px",
                      textAlign: "center",
                      color: "var(--mu)",
                    }}
                  >
                    Nothing here yet. Try another category or clear filters.
                    <br />
                    <br />
                    Can’t find your gig?{" "}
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
                )}

                <div className="act" style={{ position: "static" }}>
                  <span>
                    Showing{" "}
                    {filteredList.length ? (safePage - 1) * ps + 1 : 0}–
                    {Math.min(safePage * ps, filteredList.length)} of{" "}
                    {filteredList.length} gigs
                  </span>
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

        <nav className="mo" id="mo">
          {[
            ["inbox", "📥 Inbox"],
            ["outbox", "📤 Outbox"],
            ["compose", "✏️ Compose"],
            ["scheduled", "📅 Booked"],
            ["wallet", "👛 Wallet"],
          ].map(([k, label]) => (
            <button
              key={k}
              type="button"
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
              {label}
            </button>
          ))}
        </nav>
      </div>

      <ComposeModal
        open={composeOpen}
        userEmail={user.email}
        businessActive={businessActive}
        initialDraft={composeDraft}
        draftId={composeDraftId}
        onClose={() => setComposeOpen(false)}
        onOpenUpgrade={() => {
          setComposeOpen(false);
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

      {toastMsg && (
        <div id="toast" style={{ display: "block" }}>
          {toastMsg}
        </div>
      )}
    </>
  );
}
