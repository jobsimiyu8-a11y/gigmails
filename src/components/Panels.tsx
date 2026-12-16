import React, { useEffect, useRef, useState } from "react";
import {
  CAT2,
  CATS,
  PAYMENT_PLANS,
  PROH,
  PROHT,
  REG,
  ST,
  TODAY,
  fd,
  hm,
  hue,
  mon,
  type GigRecord,
  type PlanTypeId,
} from "../shared/gigmailsData";
import {
  ApiError,
  apiFetch,
  type AdminOverviewResponse,
  type AlertPrefs,
  type AuthUser,
  type DraftEntry,
  type ModStatePayload,
  type NotificationItem,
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
    panel === "sub" ? "business_monthly" : "worker"
  );
  const explicitPlanRef = useRef(false);
  const [payPhone, setPayPhone] = useState("");
  const [payCode, setPayCode] = useState("");

  useEffect(() => {
    if (panel === "pay") {
      if (explicitPlanRef.current) {
        explicitPlanRef.current = false;
      } else {
        setSelectedPlan("worker");
      }
    }
  }, [panel]);

  // Email Notification Simulation state
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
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

  const loadNotifications = async () => {
    try {
      const res = await apiFetch<{
        notifications: NotificationItem[];
        alertPrefs?: AlertPrefs;
      }>("/api/notifications");
      setNotifications(res.notifications || []);
      if (res.alertPrefs) {
        setAlertPrefs(res.alertPrefs);
      }
    } catch {
      // Ignore transient poll errors
    }
  };

  useEffect(() => {
    if (panel === "notif" || panel === "email") {
      void loadNotifications().then(() => onRefresh());
    }
  }, [panel]);

  const loadAdmin = async (q = adQuery) => {
    if (!user.admin) return;
    try {
      const res = await apiFetch<AdminOverviewResponse>(
        `/api/admin/overview?q=${encodeURIComponent(q)}`
      );
      setAdminData(res);
      setAdPaynum(res.paynum || "");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Failed to load admin view");
    }
  };

  useEffect(() => {
    if (panel === "admin" && user.admin) {
      void loadAdmin(adQuery);
    }
  }, [panel, adQuery, adTab]);

  // Poll payment/notif live if viewing notifications/email alerts or admin pay tab
  useEffect(() => {
    const isNotifPanel = panel === "notif" || panel === "email";
    if (!isNotifPanel && !(panel === "admin" && adTab === "pay")) return;
    const t = setInterval(() => {
      if (isNotifPanel) {
        void loadNotifications();
      } else if (panel === "admin" && user.admin) {
        void loadAdmin(adQuery);
      }
    }, 4000);
    return () => clearInterval(t);
  }, [panel, adTab, adQuery, user.admin]);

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
    setBusy(true);
    try {
      await apiFetch("/api/payments/submit", {
        method: "POST",
        body: JSON.stringify({ phone: payPhone, code: payCode, planType }),
      });
      setPayPhone("");
      setPayCode("");
      await onRefresh();
      toast(
        `${PAYMENT_PLANS[planType].title} submitted. Admin must authenticate and approve it.`
      );
    } catch (err) {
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
                      : "🔒 Contact hidden until you pay KSh 10 today"}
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
              onClick={() =>
                toast("M-Pesa isn’t connected yet. No money moves in this build.")
              }
            >
              Deposit
            </button>{" "}
            <button
              type="button"
              className="btn o"
              onClick={() =>
                toast("M-Pesa isn’t connected yet. No money moves in this build.")
              }
            >
              Withdraw
            </button>
          </p>
          <p style={{ color: "var(--mu)" }}>
            M-Pesa isn’t connected in this build. Nothing here is real money;
            balances come from a demo ledger.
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
      const myPays = payments.slice().reverse();
      return (
        <>
          <h2>
            {panel === "sub"
              ? "👑 Go Premium · Plans & Business Adverts"
              : "🔓 Pay via M-Pesa · Worker & Business Plans"}
          </h2>
          <p style={{ color: "var(--mu)", marginTop: 0 }}>
            Gigmails has two plans: the general <b>Worker Plan</b> (KSh 10 for 12
            hours or KSh 3,650 per annum) and the <b>Business Plan</b> (Go
            Premium — KSh 299/month or KSh 3,588 per annum) for posting general
            adverts as mails other than gigs. All payments and subscriptions
            require <b>Admin authentication &amp; approval</b> before activation.
          </p>

          {panel === "sub" ? (
            <>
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
                          : `until ${new Date(accUntil).toLocaleString()}`}
                      </span>
                    ) : (
                      <span className="st grey">● STANDARD (10 bob to reply)</span>
                    )}
                  </div>
                  <small style={{ color: "var(--mu)" }}>
                    General plan: KSh 10 unlocks tasker replies &amp; contacts for
                    12h (or KSh 3,650/yr).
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
                          ? `until ${new Date(subUntil).toLocaleString()}`
                          : `(${subPlan})`}
                      </span>
                    ) : (
                      <span className="st grey">● NOT ACTIVE</span>
                    )}
                  </div>
                  <small style={{ color: "var(--mu)" }}>
                    KSh 299/month (or KSh 3,588/yr) unlocks posting general
                    adverts as mails publicly across categories.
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
              </div>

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
                  marginBottom: "10px",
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
                  Send <b>KSh {chosenPlan.amount.toLocaleString()}</b> to:{" "}
                  <b>{mod.paynum || "(M-Pesa number not configured yet)"}</b>.
                  Then submit your M-Pesa phone and 10-character confirmation
                  code below. An admin will authenticate and approve or decline
                  it to activate your plan.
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
                  style={IN_STYLE}
                  value={payCode}
                  onChange={(e) => setPayCode(e.target.value)}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void handlePaySubmit(chosenPlan.id)}
                >
                  Submit {mon(chosenPlan.amount)} payment for Admin authentication
                </button>
              </div>
            </>
          )}

          <h3>Your payment &amp; subscription requests</h3>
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
                      {p.st.toUpperCase()}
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
                  {CATS.map(([catName, emoji]) => {
                    const checked = alertPrefs.categories.includes(catName);
                    return (
                      <label key={catName} style={{ fontSize: "13px" }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setAlertPrefs((prev) => ({
                              ...prev,
                              categories: e.target.checked
                                ? [...prev.categories, catName]
                                : prev.categories.filter((c) => c !== catName),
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
      return (
        <>
          <h2>🛡️ Admin · moderation</h2>
          <p>
            {counts.removed} gigs removed · {counts.typesWaiting} gig types
            waiting · {counts.paymentsWaiting} payments waiting
          </p>
          {tabs.map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={`pill tab ${adTab === k ? "on" : ""}`}
              onClick={() => setAdTab(k)}
            >
              {label}
            </button>
          ))}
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
                  Showing up to 60. Removed gigs disappear for all users.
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

            {adTab === "users" &&
              ((adminData?.users || []).length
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
                : "No accounts yet.")}

            {adTab === "pay" &&
              ((adminData?.payments || []).length
                ? adminData!.payments.map((p) => {
                    const pInfo =
                      p.planType && p.planType in PAYMENT_PLANS
                        ? PAYMENT_PLANS[p.planType as PlanTypeId]
                        : PAYMENT_PLANS.worker;
                    return (
                      <div key={p.id} className="card">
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
                              onClick={async () => {
                                await apiFetch(
                                  `/api/admin/payments/${encodeURIComponent(p.id)}/decide`,
                                  {
                                    method: "POST",
                                    body: JSON.stringify({ decision: "ok" }),
                                  }
                                );
                                await loadAdmin();
                                await onRefresh();
                              }}
                            >
                              Authenticate &amp; Approve
                            </button>{" "}
                            <button
                              type="button"
                              className="btn o"
                              onClick={async () => {
                                await apiFetch(
                                  `/api/admin/payments/${encodeURIComponent(p.id)}/decide`,
                                  {
                                    method: "POST",
                                    body: JSON.stringify({ decision: "no" }),
                                  }
                                );
                                await loadAdmin();
                                await onRefresh();
                              }}
                            >
                              Decline
                            </button>
                          </>
                        )}
                      </div>
                    );
                  })
                : "No payment requests yet.")}

            {adTab === "set" && (
              <>
                <div className="card">
                  <b>Pricing &amp; Admin Authentication Rules</b>
                  <ul style={{ margin: "6px 0", paddingLeft: "18px" }}>
                    <li>
                      <b>Worker Plan:</b> KSh 10 for 12 hours (or KSh 3,650 per
                      annum) — unlocks replies to task owners &amp; contacts.
                    </li>
                    <li>
                      <b>Business Plan (Go Premium):</b> KSh 299/month (or KSh
                      3,588 per annum) — unlocks posting general adverts as mails
                      (other than gigs) publicly across categories.
                    </li>
                    <li>
                      All payments and subscriptions go through Admin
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
                    placeholder="Till / Paybill / phone"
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
                  <b>Global storage enforcement (Cloudflare Free Tier)</b>
                  <p style={{ margin: "4px 0", color: "var(--mu)" }}>
                    <b>Spam:</b> Automatically cleaned globally from all Spam
                    boxes within <b>3 hours</b>.<br />
                    <b>All other messages &amp; GigMails:</b> Inbox, Outbox,
                    Drafts, Replies, and Trash are hard-deleted after{" "}
                    <b>45 days</b> to keep storage light.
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
                    Run 3h Spam &amp; 45-day cleanup now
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
          "There are two plans: Worker Plan (KSh 10 for 12 hours or KSh 3,650 per annum) to unlock tasker replies & contacts, and Business Plan (Go Premium — KSh 299/month or KSh 3,588 per annum) to post general adverts as mails (other than gigs). Admin authenticates and approves all payments before activation.",
        ],
        [
          "What is public vs private?",
          "All composed GigMails and Business adverts are public inside their selected category. Everything else — your Inbox, Outbox, Replies/Applications, Drafts, Spam, and Trash — is strictly private to you.",
        ],
        [
          "When are Spam and older messages removed?",
          "Spam is cleaned globally within 3 hours. All other messages (Inbox, Outbox, Drafts, Trash, and GigMails) are automatically deleted after 45 days.",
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
