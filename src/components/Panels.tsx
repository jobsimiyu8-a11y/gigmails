import React, { useEffect, useRef, useState } from "react";
import {
  APPLY_BASE_LIMIT,
  APPLY_BOOST_EXTRA,
  APPLY_BOOST_PRICE,
  APPLY_WINDOW_HOURS,
  BUSINESS_ANNUAL_PRICE,
  BUSINESS_MONTHLY_PRICE,
  CAT2,
  CATS,
  MAIL_RETENTION_DAYS,
  PAYMENT_PLANS,
  PROH,
  PROHT,
  REG,
  ST,
  TODAY,
  WORKER_ANNUAL_PRICE,
  WORKER_PLAN_PRICE,
  categoryMatchesExact,
  fd,
  formatNairobiTime,
  hm,
  hue,
  mon,
  type GigRecord,
  type PlanTypeId,
} from "../shared/gigmailsData";
import {
  ApiError,
  apiFetch,
  setAuthToken,
  type AdminOverviewResponse,
  type AlertPrefs,
  type ApplyQuotaInfo,
  type AuthUser,
  type DraftEntry,
  type ModStatePayload,
  type NotificationItem,
  type NotificationsListResponse,
  type PaymentEntry,
  type UserStatePayload,
} from "../api/client";

interface PanelsProps {
  panel: string;
  user: AuthUser;
  gigs: GigRecord[];
  state: UserStatePayload;
  mod: ModStatePayload;
  paid: boolean;
  accUntil: number;
  subPlan: string;
  subUntil: number;
  businessActive: boolean;
  payments: PaymentEntry[];
  defaultPayPlan?: PlanTypeId;
  applyQuota?: ApplyQuotaInfo;
  realtimeTick?: number;
  onAccessExpired?: () => void;
  onBack: () => void;
  onSelectPanel: (p: string) => void;
  onSelectFold: (f: string) => void;
  onOpenGig: (gigId: string) => void;
  onOpenComposePrefill: (d: DraftEntry) => void;
  onRunSavedSearch: (q: string) => void;
  onExportCsv: () => void;
  onLogout: () => Promise<void>;
  onRefresh: () => Promise<void>;
  toast: (msg: string) => void;
}

const IN_STYLE: React.CSSProperties = {
  width: "100%",
  padding: "9px",
  margin: "4px 0",
  border: "1px solid var(--ln)",
  borderRadius: "8px",
  background: "var(--sf)",
};

function formatCountdown(targetTs: number, nowTs: number): string {
  const diff = Math.max(0, targetTs - nowTs);
  if (diff <= 0) return "Expired";
  const totalSec = Math.floor(diff / 1000);
  const days = Math.floor(totalSec / 86400);
  const hrs = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (days > 0) return `${days}d ${hrs}h ${mins}m`;
  return `${hrs}h ${String(mins).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`;
}

function playBeepAlert(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch {
    // ignore audio errors
  }
}

export const Panels: React.FC<PanelsProps> = ({
  panel,
  user,
  gigs,
  state,
  mod,
  paid,
  accUntil,
  subPlan,
  subUntil,
  businessActive,
  payments,
  defaultPayPlan,
  applyQuota,
  realtimeTick = 0,
  onAccessExpired,
  onBack,
  onSelectPanel,
  onSelectFold,
  onOpenGig,
  onOpenComposePrefill,
  onRunSavedSearch,
  onExportCsv,
  onLogout,
  onRefresh,
  toast,
}) => {
  // Catalogue search state
  const [catSearch, setCatSearch] = useState("");

  // ADD GIG state
  const [nName, setNName] = useState("");
  const [nSuperCat, setNSuperCat] = useState("Other / New Gig");
  const [nDesc, setNDesc] = useState("");
  const [nPay, setNPay] = useState("");
  const [nReq, setNReq] = useState("");
  const [addRegConfirm, setAddRegConfirm] = useState(false);

  // Payment & Plan state
  const [selectedPlan, setSelectedPlan] = useState<PlanTypeId>(
    panel === "sub" ? "business_monthly" : defaultPayPlan || "worker"
  );
  const explicitPlanRef = useRef(false);
  const [payPhone, setPayPhone] = useState("");
  const [payCode, setPayCode] = useState("");
  const [optimisticPays, setOptimisticPays] = useState<PaymentEntry[]>([]);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const expiredNotifiedRef = useRef<string>("");

  useEffect(() => {
    if (panel === "pay") {
      if (explicitPlanRef.current) {
        explicitPlanRef.current = false;
      } else {
        setSelectedPlan(defaultPayPlan || "worker");
      }
    }
  }, [panel, defaultPayPlan]);

  // Live countdown ticker for active plans on Pay / Sub panels
  useEffect(() => {
    if ((panel !== "sub" && panel !== "pay") || user.admin) return;
    const hasActive = (paid && accUntil > 0) || (businessActive && subUntil > 0);
    if (!hasActive) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowTick(now);
      const wExp = paid && accUntil > 0 && accUntil <= now;
      const bExp = businessActive && subUntil > 0 && subUntil <= now;
      if (wExp || bExp) {
        const key = `${wExp ? accUntil : 0}:${bExp ? subUntil : 0}`;
        if (expiredNotifiedRef.current !== key) {
          expiredNotifiedRef.current = key;
          onAccessExpired?.();
        }
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [panel, paid, accUntil, businessActive, subUntil, user.admin, onAccessExpired]);

  // Prune optimistic payments once real payment rows appear from server
  useEffect(() => {
    if (!optimisticPays.length) return;
    const serverCodes = new Set(payments.map((p) => p.code));
    setOptimisticPays((prev) => prev.filter((p) => !serverCodes.has(p.code)));
  }, [payments, optimisticPays.length]);

  // Email Notification Simulation state
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [hasMoreNotifs, setHasMoreNotifs] = useState(false);
  const [notifTab, setNotifTab] = useState<
    "all" | "gig_match" | "status_change" | "prefs"
  >("all");
  const [alertPrefs, setAlertPrefs] = useState<AlertPrefs>(
    state.alertPrefs || {
      matchEmail: true,
      statusEmail: true,
      categories: [],
      minPay: 0,
    }
  );

  // Admin state
  const [adTab, setAdTab] = useState<"gigs" | "types" | "users" | "pay" | "set">(
    "gigs"
  );
  const [adQuery, setAdQuery] = useState("");
  const [adminData, setAdminData] = useState<AdminOverviewResponse | null>(null);
  const [adPaynum, setAdPaynum] = useState("");
  const [adBaseLimit, setAdBaseLimit] = useState(String(APPLY_BASE_LIMIT));
  const [adWindowHours, setAdWindowHours] = useState(String(APPLY_WINDOW_HOURS));
  const [adBoostPrice, setAdBoostPrice] = useState(String(APPLY_BOOST_PRICE));
  const [adBoostExtra, setAdBoostExtra] = useState(String(APPLY_BOOST_EXTRA));
  const adSettingsInitRef = useRef(false);
  const [blockIpInput, setBlockIpInput] = useState("");
  const [blockReasonInput, setBlockReasonInput] = useState("");
  const [adGigsLimit, setAdGigsLimit] = useState(40);
  const [adPayLimit, setAdPayLimit] = useState(50);
  const [adUsersLimit, setAdUsersLimit] = useState(50);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const prevWaitingRef = useRef<number | null>(null);

  // Account password rotation state
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confPw, setConfPw] = useState("");

  // Settings reset confirmation
  const [confirmReset, setConfirmReset] = useState(false);
  const [busy, setBusy] = useState(false);

  const sched = (g: GigRecord) => {
    const a = state.apps[g.id];
    return (
      Boolean(a) &&
      a.s !== "Withdrawn" &&
      a.s !== "Rejected" &&
      ST.indexOf(a.s) >= 3
    );
  };

  const ap = gigs.filter(sched);

  const conflict = (g: GigRecord) =>
    gigs.find(
      (o) =>
        o.id !== g.id &&
        sched(o) &&
        o.date === g.date &&
        Math.abs(o.st - g.st) < Math.max(o.hrs, g.hrs) + 1 &&
        o.st < g.st + g.hrs + 1 &&
        g.st < o.st + o.hrs + 1
    );

  const byId = (id: string) => gigs.find((g) => g.id === id);

  // Build Community Catalogue CL()
  const buildCL = () => {
    const seen = new Set<string>();
    const combined: { n: string; ds: string }[] = [];
    for (const c of state.custom || []) {
      const k = `${c.n}|${c.ds}`;
      if (!seen.has(k)) {
        seen.add(k);
        combined.push({ n: c.n, ds: c.ds });
      }
    }
    for (const t of mod.types || []) {
      const k = `${t.n}|${t.ds}`;
      if (!seen.has(k)) {
        seen.add(k);
        combined.push({ n: t.n, ds: t.ds });
      }
    }
    if (!combined.length) return CAT2;
    return CAT2.concat([
      [
        "Community-submitted gig types",
        "Pending review. You can still post them.",
        combined
          .map(
            (x) =>
              `${x.n.replace(/[|:]/g, " ")}:${x.ds.replace(/[|]/g, " ")}`
          )
          .join("|"),
      ],
    ]);
  };

  const loadNotifications = async (appendOffset = 0) => {
    try {
      const res = await apiFetch<NotificationsListResponse>(
        `/api/notifications?limit=50&offset=${appendOffset}`
      );
      if (appendOffset > 0) {
        setNotifications((prev) => {
          const seen = new Set(prev.map((n) => n.id));
          return [...prev, ...(res.notifications || []).filter((n) => !seen.has(n.id))];
        });
      } else {
        setNotifications(res.notifications || []);
      }
      setHasMoreNotifs(Boolean(res.hasMore));
      if (res.alertPrefs) {
        setAlertPrefs(res.alertPrefs);
      }
    } catch {
      // Ignore transient load errors
    }
  };

  useEffect(() => {
    if (panel === "notif" || panel === "email") {
      void loadNotifications(0);
    }
  }, [panel, realtimeTick]);

  const loadAdmin = async (
    q = adQuery,
    limits = { gigs: adGigsLimit, pay: adPayLimit, users: adUsersLimit }
  ) => {
    if (!user.admin) return;
    try {
      const res = await apiFetch<AdminOverviewResponse>(
        `/api/admin/overview?q=${encodeURIComponent(q)}&gigsLimit=${limits.gigs}&paymentsLimit=${limits.pay}&usersLimit=${limits.users}`
      );
      const nextWaiting = res.counts.paymentsWaiting;
      if (
        soundEnabled &&
        prevWaitingRef.current !== null &&
        nextWaiting > prevWaitingRef.current
      ) {
        playBeepAlert();
      }
      prevWaitingRef.current = nextWaiting;
      setAdminData(res);
      setAdPaynum((cur) => (cur ? cur : res.paynum || ""));
      if (res.applySettings && !adSettingsInitRef.current) {
        adSettingsInitRef.current = true;
        setAdBaseLimit(String(res.applySettings.baseLimit));
        setAdWindowHours(String(res.applySettings.windowHours));
        setAdBoostPrice(String(res.applySettings.boostPrice));
        setAdBoostExtra(String(res.applySettings.boostExtra));
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to load admin view");
    }
  };

  useEffect(() => {
    if (panel === "admin" && user.admin) {
      void loadAdmin(adQuery, {
        gigs: adGigsLimit,
        pay: adPayLimit,
        users: adUsersLimit,
      });
    }
  }, [panel, adQuery, adTab, realtimeTick, adGigsLimit, adPayLimit, adUsersLimit]);

  const handleAddGigSubmit = async (regConfirmed = false) => {
    const n = nName.trim();
    const ds = nDesc.trim();
    const py = Number(nPay);
    const rq = nReq.trim();
    if (n.length < 3 || ds.length < 10 || !(py > 0)) {
      toast("Add a name, a description (10+ characters) and a payment in KES");
      return;
    }
    if (
      CAT2.some((s) =>
        s[2].split("|").some((x) => x.split(":")[0].toLowerCase() === n.toLowerCase())
      )
    ) {
      toast(`“${n}” is already in the catalogue. Search for it instead.`);
      return;
    }
    const checkText = `${n} ${ds} ${rq}`;
    if (PROH.test(checkText)) {
      toast("Blocked: this matches a prohibited gig type. See More ▸ Prohibited gigs.");
      return;
    }
    if (REG.test(checkText) && !regConfirmed) {
      setAddRegConfirm(true);
      return;
    }

    setBusy(true);
    try {
      await apiFetch("/api/catalogue/custom", {
        method: "POST",
        body: JSON.stringify({
          name: n,
          superCat: nSuperCat,
          description: ds,
          pay: py,
          requirements: rq,
          regConfirmed,
        }),
      });
      setAddRegConfirm(false);
      setNName("");
      setNDesc("");
      setNPay("");
      setNReq("");
      await onRefresh();
      toast("Submitted for review. You can post it from the catalogue.");
      onSelectPanel("gp");
    } catch (err) {
      if (err instanceof ApiError && err.code === "REG_CONFIRM") {
        setAddRegConfirm(true);
      } else {
        toast(err instanceof Error ? err.message : "Failed to submit gig type");
      }
    } finally {
      setBusy(false);
    }
  };

  const handlePaySubmit = async (planType: PlanTypeId = selectedPlan) => {
    const cleanCode = payCode.replace(/\s+/g, "").toUpperCase();
    const cleanPhone = payPhone.trim();
    const plan = PAYMENT_PLANS[planType];
    const optId = `OPT-${Date.now()}`;
    const optimisticEntry: PaymentEntry = {
      id: optId,
      phone: cleanPhone,
      code: cleanCode,
      day: TODAY,
      st: "pending",
      until: 0,
      planType: plan.id,
      amount: plan.amount,
      cycle: plan.cycleLabel,
    };

    setBusy(true);
    setOptimisticPays((prev) => [optimisticEntry, ...prev]);
    try {
      await apiFetch("/api/payments/submit", {
        method: "POST",
        body: JSON.stringify({ phone: cleanPhone, code: cleanCode, planType }),
      });
      setPayPhone("");
      setPayCode("");
      await onRefresh();
      toast(
        `${plan.title} pending Admin approval — unlocks automatically once approved.`
      );
    } catch (err) {
      setOptimisticPays((prev) => prev.filter((p) => p.id !== optId));
      toast(err instanceof Error ? err.message : "Payment submission failed");
    } finally {
      setBusy(false);
    }
  };

  const handleSettingsPatch = async (patch: Record<string, unknown>) => {
    try {
      await apiFetch("/api/user/settings", {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await onRefresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not save setting");
    }
  };

  const renderPanelContent = () => {
    if (panel === "today") {
      const todayGigs = ap.filter((g) => g.date === TODAY);
      const upcoming = ap.filter((g) => g.date > TODAY);
      return (
        <>
          <h2>✅ Today’s Tasks · {fd(TODAY)}</h2>
          {todayGigs.length ? (
            todayGigs.map((g) => (
              <div key={g.id} className="card">
                <b>{g.title}</b> · {g.emp}
                <br />
                {hm(g.st)}–{hm(g.en)} · {g.loc} · {mon(g.pay)} ·{" "}
                {state.apps[g.id]?.s}
              </div>
            ))
          ) : (
            <p>No confirmed gigs today.</p>
          )}
          <h3>Coming up</h3>
          {upcoming.length ? (
            upcoming.map((g) => (
              <div key={g.id} className="card">
                {fd(g.date)} · <b>{g.title}</b> · {hm(g.st)} · {mon(g.pay)} · ⏰
                reminder set
              </div>
            ))
          ) : (
            <p>Nothing booked. Apply to a gig and get accepted to see it here.</p>
          )}
        </>
      );
    }

    if (panel === "cal") {
      const days = Array.from({ length: 31 }, (_, i) => i + 1);
      const warnings = ap.filter((g) => conflict(g));
      return (
        <>
          <h2>📅 December 2026</h2>
          <div className="cal">
            {"Mon Tue Wed Thu Fri Sat Sun".split(" ").map((d) => (
              <div key={d} className="h">
                {d}
              </div>
            ))}
            <div />
            {days.map((d) => {
              const ds = "2026-12-" + String(d).padStart(2, "0");
              const dayGigs = ap.filter((g) => g.date === ds);
              return (
                <div
                  key={d}
                  style={ds === TODAY ? { background: "var(--gl)" } : undefined}
                >
                  <b>{d}</b>
                  {dayGigs.map((g) => (
                    <span
                      key={g.id}
                      className="chip"
                      style={{ background: hue(g.cat) }}
                    >
                      {hm(g.st).replace(":00", "")} {g.cat}
                    </span>
                  ))}
                </div>
              );
            })}
          </div>
          {warnings.length ? (
            <p style={{ color: "var(--rd)" }}>
              ⚠️ Overlap warning: {warnings.map((g) => g.title).join(", ")}
            </p>
          ) : (
            <p>No overlaps. Colour = category.</p>
          )}
        </>
      );
    }

    if (panel === "con") {
      const employers = [...new Set(gigs.map((g) => g.emp))].sort();
      return (
        <>
          <h2>👥 Contacts</h2>
          <p>Saved: {state.contacts.length}</p>
          <div className="grid">
            {employers.map((emp) => {
              const gigSample = gigs.find((g) => g.emp === emp);
              const isSaved = state.contacts.includes(emp);
              return (
                <div key={emp} className="card">
                  <b>{emp}</b>
                  <br />
                  <small>
                    {paid
                      ? gigSample?.contact || ""
                      : `🔒 Contact hidden until you pay KSh ${WORKER_PLAN_PRICE} today`}
                  </small>
                  <br />
                  <button
                    type="button"
                    className="pill"
                    onClick={async () => {
                      await apiFetch("/api/contacts/toggle", {
                        method: "POST",
                        body: JSON.stringify({ employer: emp }),
                      });
                      await onRefresh();
                      toast("Contacts updated");
                    }}
                  >
                    {isSaved ? "★ Saved" : "☆ Save"}
                  </button>
                </div>
              );
            })}
          </div>
        </>
      );
    }

    if (panel === "wallet") {
      const pend = Object.keys(state.apps)
        .filter(
          (k) =>
            state.apps[k].s === "Payment Pending" ||
            state.apps[k].s === "Completed"
        )
        .reduce((a, k) => a + (byId(k)?.pay || 0), 0);
      const paidTotal = state.tx.reduce((a, t) => a + t.amt, 0);
      const completedCount = Object.values(state.apps).filter(
        (a) => ST.indexOf(a.s) >= 6
      ).length;
      return (
        <>
          <h2>👛 Wallet</h2>
          <div className="grid">
            <div className="card">
              Available
              <br />
              <b className="pay" style={{ fontSize: "22px" }}>
                {mon(paidTotal)}
              </b>
            </div>
            <div className="card">
              Pending earnings
              <br />
              <b style={{ fontSize: "22px" }}>{mon(pend)}</b>
            </div>
            <div className="card">
              Completed gigs
              <br />
              <b style={{ fontSize: "22px" }}>{completedCount}</b>
            </div>
          </div>
          <p>
            <button
              type="button"
              className="btn"
              onClick={() => onSelectPanel("pay")}
            >
              🔓 Pay via M-Pesa (Worker / Business Plans)
            </button>{" "}
            <button
              type="button"
              className="btn o"
              onClick={() => onSelectPanel("sub")}
            >
              👑 View Plans
            </button>
          </p>
          <p style={{ color: "var(--mu)" }}>
            Tasker gig payouts and account upgrades settle via M-Pesa. The
            ledger below reflects completed gig earnings recorded in your
            Outbox.
          </p>
          <h3>Transactions</h3>
          {state.tx.length
            ? state.tx.map((t, idx) => (
                <div key={idx} className="card">
                  {t.d} · {t.ref} · <b>{mon(t.amt)}</b> · {t.note}
                </div>
              ))
            : "No transactions yet."}
        </>
      );
    }

    if (panel === "sub" || panel === "pay") {
      const planList = Object.values(PAYMENT_PLANS);
      const chosenPlan = PAYMENT_PLANS[selectedPlan] || PAYMENT_PLANS.worker;
      const myPays = [...optimisticPays, ...payments.slice().reverse()];
      const copyPaynum = () => {
        if (!mod.paynum) {
          toast("M-Pesa number not configured yet");
          return;
        }
        if (navigator.clipboard) {
          navigator.clipboard
            .writeText(mod.paynum)
            .then(
              () => toast(`Copied M-Pesa number: ${mod.paynum}`),
              () => toast("Copy blocked")
            );
        }
      };

      return (
        <>
          <h2>
            {panel === "sub"
              ? "👑 Go Premium · Plans & Business Adverts"
              : "🔓 Pay via M-Pesa · Worker & Business Plans"}
          </h2>
          <p style={{ color: "var(--mu)", marginTop: 0 }}>
            Pay with M-Pesa, then enter your M-Pesa confirmation code. Plans:{" "}
            <b>Worker Plan</b> (KSh {WORKER_PLAN_PRICE} for 12 hours or KSh{" "}
            {WORKER_ANNUAL_PRICE.toLocaleString()}/yr),{" "}
            <b>Business Plan</b> (KSh {BUSINESS_MONTHLY_PRICE}/month or KSh{" "}
            {BUSINESS_ANNUAL_PRICE.toLocaleString()}/yr for general advert posting), and{" "}
            <b>Apply Boost</b> (KSh {applyQuota?.boostPrice ?? APPLY_BOOST_PRICE} for +
            {applyQuota?.boostExtraPerPack ?? APPLY_BOOST_EXTRA} applies per{" "}
            {applyQuota?.windowHours ?? APPLY_WINDOW_HOURS}h window). Once Admin
            approves, your account unlocks automatically.
          </p>

          <div className="grid">
            <div className="card">
              <b>🧰 Worker Plan</b>
              <div>
                Status:{" "}
                {paid ? (
                  <span className="st green">
                    ● ACTIVE{" "}
                    {user.admin
                      ? "(admin)"
                      : `· ${formatCountdown(accUntil, nowTick)} left (until ${new Date(accUntil).toLocaleString()})`}
                  </span>
                ) : (
                  <span className="st grey">● STANDARD (KSh {WORKER_PLAN_PRICE} to reply)</span>
                )}
              </div>
              <small style={{ color: "var(--mu)" }}>
                General plan: KSh {WORKER_PLAN_PRICE} unlocks tasker replies &amp; contacts for
                12h (or KSh {WORKER_ANNUAL_PRICE.toLocaleString()}/yr).
              </small>
            </div>
            <div className="card">
              <b>📢 Business Plan (Go Premium)</b>
              <div>
                Status:{" "}
                {businessActive ? (
                  <span className="st green">
                    ● ACTIVE{" "}
                    {user.admin
                      ? "(admin)"
                      : subUntil > 0
                      ? `· ${formatCountdown(subUntil, nowTick)} left (until ${new Date(subUntil).toLocaleString()})`
                      : `(${subPlan})`}
                  </span>
                ) : (
                  <span className="st grey">● NOT ACTIVE</span>
                )}
              </div>
              <small style={{ color: "var(--mu)" }}>
                KSh {BUSINESS_MONTHLY_PRICE}/month (or KSh {BUSINESS_ANNUAL_PRICE.toLocaleString()}/yr)
                unlocks posting general adverts as mails publicly across categories.
              </small>
              {businessActive && (
                <div style={{ marginTop: "8px" }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => onOpenComposePrefill({ kind: "advert" })}
                  >
                    📢 Post General Advert Mail
                  </button>
                </div>
              )}
            </div>
            <div className="card">
              <b>⚡ Daily Applications Quota</b>
              <div>
                {applyQuota?.unlimited || user.admin ? (
                  <span className="st green">● UNLIMITED (Admin)</span>
                ) : applyQuota ? (
                  <span className={`st ${applyQuota.remaining > 0 ? "green" : "red"}`}>
                    Applications today: {applyQuota.used}/{applyQuota.limit}
                  </span>
                ) : (
                  <span className="st grey">
                    {APPLY_BASE_LIMIT} applies / {APPLY_WINDOW_HOURS}h
                  </span>
                )}
              </div>
              <small style={{ color: "var(--mu)", display: "block", marginTop: "4px" }}>
                {applyQuota && !applyQuota.unlimited && !user.admin
                  ? `${applyQuota.remaining} remaining · resets ${formatNairobiTime(applyQuota.resetsAt)}.`
                  : `Standard limit: ${APPLY_BASE_LIMIT} applications per ${APPLY_WINDOW_HOURS} hours.`}
              </small>
              {!user.admin && (
                <div style={{ marginTop: "8px" }}>
                  <button
                    type="button"
                    className="pill"
                    onClick={() => {
                      explicitPlanRef.current = true;
                      setSelectedPlan("apply_boost");
                      onSelectPanel("pay");
                    }}
                  >
                    ⚡ Boost +{applyQuota?.boostExtraPerPack ?? APPLY_BOOST_EXTRA} applies · KSh{" "}
                    {applyQuota?.boostPrice ?? APPLY_BOOST_PRICE}
                  </button>
                </div>
              )}
            </div>
          </div>

          {panel === "sub" ? (
            <>
              <h3>Choose a plan to proceed to Pay</h3>
              <div className="grid">
                {planList.map((pl) => (
                  <div key={pl.id} className="card">
                    <b>{pl.title}</b>
                    <div className="pay">KSh {pl.amount.toLocaleString()}</div>
                    <div
                      style={{
                        fontSize: "12px",
                        fontWeight: 600,
                        marginBottom: "4px",
                      }}
                    >
                      Cycle: {pl.cycleLabel}
                    </div>
                    <small
                      style={{
                        color: "var(--mu)",
                        display: "block",
                        marginBottom: "8px",
                      }}
                    >
                      {pl.desc}
                    </small>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        explicitPlanRef.current = true;
                        setSelectedPlan(pl.id);
                        onSelectPanel("pay");
                      }}
                    >
                      Select
                    </button>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div
                style={{
                  display: "flex",
                  gap: "6px",
                  flexWrap: "wrap",
                  alignItems: "center",
                  margin: "10px 0",
                }}
              >
                <button
                  type="button"
                  className="pill"
                  onClick={() => onSelectPanel("sub")}
                >
                  ← View all plans
                </button>
                {planList.map((pl) => (
                  <button
                    key={pl.id}
                    type="button"
                    className={`pill tab ${selectedPlan === pl.id ? "on" : ""}`}
                    onClick={() => setSelectedPlan(pl.id)}
                  >
                    {pl.title}
                  </button>
                ))}
              </div>

              <div className="card">
                <b>
                  Pay {mon(chosenPlan.amount)} via M-Pesa · {chosenPlan.title} (
                  {chosenPlan.cycleLabel})
                </b>
                <p>
                  Pay with M-Pesa, then enter your M-Pesa confirmation code.
                  Send <b>KSh {chosenPlan.amount.toLocaleString()}</b> to M-Pesa
                  number:{" "}
                  <b>{mod.paynum || "(M-Pesa number not configured yet)"}</b>{" "}
                  {mod.paynum && (
                    <button
                      type="button"
                      className="copy-btn"
                      onClick={copyPaynum}
                    >
                      📋 Copy
                    </button>
                  )}
                </p>
                <input
                  id="pp"
                  placeholder="Your M-Pesa phone (07…)"
                  style={IN_STYLE}
                  value={payPhone}
                  onChange={(e) => setPayPhone(e.target.value)}
                />
                <input
                  id="pc"
                  placeholder="M-Pesa confirmation code (10 characters)"
                  style={{ ...IN_STYLE, textTransform: "uppercase", letterSpacing: "0.5px" }}
                  maxLength={12}
                  value={payCode}
                  onChange={(e) =>
                    setPayCode(e.target.value.replace(/\s+/g, "").toUpperCase())
                  }
                />
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void handlePaySubmit(chosenPlan.id)}
                >
                  Submit {mon(chosenPlan.amount)} M-Pesa payment
                </button>
              </div>
            </>
          )}

          <h3>Your M-Pesa payment &amp; subscription requests</h3>
          {myPays.length
            ? myPays.map((p) => {
                const pInfo =
                  p.planType && p.planType in PAYMENT_PLANS
                    ? PAYMENT_PLANS[p.planType as PlanTypeId]
                    : PAYMENT_PLANS.worker;
                return (
                  <div key={p.id} className="card">
                    {p.day} · <b>{pInfo.title}</b> ({p.cycle || pInfo.cycleLabel}) ·{" "}
                    {mon(p.amount || pInfo.amount)} · code <b>{p.code}</b> ·{" "}
                    <b
                      style={{
                        color:
                          p.st === "approved"
                            ? "#137333"
                            : p.st === "declined"
                            ? "var(--rd)"
                            : "var(--o)",
                      }}
                    >
                      {p.st === "pending" ? "PENDING APPROVAL" : p.st.toUpperCase()}
                    </b>
                    {p.st === "approved" && p.until > 0 && (
                      <small style={{ color: "var(--mu)" }}>
                        {" "}
                        · Active until {new Date(p.until).toLocaleString()}
                      </small>
                    )}
                  </div>
                );
              })
            : "No payment requests yet."}
        </>
      );
    }

    if (panel === "gp") {
      const L = buildCL();
      const q = catSearch.trim().toLowerCase();
      return (
        <>
          <h2>📖 Gigmails Catalogue</h2>
          <p>
            A gig is a small, temporary, flexible or one-time job that someone
            can complete in exchange for payment. Tap a gig type to post it. To
            find live gigs, type it in the search bar.
          </p>
          <input
            id="cf"
            placeholder="Search the catalogue…"
            style={IN_STYLE}
            value={catSearch}
            onChange={(e) => setCatSearch(e.target.value)}
          />
          <p>
            <button
              type="button"
              className="btn o"
              onClick={() => onSelectPanel("addgig")}
            >
              ➕ ADD GIG
            </button>{" "}
            <button
              type="button"
              className="pill"
              onClick={() => onSelectPanel("proh")}
            >
              🚫 Prohibited gigs
            </button>{" "}
            <button
              type="button"
              className="pill"
              onClick={() => onSelectPanel("rules")}
            >
              📜 Publishing rules
            </button>
          </p>
          {L.map((s, i) => {
            const items = s[2].split("|");
            const visibleItems = items.filter(
              (x) => !q || x.toLowerCase().includes(q)
            );
            if (q && visibleItems.length === 0) return null;
            return (
              <details
                key={s[0]}
                className="card"
                open={Boolean(q && visibleItems.length > 0) || undefined}
              >
                <summary>
                  <b>{s[0]}</b> · {items.length} gigs
                </summary>
                {s[1] && (
                  <>
                    <small>{s[1]}</small>
                    <br />
                  </>
                )}
                {visibleItems.map((x) => {
                  const origIdx = items.indexOf(x);
                  const [n, ...d] = x.split(":");
                  return (
                    <button
                      key={`${i}.${origIdx}`}
                      type="button"
                      className="pill cc"
                      style={{ margin: "3px" }}
                      onClick={() => {
                        const cleanTitle = n;
                        const catMatch =
                          CATS.find(
                            (c) => c[0] === s[0].replace(/^\d+\.\s*/, "")
                          ) || ["Other Gigs"];
                        onOpenComposePrefill({
                          title: cleanTitle,
                          cat: catMatch[0],
                          desc: `${d.join(":") || cleanTitle} (Catalogue: ${s[0]})`,
                        });
                      }}
                    >
                      {n}
                      {d.length > 0 && (
                        <small style={{ color: "var(--mu)" }}>
                          {" "}
                          · {d.join(":")}
                        </small>
                      )}
                    </button>
                  );
                })}
              </details>
            );
          })}
        </>
      );
    }

    if (panel === "addgig") {
      return (
        <>
          <h2>➕ ADD GIG</h2>
          <p>
            Can’t find your gig in the catalogue? Create it. Every submission is
            screened against GM’s prohibited-activities policy.
          </p>
          <ol>
            <li>Search the catalogue.</li>
            <li>
              If it doesn’t exist, enter its name, description, category, price
              and requirements.
            </li>
            <li>GM checks it against prohibited activities.</li>
            <li>Approved new gig types can join the public catalogue.</li>
            <li>
              Future users can search, post, accept and complete that type of
              gig.
            </li>
          </ol>
          <div className="card">
            <input
              id="n1"
              placeholder="Gig name"
              style={IN_STYLE}
              value={nName}
              onChange={(e) => setNName(e.target.value)}
            />
            <select
              id="n2"
              style={IN_STYLE}
              value={nSuperCat}
              onChange={(e) => setNSuperCat(e.target.value)}
            >
              {CAT2.map((s) => (
                <option key={s[0]} value={s[0]}>
                  {s[0]}
                </option>
              ))}
              <option value="Other / New Gig">Other / New Gig</option>
            </select>
            <textarea
              id="n3"
              rows={3}
              placeholder="Describe the gig in simple words and say what you expect from the tasker"
              style={IN_STYLE}
              value={nDesc}
              onChange={(e) => setNDesc(e.target.value)}
            />
            <input
              id="n4"
              type="number"
              placeholder="Proposed payment (KES)"
              style={IN_STYLE}
              value={nPay}
              onChange={(e) => setNPay(e.target.value)}
            />
            <textarea
              id="n5"
              rows={2}
              placeholder="Requirements"
              style={IN_STYLE}
              value={nReq}
              onChange={(e) => setNReq(e.target.value)}
            />
            {addRegConfirm && (
              <div
                className="card"
                style={{
                  background: "var(--ol)",
                  borderColor: "var(--o)",
                }}
              >
                <b>Regulated service confirmation</b>
                <p style={{ margin: "4px 0" }}>
                  This looks like a regulated service. Do you hold the licence
                  or authorisation the law requires?
                </p>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void handleAddGigSubmit(true)}
                >
                  Yes, I hold licence
                </button>{" "}
                <button
                  type="button"
                  className="btn o"
                  onClick={() => {
                    setAddRegConfirm(false);
                    toast("Cancelled: licence confirmation required.");
                  }}
                >
                  Cancel
                </button>
              </div>
            )}
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void handleAddGigSubmit(false)}
            >
              Continue with new gig
            </button>
          </div>
          <p style={{ color: "var(--mu)" }}>
            New gig types start as Pending review in your catalogue and wait for
            admin approval before becoming public.
          </p>
        </>
      );
    }

    if (panel === "proh") {
      return (
        <>
          <h2>🚫 Prohibited gigs · GM safety policy</h2>
          <p>
            GM must not become a marketplace for criminal activities,
            exploitation or dangerous illegal services. These gig types are
            strictly prohibited.
          </p>
          {PROHT.map(([title, desc]) => (
            <div key={title} className="card">
              <b>{title}</b>
              <br />
              {desc}
            </div>
          ))}
          <h3>Important distinctions</h3>
          <ul>
            <li>
              Authorized cybersecurity testing is allowed; malicious hacking is
              prohibited.
            </li>
            <li>
              Licensed security services are allowed; contract violence is
              prohibited.
            </li>
            <li>
              Legitimate medical consultations are allowed; illegal medical
              practices are prohibited.
            </li>
            <li>
              Traditional wellness services are allowed subject to applicable
              laws; harmful treatments are prohibited.
            </li>
            <li>
              Legal professional companionship is allowed; prostitution and
              sexual exploitation are prohibited.
            </li>
            <li>
              Legitimate financial services are allowed; money laundering and
              fraud are prohibited.
            </li>
          </ul>
        </>
      );
    }

    if (panel === "rules") {
      return (
        <>
          <h2>📜 Universal publishing rules</h2>
          <p>
            Every gig, whether listed in the catalogue or submitted through ADD
            GIG, goes through the same checks:
          </p>
          <ol>
            <li>
              Title, employer, pay, positions, date, country, county, town,
              estate and duration are required.
            </li>
            <li>
              Taskers must explain why they suit the gig, list simple skills,
              and promise to be clean and well kempt, polite and punctual.
            </li>
            <li>
              The text is screened against the prohibited-gigs policy and
              blocked on a match.
            </li>
            <li>
              Regulated services (medical, legal, security, gas, healing) need a
              licence confirmation.
            </li>
            <li>
              Descriptions must be honest: no false medical claims or dangerous
              treatments.
            </li>
            <li>
              Hazardous and medical waste must be handled by authorized
              providers.
            </li>
          </ol>
          <p style={{ color: "var(--mu)" }}>
            Screenings run server-side on submission, and admins can moderate
            listings anytime.
          </p>
        </>
      );
    }

    if (panel === "notif" || panel === "email") {
      const matchAlerts = notifications.filter((n) => n.category === "gig_match");
      const statusAlerts = notifications.filter((n) => n.category === "status_change");
      const unreadCount = notifications.filter((n) => !n.read).length;
      const visibleAlerts =
        notifTab === "gig_match"
          ? matchAlerts
          : notifTab === "status_change"
          ? statusAlerts
          : notifications;

      const getCategoryBadge = (catName: string): [string, string] => {
        switch (catName) {
          case "gig_match":
            return ["✨ NEW GIG MATCH", "green"];
          case "status_change":
            return ["📋 STATUS CHANGE", "amber"];
          case "reply":
            return ["💬 REPLY", "grey"];
          case "payment":
            return ["💰 PAYMENT", "green"];
          default:
            return ["🔔 SYSTEM", "grey"];
        }
      };

      const markOneRead = async (id: number) => {
        await apiFetch(`/api/notifications/${id}/read`, { method: "POST" });
        await loadNotifications();
        await onRefresh();
      };

      const markAllRead = async () => {
        setBusy(true);
        try {
          await apiFetch("/api/notifications/read-all", { method: "POST" });
          await loadNotifications();
          await onRefresh();
          toast("All alerts marked read");
        } finally {
          setBusy(false);
        }
      };

      const scanMatches = async (includeDemo: boolean) => {
        setBusy(true);
        try {
          const res = await apiFetch<{ createdCount: number }>(
            "/api/notifications/simulate-matches",
            {
              method: "POST",
              body: JSON.stringify({ includeDemo }),
            }
          );
          await loadNotifications();
          await onRefresh();
          if (res.createdCount > 0) {
            toast(`Generated ${res.createdCount} simulated email alert${res.createdCount > 1 ? "s" : ""}`);
          } else {
            toast("No new unmatched gigs found for your current filters");
          }
        } catch (err) {
          toast(err instanceof Error ? err.message : "Could not scan gig matches");
        } finally {
          setBusy(false);
        }
      };

      const savePrefs = async () => {
        setBusy(true);
        try {
          await handleSettingsPatch({ alertPrefs });
          toast("Email alert preferences saved");
        } finally {
          setBusy(false);
        }
      };

      const alertTabs: [typeof notifTab, string][] = [
        ["all", `📬 All Alerts (${notifications.length})`],
        ["gig_match", `✨ New Gig Matches (${matchAlerts.length})`],
        ["status_change", `📋 Status Changes (${statusAlerts.length})`],
        ["prefs", "⚙️ Alert Preferences"],
      ];

      return (
        <>
          <h2>📧 Email Notification Simulation</h2>
          <p style={{ color: "var(--mu)", marginTop: 0 }}>
            Simulated email alert inbox for <b>{user.email}</b>. New gig matches,
            application status changes, replies, and payment updates appear here
            in-app (no external SMTP emails are sent).
          </p>

          <div
            style={{
              display: "flex",
              gap: "8px",
              flexWrap: "wrap",
              alignItems: "center",
              marginBottom: "10px",
            }}
          >
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void scanMatches(false)}
            >
              🔍 Scan for New Gig Matches
            </button>
            <button
              type="button"
              className="btn o"
              disabled={busy}
              onClick={() => void scanMatches(true)}
            >
              ⚡ Simulate Test Alerts
            </button>
            {unreadCount > 0 && (
              <button
                type="button"
                className="pill"
                disabled={busy}
                onClick={() => void markAllRead()}
              >
                ✓ Mark all read ({unreadCount})
              </button>
            )}
          </div>

          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "10px" }}>
            {alertTabs.map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`pill tab ${notifTab === k ? "on" : ""}`}
                onClick={() => setNotifTab(k)}
              >
                {label}
              </button>
            ))}
          </div>

          {notifTab === "prefs" ? (
            <div className="card">
              <h3 style={{ marginTop: 0 }}>⚙️ Alert Simulation Preferences</h3>
              <label style={{ display: "block", margin: "8px 0" }}>
                <input
                  type="checkbox"
                  checked={alertPrefs.matchEmail}
                  onChange={(e) =>
                    setAlertPrefs((prev) => ({
                      ...prev,
                      matchEmail: e.target.checked,
                    }))
                  }
                />{" "}
                <b>New Gig Match alerts</b> — notify me when newly published gigs
                match my criteria
              </label>
              <label style={{ display: "block", margin: "8px 0" }}>
                <input
                  type="checkbox"
                  checked={alertPrefs.statusEmail}
                  onChange={(e) =>
                    setAlertPrefs((prev) => ({
                      ...prev,
                      statusEmail: e.target.checked,
                    }))
                  }
                />{" "}
                <b>Application Status Change alerts</b> — notify me when an
                application moves through Submitted, Shortlisted, Accepted, Paid,
                or Rejected
              </label>
              <div style={{ margin: "10px 0" }}>
                <label style={{ display: "block", fontWeight: 600 }}>
                  Minimum pay for gig match alerts (KSh, optional):
                </label>
                <input
                  type="number"
                  min={0}
                  placeholder="0 (any pay)"
                  style={{ ...IN_STYLE, maxWidth: "220px" }}
                  value={alertPrefs.minPay || ""}
                  onChange={(e) =>
                    setAlertPrefs((prev) => ({
                      ...prev,
                      minPay: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                />
              </div>
              <div style={{ margin: "10px 0" }}>
                <b>Watched gig categories</b>{" "}
                <small style={{ color: "var(--mu)" }}>
                  (leave all unchecked to match every category)
                </small>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fill, minmax(175px, 1fr))",
                    gap: "6px",
                    marginTop: "6px",
                  }}
                >
                  {[
                    ...CATS.map(([catName, emoji]) => [catName, emoji] as const),
                    ...(mod.types || [])
                      .filter(
                        (t) =>
                          t.n &&
                          !CATS.some((c) => categoryMatchesExact(c[0], t.n))
                      )
                      .map((t) => [t.n, "✨"] as const),
                  ].map(([catName, emoji]) => {
                    const checked = alertPrefs.categories.some((c) =>
                      categoryMatchesExact(c, catName)
                    );
                    return (
                      <label key={catName} style={{ fontSize: "13px" }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setAlertPrefs((prev) => ({
                              ...prev,
                              categories: e.target.checked
                                ? prev.categories.some((c) =>
                                    categoryMatchesExact(c, catName)
                                  )
                                  ? prev.categories
                                  : [...prev.categories, catName]
                                : prev.categories.filter(
                                    (c) => !categoryMatchesExact(c, catName)
                                  ),
                            }))
                          }
                        />{" "}
                        {emoji} {catName}
                      </label>
                    );
                  })}
                </div>
              </div>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void savePrefs()}
              >
                Save Alert Preferences
              </button>
            </div>
          ) : visibleAlerts.length ? (
            visibleAlerts.map((n) => {
              const [badgeText, badgeColor] = getCategoryBadge(n.category);
              const linkedGig = n.gigId ? byId(n.gigId) : undefined;
              return (
                <div
                  key={n.id}
                  className="card"
                  style={
                    n.read
                      ? undefined
                      : {
                          borderColor: "var(--o)",
                          borderWidth: "2px",
                          background: "var(--ol)",
                        }
                  }
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "8px",
                      flexWrap: "wrap",
                      marginBottom: "4px",
                    }}
                  >
                    <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
                      <span className={`st ${badgeColor}`}>{badgeText}</span>
                      {!n.read && (
                        <span
                          style={{
                            fontSize: "10px",
                            fontWeight: 700,
                            color: "var(--rd)",
                          }}
                        >
                          ● UNREAD
                        </span>
                      )}
                      <b style={{ fontSize: "14px" }}>
                        {n.subject || "Gigmails Alert"}
                      </b>
                    </div>
                    <small style={{ color: "var(--mu)" }}>
                      {new Date(n.t).toLocaleString()}
                    </small>
                  </div>
                  <div
                    style={{
                      fontSize: "12px",
                      color: "var(--mu)",
                      marginBottom: "6px",
                    }}
                  >
                    From: <b>{n.from || "alerts@gigmails.com"}</b> → To:{" "}
                    <b>{n.to}</b>
                  </div>
                  <div style={{ marginBottom: "8px" }}>{n.text}</div>
                  <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                    {linkedGig && (
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: "5px 12px", fontSize: "12px" }}
                        onClick={() => {
                          if (!n.read) void markOneRead(n.id);
                          onOpenGig(linkedGig.id);
                        }}
                      >
                        Open Gig ▸
                      </button>
                    )}
                    {!n.read && (
                      <button
                        type="button"
                        className="pill"
                        onClick={() => void markOneRead(n.id)}
                      >
                        ✓ Mark read
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          ) : (
            <div className="card" style={{ color: "var(--mu)" }}>
              No simulated email alerts in this tab yet. Click{" "}
              <b>🔍 Scan for New Gig Matches</b> or{" "}
              <b>⚡ Simulate Test Alerts</b> above, or apply to a gig to see
              status change emails appear here.
            </div>
          )}
          {notifTab !== "prefs" && hasMoreNotifs && (
            <div style={{ marginTop: "8px" }}>
              <button
                type="button"
                className="pill"
                disabled={busy}
                onClick={() => void loadNotifications(notifications.length)}
              >
                Load older alerts
              </button>
            </div>
          )}
        </>
      );
    }

    if (panel === "admin" && user.admin) {
      const counts = adminData?.counts || {
        removed: mod.removed.length,
        typesWaiting: 0,
        paymentsWaiting: 0,
      };
      const tabs: [typeof adTab, string][] = [
        ["gigs", "Gigs"],
        ["types", "Gig types"],
        ["users", "Users"],
        ["pay", "Payments"],
        ["set", "Settings"],
      ];

      const decideAdminPayment = async (payId: string, decision: "ok" | "no") => {
        const nextStatus = decision === "ok" ? "approved" : "declined";
        const prevSnapshot = adminData;
        setAdminData((cur) => {
          if (!cur) return cur;
          return {
            ...cur,
            counts: {
              ...cur.counts,
              paymentsWaiting: Math.max(0, cur.counts.paymentsWaiting - 1),
            },
            payments: cur.payments.map((item) =>
              item.id === payId ? { ...item, st: nextStatus } : item
            ),
          };
        });
        try {
          await apiFetch(
            `/api/admin/payments/${encodeURIComponent(payId)}/decide`,
            {
              method: "POST",
              body: JSON.stringify({ decision }),
            }
          );
          toast(decision === "ok" ? "Payment approved & activated" : "Payment declined");
          await loadAdmin();
          await onRefresh();
        } catch (err) {
          setAdminData(prevSnapshot);
          toast(err instanceof Error ? err.message : "Could not update payment");
        }
      };

      return (
        <>
          <h2>🛡️ Admin · moderation</h2>
          <p>
            {counts.removed} gigs removed · {counts.typesWaiting} gig types
            waiting · {counts.paymentsWaiting} payments waiting
          </p>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
            {tabs.map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`pill tab ${adTab === k ? "on" : ""}`}
                onClick={() => setAdTab(k)}
              >
                {label}
                {k === "pay" && counts.paymentsWaiting > 0 && (
                  <span className="badge-cnt">{counts.paymentsWaiting}</span>
                )}
              </button>
            ))}
            <button
              type="button"
              className={`pill ${soundEnabled ? "on" : ""}`}
              style={soundEnabled ? { borderColor: "var(--g)", color: "var(--g)" } : undefined}
              onClick={() => {
                const next = !soundEnabled;
                setSoundEnabled(next);
                if (next) playBeepAlert();
              }}
              title="Play a soft chime when a new payment arrives"
            >
              {soundEnabled ? "🔔 Sound alerts ON" : "🔕 Sound alerts"}
            </button>
          </div>
          <div style={{ marginTop: "8px" }}>
            {adTab === "gigs" && (
              <>
                <input
                  id="adq"
                  placeholder="Search gigs by title, employer, ID or category…"
                  style={IN_STYLE}
                  value={adQuery}
                  onChange={(e) => setAdQuery(e.target.value)}
                />
                <small>
                  Showing {(adminData?.gigs || []).length} gigs. Removed gigs disappear for all users.
                </small>
                {(adminData?.gigs || []).map((g) => {
                  const isRemoved = (adminData?.removedIds || []).includes(g.id);
                  const isVer = (adminData?.verEmps || []).includes(g.emp);
                  return (
                    <div key={g.id} className="card">
                      <b>{g.title}</b> · {g.emp} · {g.id}
                      {g.ownerEmail ? ` · by ${g.ownerEmail}` : ""} ·{" "}
                      {mon(g.pay)}{" "}
                      {isRemoved && <span className="st red">REMOVED</span>}
                      <br />
                      <button
                        type="button"
                        className="pill"
                        onClick={async () => {
                          await apiFetch(
                            `/api/admin/gigs/${encodeURIComponent(g.id)}/toggle-remove`,
                            { method: "POST" }
                          );
                          await loadAdmin();
                          await onRefresh();
                        }}
                      >
                        {isRemoved ? "♻️ Restore" : "🗑️ Remove"}
                      </button>{" "}
                      <button
                        type="button"
                        className="pill"
                        onClick={async () => {
                          await apiFetch("/api/admin/employers/toggle-verify", {
                            method: "POST",
                            body: JSON.stringify({ employer: g.emp }),
                          });
                          await loadAdmin();
                          await onRefresh();
                        }}
                      >
                        {isVer ? "✔️ Unverify employer" : "✔️ Verify employer"}
                      </button>
                    </div>
                  );
                })}
                {adminData?.hasMoreGigs && (
                  <button
                    type="button"
                    className="pill"
                    onClick={() => setAdGigsLimit((n) => n + 40)}
                  >
                    Load more gigs
                  </button>
                )}
              </>
            )}

            {adTab === "types" &&
              ((adminData?.types || []).length
                ? adminData!.types.map((c) => (
                    <div key={c.id} className="card">
                      <b>{c.n}</b> · {c.sc} · {c.em}
                      <br />
                      {c.ds}
                      <br />
                      <b>{c.st}</b>{" "}
                      {c.st === "Pending review" && (
                        <>
                          <button
                            type="button"
                            className="btn"
                            onClick={async () => {
                              await apiFetch(`/api/admin/types/${c.id}/decide`, {
                                method: "POST",
                                body: JSON.stringify({ decision: "ok" }),
                              });
                              await loadAdmin();
                              await onRefresh();
                            }}
                          >
                            Approve
                          </button>{" "}
                          <button
                            type="button"
                            className="btn o"
                            onClick={async () => {
                              await apiFetch(`/api/admin/types/${c.id}/decide`, {
                                method: "POST",
                                body: JSON.stringify({ decision: "no" }),
                              });
                              await loadAdmin();
                              await onRefresh();
                            }}
                          >
                            Reject
                          </button>
                        </>
                      )}
                    </div>
                  ))
                : "No gig-type submissions yet.")}

            {adTab === "users" && (
              <>
                {(adminData?.users || []).length
                  ? adminData!.users.map((u) => (
                      <div key={u.email} className="card">
                        <b>{u.name}</b> · {u.email} · {u.gender || "–"} · Plan:{" "}
                        <b>{u.subPlan || "Worker"}</b>
                        {u.businessActive && " 📢"} · Worker reply access:{" "}
                        {u.accessToday ? "✅" : "🔒"}{" "}
                        {u.suspended && (
                          <span className="st red">SUSPENDED</span>
                        )}
                        <br />
                        <button
                          type="button"
                          className="pill"
                          onClick={async () => {
                            await apiFetch("/api/admin/users/toggle-suspend", {
                              method: "POST",
                              body: JSON.stringify({ email: u.email }),
                            });
                            await loadAdmin();
                          }}
                        >
                          {u.suspended ? "Reinstate" : "Suspend"}
                        </button>
                      </div>
                    ))
                  : "No accounts yet."}
                {adminData?.hasMoreUsers && (
                  <button
                    type="button"
                    className="pill"
                    onClick={() => setAdUsersLimit((n) => n + 50)}
                  >
                    Load more users
                  </button>
                )}
              </>
            )}

            {adTab === "pay" && (
              <>
                {(adminData?.payments || []).length
                  ? adminData!.payments.map((p) => {
                      const pInfo =
                        p.planType && p.planType in PAYMENT_PLANS
                          ? PAYMENT_PLANS[p.planType as PlanTypeId]
                          : PAYMENT_PLANS.worker;
                      return (
                        <div
                          key={p.id}
                          className="card"
                          style={
                            p.st === "pending"
                              ? { borderColor: "var(--o)", background: "var(--ol)" }
                              : undefined
                          }
                        >
                          {p.day} · <b>{p.email}</b> · <b>{pInfo.title}</b> (
                          {p.cycle || pInfo.cycleLabel}) ·{" "}
                          {mon(p.amount || pInfo.amount)} · {p.phone || "–"} · code{" "}
                          <b>{p.code}</b> · <b>{p.st.toUpperCase()}</b>
                          {p.st === "pending" && (
                            <>
                              {" "}
                              <button
                                type="button"
                                className="btn"
                                onClick={() => void decideAdminPayment(p.id, "ok")}
                              >
                                Authenticate &amp; Approve
                              </button>{" "}
                              <button
                                type="button"
                                className="btn o"
                                onClick={() => void decideAdminPayment(p.id, "no")}
                              >
                                Decline
                              </button>
                            </>
                          )}
                        </div>
                      );
                    })
                  : "No payment requests yet."}
                {adminData?.hasMorePayments && (
                  <button
                    type="button"
                    className="pill"
                    onClick={() => setAdPayLimit((n) => n + 50)}
                  >
                    Load more payments
                  </button>
                )}
              </>
            )}

            {adTab === "set" && (
              <>
                <div className="card">
                  <b>Pricing &amp; Admin Authentication Rules</b>
                  <ul style={{ margin: "6px 0", paddingLeft: "18px" }}>
                    <li>
                      <b>Worker Plan:</b> KSh {WORKER_PLAN_PRICE} for 12 hours (or KSh{" "}
                      {WORKER_ANNUAL_PRICE.toLocaleString()} per annum) — unlocks replies to
                      task owners &amp; contacts.
                    </li>
                    <li>
                      <b>Business Plan (Go Premium):</b> KSh {BUSINESS_MONTHLY_PRICE}/month
                      (or KSh {BUSINESS_ANNUAL_PRICE.toLocaleString()} per annum) — unlocks
                      posting general adverts as mails (other than gigs) publicly across
                      categories.
                    </li>
                    <li>
                      <b>Apply Boost:</b> KSh {APPLY_BOOST_PRICE} unlocks +{APPLY_BOOST_EXTRA}{" "}
                      extra gig applications for {APPLY_WINDOW_HOURS} hours.
                    </li>
                    <li>
                      All M-Pesa payments and subscriptions go through Admin
                      authentication before activation.
                    </li>
                  </ul>
                </div>
                <div className="card">
                  <b>M-Pesa number shown to users</b>
                  <input
                    id="adn"
                    value={adPaynum}
                    onChange={(e) => setAdPaynum(e.target.value)}
                    placeholder="M-Pesa Till or phone number"
                    style={IN_STYLE}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={async () => {
                      await apiFetch("/api/admin/settings", {
                        method: "POST",
                        body: JSON.stringify({ paynum: adPaynum.trim() }),
                      });
                      await onRefresh();
                      toast("Saved");
                    }}
                  >
                    Save
                  </button>
                </div>
                <div className="card">
                  <b>⚡ Daily Application Limit &amp; M-Pesa Boost</b>
                  <div className="grid" style={{ marginTop: "6px" }}>
                    <label style={{ fontSize: "12px" }}>
                      Base applies per window
                      <input
                        type="number"
                        min={1}
                        max={100}
                        style={IN_STYLE}
                        value={adBaseLimit}
                        onChange={(e) => setAdBaseLimit(e.target.value)}
                      />
                    </label>
                    <label style={{ fontSize: "12px" }}>
                      Window (hours)
                      <input
                        type="number"
                        min={1}
                        max={168}
                        style={IN_STYLE}
                        value={adWindowHours}
                        onChange={(e) => setAdWindowHours(e.target.value)}
                      />
                    </label>
                    <label style={{ fontSize: "12px" }}>
                      Boost price (KSh)
                      <input
                        type="number"
                        min={1}
                        max={10000}
                        style={IN_STYLE}
                        value={adBoostPrice}
                        onChange={(e) => setAdBoostPrice(e.target.value)}
                      />
                    </label>
                    <label style={{ fontSize: "12px" }}>
                      Boost extra applies
                      <input
                        type="number"
                        min={1}
                        max={200}
                        style={IN_STYLE}
                        value={adBoostExtra}
                        onChange={(e) => setAdBoostExtra(e.target.value)}
                      />
                    </label>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={async () => {
                      await apiFetch("/api/admin/settings", {
                        method: "POST",
                        body: JSON.stringify({
                          applyBaseLimit: Number(adBaseLimit) || APPLY_BASE_LIMIT,
                          applyWindowHours: Number(adWindowHours) || APPLY_WINDOW_HOURS,
                          applyBoostPrice: Number(adBoostPrice) || APPLY_BOOST_PRICE,
                          applyBoostExtra: Number(adBoostExtra) || APPLY_BOOST_EXTRA,
                        }),
                      });
                      await loadAdmin();
                      await onRefresh();
                      toast("Apply limit settings updated");
                    }}
                  >
                    Save Apply Quota Settings
                  </button>
                </div>
                <div className="card">
                  <b>🛡️ Firewall &amp; Blocked IPs</b>
                  <p style={{ margin: "4px 0", color: "var(--mu)", fontSize: "12px" }}>
                    Scanner traps and repeated auth-abuse IPs are automatically blocked with
                    exponential backoff. Block or unblock an IP below:
                  </p>
                  <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "8px" }}>
                    <input
                      placeholder="IP address (e.g. 203.0.113.5)"
                      style={{ ...IN_STYLE, flex: "1 1 170px", margin: 0 }}
                      value={blockIpInput}
                      onChange={(e) => setBlockIpInput(e.target.value)}
                    />
                    <input
                      placeholder="Reason (optional)"
                      style={{ ...IN_STYLE, flex: "1 1 180px", margin: 0 }}
                      value={blockReasonInput}
                      onChange={(e) => setBlockReasonInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn o"
                      onClick={async () => {
                        const ip = blockIpInput.trim();
                        if (!ip) {
                          toast("Enter an IP address");
                          return;
                        }
                        await apiFetch("/api/admin/blocked-ips/block", {
                          method: "POST",
                          body: JSON.stringify({ ip, reason: blockReasonInput.trim() }),
                        });
                        setBlockIpInput("");
                        setBlockReasonInput("");
                        await loadAdmin();
                        toast(`Blocked ${ip}`);
                      }}
                    >
                      Block IP
                    </button>
                  </div>
                  {(adminData?.blockedIps || []).length > 0 ? (
                    <div className="tbl-scroll">
                      <table className="ad-tbl">
                        <thead>
                          <tr>
                            <th>IP</th>
                            <th>Reason</th>
                            <th>Strikes</th>
                            <th>Until</th>
                            <th>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(adminData?.blockedIps || []).map((b) => (
                            <tr key={b.ip}>
                              <td>
                                <b>{b.ip}</b>
                                {b.manual ? " (manual)" : ""}
                              </td>
                              <td>{b.reason || "Scanner / rate abuse"}</td>
                              <td>{b.strikes}</td>
                              <td>
                                {b.blockedUntil > Date.now()
                                  ? formatNairobiTime(b.blockedUntil)
                                  : "Expired"}
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="pill"
                                  onClick={async () => {
                                    await apiFetch("/api/admin/blocked-ips/unblock", {
                                      method: "POST",
                                      body: JSON.stringify({ ip: b.ip }),
                                    });
                                    await loadAdmin();
                                    toast(`Unblocked ${b.ip}`);
                                  }}
                                >
                                  Unblock
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <small style={{ color: "var(--mu)" }}>No blocked IPs recorded.</small>
                  )}
                </div>
                <div className="card">
                  <b>Global storage enforcement (Cloudflare Free Tier)</b>
                  <p style={{ margin: "4px 0", color: "var(--mu)" }}>
                    <b>Spam:</b> Automatically cleaned globally from all Spam
                    boxes within <b>3 hours</b>.<br />
                    <b>All other messages &amp; GigMails:</b> Inbox, Outbox,
                    Drafts, Replies, and Trash are hard-deleted after{" "}
                    <b>{MAIL_RETENTION_DAYS} days</b> to keep storage light.
                    {adminData?.lastPurge &&
                      ` Last purge (${new Date(adminData.lastPurge.ranAt).toLocaleString()}): ${adminData.lastPurge.purgedSpam ?? 0} spam, ${adminData.lastPurge.purgedGigs} gigs, ${adminData.lastPurge.purgedDrafts ?? 0} drafts, ${adminData.lastPurge.purgedMessages ?? 0} messages removed.`}
                  </p>
                  <button
                    type="button"
                    className="btn o"
                    onClick={async () => {
                      const res = await apiFetch<{
                        summary: { purgedGigs: number; purgedSpam?: number };
                      }>("/api/admin/purge", { method: "POST" });
                      await loadAdmin();
                      await onRefresh();
                      toast(
                        `Purge complete: ${res.summary.purgedSpam ?? 0} spam & ${res.summary.purgedGigs} expired items removed`
                      );
                    }}
                  >
                    Run 3h Spam &amp; {MAIL_RETENTION_DAYS}-day cleanup now
                  </button>
                </div>
              </>
            )}
          </div>
        </>
      );
    }

    if (panel === "me") {
      return (
        <>
          <h2>👤 Account</h2>
          <div className="card">
            <b>{user.name}</b>
            <br />
            {user.email}
            <br />
            Gender: {user.gender || "–"}
            <br />
            Plan: <b>{businessActive ? "Business (General Adverts Active)" : "Worker"}</b>
            <br />
            Tasker (finds gigs; can also post offers and reverse gigs) &amp;
            Task Owner (posts tasks publicly with Compose)
          </div>
          {!user.admin && (
            <div className="card">
              <b>🔑 Change password</b>
              <p style={{ margin: "4px 0", color: "var(--mu)", fontSize: "12px" }}>
                Updating your password signs out all other active sessions automatically.
              </p>
              <input
                type="password"
                placeholder="Current password"
                style={IN_STYLE}
                value={curPw}
                onChange={(e) => setCurPw(e.target.value)}
              />
              <input
                type="password"
                placeholder="New password (8+ chars, letter & number)"
                style={IN_STYLE}
                value={newPw}
                onChange={(e) => setNewPw(e.target.value)}
              />
              <input
                type="password"
                placeholder="Confirm new password"
                style={IN_STYLE}
                value={confPw}
                onChange={(e) => setConfPw(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const res = await apiFetch<{ ok: boolean; token: string }>(
                      "/api/auth/change-password",
                      {
                        method: "POST",
                        body: JSON.stringify({
                          currentPassword: curPw,
                          newPassword: newPw,
                          confirm: confPw,
                        }),
                      }
                    );
                    if (res.token) setAuthToken(res.token);
                    setCurPw("");
                    setNewPw("");
                    setConfPw("");
                    toast("Password updated & other sessions signed out");
                  } catch (err) {
                    toast(
                      err instanceof Error
                        ? err.message
                        : "Could not change password"
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Update password
              </button>
            </div>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => void onLogout()}
          >
            Sign out
          </button>
        </>
      );
    }

    if (panel === "sup") {
      const faqs: [string, string][] = [
        [
          "How do I apply?",
          "Open a gig, press Apply. Your private reply goes straight to the owner's inbox and appears in your private Outbox. Once accepted it moves to Scheduled and your Calendar.",
        ],
        [
          "What plans exist on Gigmails?",
          `There are two main plans plus Apply Boost: Worker Plan (KSh ${WORKER_PLAN_PRICE} for 12 hours or KSh ${WORKER_ANNUAL_PRICE.toLocaleString()} per annum) to unlock tasker replies & contacts, Business Plan (Go Premium — KSh ${BUSINESS_MONTHLY_PRICE}/month or KSh ${BUSINESS_ANNUAL_PRICE.toLocaleString()} per annum) to post general adverts as mails (other than gigs), and Apply Boost (KSh ${APPLY_BOOST_PRICE} for +${APPLY_BOOST_EXTRA} applies per ${APPLY_WINDOW_HOURS}h). Admin authenticates and approves all M-Pesa payments before activation.`,
        ],
        [
          "What is public vs private?",
          "All composed GigMails and Business adverts are public inside their selected category. Everything else — your Inbox, Outbox, Replies/Applications, Drafts, Spam, and Trash — is strictly private to you.",
        ],
        [
          "When are Spam and older messages removed?",
          `Spam is cleaned globally within 3 hours. All other messages (Inbox, Outbox, Drafts, Trash, and GigMails) are automatically deleted after ${MAIL_RETENTION_DAYS} days.`,
        ],
        [
          "Why is a gig FULL?",
          "All positions are confirmed. The count updates the moment a booking is accepted.",
        ],
        [
          "Do I need education?",
          "No. About 90% of gigs only need simple skills. Professional gigs (legal, medical, contractors and similar) need a licence or certificate.",
        ],
        [
          "Who posts gigs?",
          "Anyone can use Compose to post a public task, offer, or reverse gig in a category. Active Business Plan users can also post General Advert Mails.",
        ],
      ];
      return (
        <>
          <h2>🎧 Support</h2>
          {faqs.map(([q, a]) => (
            <details key={q} className="card">
              <summary>
                <b>{q}</b>
              </summary>
              {a}
            </details>
          ))}
        </>
      );
    }

    if (panel === "set") {
      return (
        <>
          <h2>⚙️ Settings</h2>
          <p>
            Theme:{" "}
            <button
              type="button"
              className="pill"
              onClick={() => void handleSettingsPatch({ theme: "" })}
            >
              Auto
            </button>{" "}
            <button
              type="button"
              className="pill"
              onClick={() => void handleSettingsPatch({ theme: "light" })}
            >
              Light
            </button>{" "}
            <button
              type="button"
              className="pill"
              onClick={() => void handleSettingsPatch({ theme: "dark" })}
            >
              Dark
            </button>
          </p>
          <h3>Weekly availability</h3>
          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d, i) => (
            <label key={d} style={{ marginRight: "10px" }}>
              <input
                type="checkbox"
                checked={state.avail.includes(i)}
                onChange={(e) => {
                  const next = e.target.checked
                    ? [...state.avail, i]
                    : state.avail.filter((x) => x !== i);
                  void handleSettingsPatch({ avail: next });
                }}
              />{" "}
              {d}
            </label>
          ))}
          <h3>Saved searches</h3>
          {(state.saved || []).length
            ? state.saved.map((x) => (
                <button
                  key={x}
                  type="button"
                  className="pill"
                  style={{ marginRight: "4px" }}
                  onClick={() => onRunSavedSearch(x)}
                >
                  🔍 {x}
                </button>
              ))
            : "None"}
          <h3>Data</h3>
          {confirmReset ? (
            <div className="card" style={{ borderColor: "var(--rd)" }}>
              <b>Erase all saved Gigmails data for this account?</b>
              <br />
              <div style={{ marginTop: "8px", display: "flex", gap: "8px" }}>
                <button
                  type="button"
                  className="btn"
                  style={{ background: "var(--rd)" }}
                  onClick={async () => {
                    await apiFetch("/api/user/reset", { method: "POST" });
                    setConfirmReset(false);
                    await onRefresh();
                    toast("Account data reset");
                    onBack();
                  }}
                >
                  Yes, erase my data
                </button>
                <button
                  type="button"
                  className="pill"
                  onClick={() => setConfirmReset(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="btn o"
              onClick={() => setConfirmReset(true)}
            >
              Reset all my data
            </button>
          )}
        </>
      );
    }

    if (panel === "more") {
      return (
        <>
          <h2>⋮ More tools</h2>
          <p>
            <button
              type="button"
              className="btn"
              onClick={() => onSelectPanel("gp")}
            >
              📖 Gigmails Catalogue
            </button>{" "}
            <button
              type="button"
              className="btn o"
              onClick={() => onSelectPanel("addgig")}
            >
              ➕ ADD GIG
            </button>{" "}
            <button
              type="button"
              className="btn o"
              onClick={() => onSelectPanel("proh")}
            >
              🚫 Prohibited gigs
            </button>{" "}
            <button
              type="button"
              className="btn o"
              onClick={() => onSelectPanel("rules")}
            >
              📜 Publishing rules
            </button>
          </p>
          <button type="button" className="btn o" onClick={onExportCsv}>
            Export current list (CSV)
          </button>{" "}
          <button
            type="button"
            className="btn o"
            onClick={() => onSelectFold("all")}
          >
            Gigmails: all gigs
          </button>
        </>
      );
    }

    return null;
  };

  return (
    <>
      <div className="act">
        <button type="button" className="pill" onClick={onBack}>
          ← Back to inbox
        </button>
      </div>
      <div className="pn">{renderPanelContent()}</div>
    </>
  );
};

export default Panels;
