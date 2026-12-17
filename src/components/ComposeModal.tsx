import React, { useEffect, useRef, useState } from "react";
import {
  CATS,
  FLD,
  GIGMAILS_INBOX,
  PROH,
  REG,
  SAFETY_JOB_FEE_NOTICE,
  TODAY,
  hasUpfrontFeeScam,
  mon,
  resolveExactCategory,
} from "../shared/gigmailsData";
import { ApiError, apiFetch, type DraftEntry } from "../api/client";

interface ComposeModalProps {
  open: boolean;
  userEmail: string;
  businessActive: boolean;
  approvedTypes?: { n: string }[];
  initialDraft: DraftEntry;
  draftId: number | null;
  onClose: () => void;
  onOpenUpgrade: () => void;
  onPublished: (
    newGigId: string,
    meta?: { publishStatus?: string; spamRouted?: boolean; scheduledAt?: number }
  ) => Promise<void> | void;
  onDraftSaved: (savedId: number) => Promise<void> | void;
  toast: (msg: string) => void;
}

type FormValues = Record<string, string>;

const buildInitialForm = (d: DraftEntry): FormValues => {
  const f: FormValues = {
    kind: d.kind || "task",
    title: String(d.title ?? ""),
    emp: String(d.emp ?? ""),
    cat: String(d.cat || CATS[0][0]),
    total: String(d.total ?? ""),
    pay: String(d.pay ?? ""),
    basis: String(d.basis || "hourly"),
    date: String(d.date ?? ""),
    st: String(d.st ?? ""),
    hrs: String(d.hrs ?? ""),
    country: String(d.country ?? ""),
    county: String(d.county ?? ""),
    town: String(d.town ?? ""),
    estate: String(d.estate ?? ""),
    loc: String(d.loc ?? ""),
    skills: String(d.skills ?? ""),
    exp: String(d.exp ?? ""),
    docs: String(d.docs ?? ""),
    deadline: String(d.deadline ?? ""),
    terms: String(d.terms ?? ""),
    contact: String(d.contact ?? ""),
    vis: String(d.vis || "Public"),
    desc: String(d.desc ?? ""),
    about: String(d.about ?? ""),
    expect: String(d.expect ?? ""),
  };
  return f;
};

const hasUnsentContent = (f: FormValues): boolean =>
  Boolean(
    f.title.trim() ||
      f.emp.trim() ||
      f.desc.trim() ||
      f.about.trim() ||
      f.expect.trim() ||
      f.pay.trim() ||
      f.skills.trim() ||
      f.contact.trim()
  );

function getPresetScheduleTimes(): { label: string; ts: number }[] {
  const now = new Date();
  const tomMorning = new Date(now);
  tomMorning.setDate(tomMorning.getDate() + 1);
  tomMorning.setHours(8, 0, 0, 0);

  const tomAfternoon = new Date(now);
  tomAfternoon.setDate(tomAfternoon.getDate() + 1);
  tomAfternoon.setHours(13, 0, 0, 0);

  const nextMon = new Date(now);
  const day = nextMon.getDay();
  const diff = (8 - day) % 7 || 7;
  nextMon.setDate(nextMon.getDate() + diff);
  nextMon.setHours(8, 0, 0, 0);

  return [
    {
      label: `Tomorrow morning · ${tomMorning.toLocaleDateString()} 8:00 AM`,
      ts: tomMorning.getTime(),
    },
    {
      label: `Tomorrow afternoon · ${tomAfternoon.toLocaleDateString()} 1:00 PM`,
      ts: tomAfternoon.getTime(),
    },
    {
      label: `Monday morning · ${nextMon.toLocaleDateString()} 8:00 AM`,
      ts: nextMon.getTime(),
    },
  ];
}

export const ComposeModal: React.FC<ComposeModalProps> = ({
  open,
  userEmail,
  businessActive,
  approvedTypes = [],
  initialDraft,
  draftId,
  onClose,
  onOpenUpgrade,
  onPublished,
  onDraftSaved,
  toast,
}) => {
  const [form, setForm] = useState<FormValues>(() => buildInitialForm(initialDraft));
  const [currentDraftId, setCurrentDraftId] = useState<number | null>(draftId);
  const [dirty, setDirty] = useState(false);
  const [promiseClean, setPromiseClean] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [pendingRegConfirm, setPendingRegConfirm] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [customDate, setCustomDate] = useState(() => {
    const t = new Date(Date.now() + 86400_000);
    return t.toISOString().slice(0, 10);
  });
  const [customTime, setCustomTime] = useState("08:00");
  const [pendingScheduleAt, setPendingScheduleAt] = useState<number>(0);
  const [busy, setBusy] = useState(false);

  const wasOpenRef = useRef(false);
  const lastDraftKeyRef = useRef<string>("");

  useEffect(() => {
    const draftKey = `${draftId ?? "new"}:${initialDraft.kind ?? ""}:${initialDraft.title ?? ""}`;
    if (open && (!wasOpenRef.current || lastDraftKeyRef.current !== draftKey)) {
      setForm(buildInitialForm(initialDraft));
      setCurrentDraftId(draftId);
      setDirty(false);
      setPromiseClean(false);
      setShowPreview(false);
      setPendingRegConfirm(false);
      setScheduleOpen(false);
      setPendingScheduleAt(0);
      lastDraftKeyRef.current = draftKey;
    }
    wasOpenRef.current = open;
  }, [open, initialDraft, draftId]);

  if (!open) return null;

  const setField = (k: string, val: string) => {
    setDirty(true);
    setForm((prev) => ({ ...prev, [k]: val }));
  };

  const saveDraftInternal = async (silent = false): Promise<number | null> => {
    try {
      const res = await apiFetch<{ id: number }>("/api/drafts", {
        method: "POST",
        body: JSON.stringify({
          id: currentDraftId,
          data: form,
        }),
      });
      setCurrentDraftId(res.id);
      setDirty(false);
      await onDraftSaved(res.id);
      if (!silent) toast("Saved to Drafts");
      return res.id;
    } catch (err) {
      if (!silent) {
        toast(err instanceof Error ? err.message : "Could not save draft");
      }
      return null;
    }
  };

  const handleSaveDraft = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await saveDraftInternal(false);
    } finally {
      setBusy(false);
    }
  };

  const handleCloseAutoDraft = async () => {
    if (dirty && hasUnsentContent(form) && !busy) {
      setBusy(true);
      await saveDraftInternal(true);
      setBusy(false);
      toast("Unsent gig saved to Drafts — send anytime later");
    }
    onClose();
  };

  const handleDiscardDraft = async () => {
    if (busy) return;
    if (currentDraftId !== null) {
      setBusy(true);
      try {
        await apiFetch(`/api/drafts/${currentDraftId}`, { method: "DELETE" });
        await onDraftSaved(0);
      } catch {
        // ignore cleanup failure
      } finally {
        setBusy(false);
      }
    }
    setDirty(false);
    toast("Draft discarded");
    onClose();
  };

  const isAdvert = form.kind === "advert";

  const handlePublish = async (regConfirmed = false, scheduledAt = pendingScheduleAt) => {
    if (busy) return;
    if (isAdvert && !businessActive) {
      toast("Business Plan (KSh 299/month) required for general advert posting.");
      onOpenUpgrade();
      return;
    }

    const errors: string[] = [];
    if (!form.title.trim()) errors.push("title");
    if (!form.emp.trim()) errors.push(isAdvert ? "business / advertiser name" : "employer");
    if (!isAdvert && !(Number(form.pay) > 0)) errors.push("wage");
    if (isAdvert && form.pay.trim() !== "" && !(Number(form.pay) >= 0)) errors.push("valid price/offer");
    const totalNum = isAdvert && !form.total.trim() ? 1 : Number(form.total);
    if (!(totalNum >= 1)) errors.push("positions");
    const dateVal = form.date || (isAdvert ? TODAY : "");
    if (!dateVal || dateVal < TODAY) errors.push("a date from today");
    if (
      !form.country.trim() ||
      !form.county.trim() ||
      !form.town.trim() ||
      !form.estate.trim()
    ) {
      errors.push("country, county, town and estate");
    }
    const hrs = isAdvert && !form.hrs.trim() ? 24 : Number(form.hrs);
    if (!(hrs > 0 && hrs <= 24)) errors.push("duration 1–24h");
    if (form.about.trim().length < 15) {
      errors.push(
        isAdvert
          ? "advert details (15+ characters)"
          : "a simple explanation of the gig (15+ characters)"
      );
    }
    if (!isAdvert && form.expect.trim().length < 15) {
      errors.push("what you expect from the tasker");
    }
    if (form.kind === "offer" || form.kind === "wanted") {
      if (!form.skills.trim()) {
        errors.push("your simple skills (Required skills box)");
      }
      if (!promiseClean) {
        errors.push("the promise to be clean, polite and punctual");
      }
    }
    const exactCat = resolveExactCategory(
      form.cat,
      approvedTypes.map((t) => t.n)
    );
    if (!exactCat) errors.push("a valid category");
    if (errors.length) {
      toast("Please add: " + errors.join(", "));
      return;
    }

    const screenText = `${form.title} ${form.desc} ${form.skills} ${form.about} ${form.expect} ${form.terms}`;
    if (PROH.test(screenText)) {
      toast("Blocked: this matches a prohibited gig type. See More ▸ Prohibited gigs.");
      return;
    }
    if (hasUpfrontFeeScam(screenText)) {
      toast("Blocked: employers cannot charge applicants a fee to apply or get hired.");
      return;
    }
    if (REG.test(screenText) && !regConfirmed) {
      setPendingScheduleAt(scheduledAt);
      setPendingRegConfirm(true);
      return;
    }

    setBusy(true);
    try {
      const res = await apiFetch<{
        id: string;
        publishStatus?: string;
        spamRouted?: boolean;
        scheduledAt?: number;
      }>("/api/gigs", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          cat: exactCat,
          vis: "Public",
          date: form.date || (isAdvert ? TODAY : ""),
          total: form.total.trim() ? form.total : isAdvert ? "1" : "",
          hrs: form.hrs.trim() ? form.hrs : isAdvert ? "24" : "",
          pay: form.pay.trim() ? form.pay : isAdvert ? "0" : "",
          promiseClean,
          regConfirmed,
          draftId: currentDraftId,
          scheduledAt: scheduledAt > Date.now() ? scheduledAt : 0,
        }),
      });
      setPendingRegConfirm(false);
      setScheduleOpen(false);
      setPendingScheduleAt(0);
      setDirty(false);
      await onPublished(res.id, {
        publishStatus: res.publishStatus,
        spamRouted: res.spamRouted,
        scheduledAt: res.scheduledAt,
      });
      if (res.spamRouted) {
        toast("Moved to Spam: Gigmails is purely for gigs and jobs only.");
      } else if (res.publishStatus === "scheduled" && res.scheduledAt) {
        toast(
          `Scheduled to send to ${GIGMAILS_INBOX} on ${new Date(res.scheduledAt).toLocaleString()}`
        );
      } else {
        toast(`Sent to ${GIGMAILS_INBOX} Inbox (${res.id})`);
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === "REG_CONFIRM") {
        setPendingScheduleAt(scheduledAt);
        setPendingRegConfirm(true);
      } else {
        toast(err instanceof Error ? err.message : "Failed to publish gig");
      }
    } finally {
      setBusy(false);
    }
  };

  const presets = getPresetScheduleTimes();

  return (
    <div id="cw" className="compose-sheet" style={{ display: "block" }}>
      <h4>
        <span>
          New GigMail ·{" "}
          {dirty ? (
            <small style={{ opacity: 0.85, fontWeight: 400 }}>Unsaved draft</small>
          ) : currentDraftId ? (
            <small style={{ opacity: 0.85, fontWeight: 400 }}>Draft saved</small>
          ) : (
            <small style={{ opacity: 0.85, fontWeight: 400 }}>Task Owner</small>
          )}
        </span>
        <button
          type="button"
          style={{ color: "#fff" }}
          onClick={() => void handleCloseAutoDraft()}
          title="Save draft & close"
          aria-label="Close"
        >
          ✕
        </button>
      </h4>

      <div className="cw-meta">
        <div className="cw-meta-row">
          <span className="lb">From</span>
          <span>{userEmail}</span>
        </div>
        <div className="cw-meta-row">
          <span className="lb">To</span>
          <span className="cw-to-chip" title="Default Gigmails destination — cannot be changed">
            📥 {GIGMAILS_INBOX}
          </span>
          <small style={{ color: "var(--mu)" }}>
            Compose is <b>Public</b> in your chosen category · replies stay private
          </small>
        </div>
      </div>

      <div className="safety-banner" style={{ margin: "8px 12px 0" }} role="note">
        🛡️ {SAFETY_JOB_FEE_NOTICE}
      </div>

      {isAdvert && !businessActive && (
        <div
          className="card"
          style={{
            margin: "8px 12px 0",
            background: "var(--ol)",
            borderColor: "var(--o)",
          }}
        >
          <b>📢 Business Plan required for General Advert Posting</b>
          <div style={{ fontSize: "12px", margin: "4px 0" }}>
            Post general adverts (other than gigs) publicly as mails for{" "}
            <b>KSh 299/month</b> or <b>KSh 3,588/year</b> (activated upon Admin
            payment approval).
          </div>
          <button
            type="button"
            className="btn"
            onClick={onOpenUpgrade}
          >
            Go Premium · Activate Business Plan
          </button>
        </div>
      )}

      <div className="f">
        {FLD.map(([k, label, type]) => {
          const displayLabel =
            isAdvert && k === "emp"
              ? "Business / Advertiser *"
              : isAdvert && k === "pay"
              ? "Offer / Price (KSh, optional)"
              : label;
          return (
          <div
            key={k}
            className={type === "t" && k === "title" ? "w" : undefined}
            style={{ border: 0, padding: 0 }}
          >
            <small>{displayLabel}</small>
            <br />
            {type === "s" ? (
              <select
                id={`c_${k}`}
                value={form[k]}
                onChange={(e) => setField(k, e.target.value)}
                style={{
                  width: "100%",
                  padding: "7px",
                  border: "1px solid var(--ln)",
                  borderRadius: "8px",
                  background: "var(--sf)",
                }}
              >
                {CATS.map((c) => (
                  <option key={c[0]} value={c[0]}>
                    {c[0]}
                  </option>
                ))}
                {approvedTypes
                  .filter((t) => !CATS.some((c) => c[0].toLowerCase() === t.n.toLowerCase()))
                  .map((t) => (
                    <option key={t.n} value={t.n}>
                      {t.n}
                    </option>
                  ))}
              </select>
            ) : type === "b" ? (
              <select
                id={`c_${k}`}
                value={form[k]}
                onChange={(e) => setField(k, e.target.value)}
                style={{
                  width: "100%",
                  padding: "7px",
                  border: "1px solid var(--ln)",
                  borderRadius: "8px",
                  background: "var(--sf)",
                }}
              >
                {["hourly", "daily", "weekly", "monthly", "fixed assignment"].map(
                  (x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  )
                )}
              </select>
            ) : type === "k" ? (
              <select
                id={`c_${k}`}
                value={form[k]}
                onChange={(e) => setField(k, e.target.value)}
                style={{
                  width: "100%",
                  padding: "7px",
                  border: "1px solid var(--ln)",
                  borderRadius: "8px",
                  background: "var(--sf)",
                }}
              >
                <option value="task">📌 Post a task (I need a tasker)</option>
                <option value="offer">
                  🙋 Post an offer (I am a tasker, book me)
                </option>
                <option value="wanted">
                  🔎 Reverse gig (I am looking for a gig, my price is below)
                </option>
                <option value="advert">
                  📢 General Advert Mail (Business Plan — other than gigs)
                </option>
              </select>
            ) : type === "v" ? (
              <div
                id={`c_${k}`}
                style={{
                  width: "100%",
                  padding: "7px",
                  border: "1px solid var(--ln)",
                  borderRadius: "8px",
                  background: "var(--gl)",
                  fontSize: "12px",
                  fontWeight: 600,
                }}
              >
                🌐 Public (visible to all in selected category)
              </div>
            ) : (
              <input
                id={`c_${k}`}
                type={type === "n" ? "number" : type === "d" ? "date" : "text"}
                value={form[k]}
                onChange={(e) => setField(k, e.target.value)}
                style={{
                  width: "100%",
                  padding: "7px",
                  border: "1px solid var(--ln)",
                  borderRadius: "8px",
                  background: "var(--sf)",
                }}
              />
            )}
          </div>
          );
        })}

        <textarea
          className="w"
          id="c_desc"
          rows={3}
          placeholder={
            isAdvert
              ? "Short advert headline / summary (text-only)"
              : "Description (text-only · gigs & jobs only)"
          }
          value={form.desc}
          onChange={(e) => setField("desc", e.target.value)}
        />
        <textarea
          className="w"
          id="c_about"
          rows={3}
          placeholder={
            isAdvert
              ? "Write your general advert mail details (15+ chars) *"
              : "Explain in simple words what this gig is about *"
          }
          value={form.about}
          onChange={(e) => setField("about", e.target.value)}
        />
        <textarea
          className="w"
          id="c_expect"
          rows={3}
          placeholder={
            isAdvert
              ? "How should interested readers reply or reach you? (optional)"
              : "What do you expect from the tasker? *"
          }
          value={form.expect}
          onChange={(e) => setField("expect", e.target.value)}
        />

        {(form.kind === "offer" || form.kind === "wanted") && (
          <label
            className="w"
            id="cqw"
            style={{ border: 0, padding: 0, display: "block" }}
          >
            <input
              type="checkbox"
              id="c_q"
              checked={promiseClean}
              onChange={(e) => setPromiseClean(e.target.checked)}
              style={{ width: "auto" }}
            />{" "}
            I promise to be clean and well kempt, polite and to keep time
          </label>
        )}

        {pendingRegConfirm && (
          <div
            className="w card"
            style={{
              background: "var(--ol)",
              borderColor: "var(--o)",
              margin: 0,
            }}
          >
            <b>Regulated service confirmation</b>
            <p style={{ margin: "4px 0" }}>
              This looks like a regulated service. Do you hold the licence or
              authorisation the law requires?
            </p>
            <div style={{ display: "flex", gap: "6px" }}>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void handlePublish(true, pendingScheduleAt)}
              >
                Yes, I hold licence
              </button>
              <button
                type="button"
                className="btn o"
                onClick={() => {
                  setPendingRegConfirm(false);
                  toast("Cancelled: licence confirmation required.");
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="w" style={{ border: 0, padding: 0 }} id="pv">
          {showPreview && (
            <div className="card">
              <small style={{ color: "var(--mu)" }}>
                To: {GIGMAILS_INBOX} · From: {userEmail}
              </small>
              <br />
              <b>{form.title || "(title)"}</b> · {form.emp}
              <br />
              {form.loc || `${form.estate}, ${form.town}`} · {form.date} ·{" "}
              {mon(Number(form.pay) || 0)} · {form.total || 0} positions
            </div>
          )}
        </div>

        {scheduleOpen && (
          <div className="w cw-sched-menu" style={{ border: "1px solid var(--ln)" }}>
            <b>🕒 Schedule send to {GIGMAILS_INBOX}</b>
            {presets.map((p) => (
              <button
                key={p.ts}
                type="button"
                className="pill"
                style={{ textAlign: "left" }}
                disabled={busy}
                onClick={() => void handlePublish(false, p.ts)}
              >
                {p.label}
              </button>
            ))}
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
              <input
                type="date"
                value={customDate}
                onChange={(e) => setCustomDate(e.target.value)}
                style={{
                  padding: "5px 8px",
                  border: "1px solid var(--ln)",
                  borderRadius: "8px",
                  background: "var(--sf)",
                }}
              />
              <input
                type="time"
                value={customTime}
                onChange={(e) => setCustomTime(e.target.value)}
                style={{
                  padding: "5px 8px",
                  border: "1px solid var(--ln)",
                  borderRadius: "8px",
                  background: "var(--sf)",
                }}
              />
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => {
                  const ts = new Date(`${customDate}T${customTime}`).getTime();
                  if (!Number.isFinite(ts) || ts <= Date.now() + 30_000) {
                    toast("Pick a future date and time");
                    return;
                  }
                  void handlePublish(false, ts);
                }}
              >
                Schedule send
              </button>
            </div>
          </div>
        )}

        <div
          className="w"
          style={{
            border: 0,
            padding: 0,
            display: "flex",
            gap: "6px",
            alignItems: "center",
            flexWrap: "wrap",
          }}
        >
          <div className="gm-split">
            <button
              type="button"
              className="gm-send"
              id="cpub"
              disabled={busy || (isAdvert && !businessActive)}
              onClick={() => void handlePublish(false, 0)}
            >
              {isAdvert ? "Send · Publish Advert" : "Send · Publish Gig"}
            </button>
            <button
              type="button"
              className="gm-caret"
              disabled={busy}
              title="Schedule send"
              aria-label="Schedule send options"
              onClick={() => setScheduleOpen((v) => !v)}
            >
              ▾
            </button>
          </div>
          <button
            type="button"
            className="btn o"
            id="cprev"
            onClick={() => setShowPreview((p) => !p)}
          >
            Preview
          </button>
          <button
            type="button"
            className="btn o"
            id="cdr"
            disabled={busy}
            onClick={() => void handleSaveDraft()}
          >
            Save Draft
          </button>
          <span style={{ flex: 1 }} />
          <button
            type="button"
            className="gm-ic"
            title="Discard draft"
            aria-label="Discard draft"
            disabled={busy}
            onClick={() => void handleDiscardDraft()}
          >
            🗑️
          </button>
        </div>
      </div>
    </div>
  );
};

export default ComposeModal;
