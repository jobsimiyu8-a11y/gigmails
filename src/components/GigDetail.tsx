import React, { useEffect, useState } from "react";
import {
  APPLY_BOOST_EXTRA,
  APPLY_BOOST_PRICE,
  CATS,
  GIGMAILS_INBOX,
  LANGS,
  MAIL_RETENTION_DAYS,
  SAFETY_JOB_FEE_NOTICE,
  ST,
  WORKER_PLAN_PRICE,
  categoryMatchesExact,
  fd,
  getGigOwnerAddress,
  getGigUrgencyStatus,
  hm,
  isPro,
  mon,
  type GigRecord,
  type PlanTypeId,
} from "../shared/gigmailsData";
import {
  ApiError,
  apiFetch,
  type ApplyQuotaInfo,
  type AuthUser,
  type MessageEntry,
  type MessagesListResponse,
  type ModStatePayload,
  type TranslationResult,
  type UserStatePayload,
} from "../api/client";
import { BrandLogo } from "./BrandLogo";
import { MailClock } from "./MailClock";

const LS_LAST_SKILLS = "gm_last_apply_skills";
const LS_LAST_WHY = "gm_last_apply_why";

function readPrefill(key: string): string {
  try {
    return window.localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function savePrefill(key: string, value: string): void {
  try {
    if (value.trim()) {
      window.localStorage.setItem(key, value.trim().slice(0, 500));
    }
  } catch {
    // ignore storage limits
  }
}

interface GigDetailProps {
  gig: GigRecord;
  user: AuthUser;
  state: UserStatePayload;
  mod: ModStatePayload;
  paid: boolean;
  applyQuota?: ApplyQuotaInfo;
  nowMs?: number;
  avs: (g: GigRecord) => [string, string];
  rem: (g: GigRecord) => number;
  locked: (g: GigRecord) => boolean;
  translations: Record<string, TranslationResult>;
  currentLang: string | undefined;
  onTranslate: (gigId: string, lang: string) => void;
  onBack: () => void;
  onOpenPay: (plan?: PlanTypeId) => void;
  onOptimisticStar?: (gigId: string) => void;
  onQuotaUpdate?: (q: ApplyQuotaInfo) => void;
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

function getSnoozePresets(gigDate: string): { label: string; ts: number }[] {
  const now = new Date();
  const laterToday = Date.now() + 4 * 3600 * 1000;
  const tom = new Date(now);
  tom.setDate(tom.getDate() + 1);
  tom.setHours(8, 0, 0, 0);
  const nextWeek = new Date(now);
  nextWeek.setDate(nextWeek.getDate() + 7);
  nextWeek.setHours(8, 0, 0, 0);

  const presets: { label: string; ts: number }[] = [
    { label: "Later today (+4h)", ts: laterToday },
    { label: `Tomorrow 8:00 AM (${tom.toLocaleDateString()})`, ts: tom.getTime() },
  ];

  const dayBeforeGig = new Date(`${gigDate}T08:00:00`).getTime() - 86400 * 1000;
  if (Number.isFinite(dayBeforeGig) && dayBeforeGig > Date.now() + 3600 * 1000) {
    presets.push({ label: "1 day before gig", ts: dayBeforeGig });
  }
  presets.push({ label: "Next week (+7d)", ts: nextWeek.getTime() });
  return presets;
}

export const GigDetail: React.FC<GigDetailProps> = ({
  gig,
  user,
  state,
  mod,
  applyQuota,
  nowMs = Date.now(),
  avs,
  rem,
  locked,
  translations,
  currentLang,
  onTranslate,
  onBack,
  onOpenPay,
  onOptimisticStar,
  onQuotaUpdate,
  onRefresh,
  toast,
}) => {
  const [applyOpen, setApplyOpen] = useState(false);
  const [applyExpanded, setApplyExpanded] = useState(false);
  const [applyQuoteOpen, setApplyQuoteOpen] = useState(false);
  const [applyHelpersOpen, setApplyHelpersOpen] = useState(false);
  const [applyTemplatesOpen, setApplyTemplatesOpen] = useState(false);
  const [applyInfoOpen, setApplyInfoOpen] = useState(false);
  const [confirmApplyOpen, setConfirmApplyOpen] = useState(false);
  const [optimisticApplied, setOptimisticApplied] = useState(false);
  const [limitPrompt, setLimitPrompt] = useState<{
    limit: number;
    used: number;
    resetsAt: number;
    upgradePrice: number;
  } | null>(null);

  const [why, setWhy] = useState(() => readPrefill(LS_LAST_WHY));
  const [skills, setSkills] = useState(() => readPrefill(LS_LAST_SKILLS));
  const [licence, setLicence] = useState("");
  const [q1, setQ1] = useState(false);
  const [q2, setQ2] = useState(false);
  const [q3, setQ3] = useState(false);

  const [replyOpen, setReplyOpen] = useState(false);
  const [replyExpanded, setReplyExpanded] = useState(false);
  const [replyQuoteOpen, setReplyQuoteOpen] = useState(false);
  const [replyHelpersOpen, setReplyHelpersOpen] = useState(false);
  const [replyTemplatesOpen, setReplyTemplatesOpen] = useState(false);
  const [replyInfoOpen, setReplyInfoOpen] = useState(false);
  const [replyTargetEmail, setReplyTargetEmail] = useState<string>("");
  const [msgText, setMsgText] = useState("");
  const [showOlderThread, setShowOlderThread] = useState(false);

  const [busy, setBusy] = useState(false);
  const [inlineAction, setInlineAction] = useState<
    null | "snooze" | "spam" | "label"
  >(null);
  const [snoozeDays, setSnoozeDays] = useState("1");
  const [labelInput, setLabelInput] = useState(state.labels[gig.id] || "");
  const [olderMsgs, setOlderMsgs] = useState<MessageEntry[]>([]);
  const [hasOlderMsgs, setHasOlderMsgs] = useState(false);

  const ownerAddr = getGigOwnerAddress(gig);
  const own = Boolean(gig.ownerEmail && gig.ownerEmail === user.email);
  const incomingApps = own ? state.ownerApps?.[gig.id] || [] : [];
  const stateMsgs = state.msgs[gig.id] || [];
  const threadMsgs = React.useMemo(() => {
    if (!olderMsgs.length) return stateMsgs;
    const seen = new Set(
      stateMsgs.map((m) => `${m.senderEmail || ""}|${m.t}|${m.m}`)
    );
    const merged = olderMsgs.filter(
      (m) => !seen.has(`${m.senderEmail || ""}|${m.t}|${m.m}`)
    );
    return [...merged, ...stateMsgs];
  }, [olderMsgs, stateMsgs]);

  // Latest-message-first thread view
  const threadLatestFirst = React.useMemo(
    () => [...threadMsgs].reverse(),
    [threadMsgs]
  );

  useEffect(() => {
    setApplyOpen(false);
    setApplyExpanded(false);
    setApplyQuoteOpen(false);
    setApplyHelpersOpen(false);
    setApplyTemplatesOpen(false);
    setApplyInfoOpen(false);
    setConfirmApplyOpen(false);
    setOptimisticApplied(false);
    setLimitPrompt(null);
    setWhy(readPrefill(LS_LAST_WHY));
    setSkills(readPrefill(LS_LAST_SKILLS));
    setLicence("");
    setQ1(false);
    setQ2(false);
    setQ3(false);

    setReplyOpen(false);
    setReplyExpanded(false);
    setReplyQuoteOpen(false);
    setReplyHelpersOpen(false);
    setReplyTemplatesOpen(false);
    setReplyInfoOpen(false);
    setReplyTargetEmail("");
    setMsgText("");
    setShowOlderThread(false);
    setInlineAction(null);
    setLabelInput(state.labels[gig.id] || "");
    setOlderMsgs([]);
    setHasOlderMsgs(stateMsgs.length >= 20);

    if (!state.read.includes(gig.id)) {
      void apiFetch(`/api/gigs/${encodeURIComponent(gig.id)}/flag`, {
        method: "POST",
        body: JSON.stringify({ action: "read" }),
      })
        .then(() => onRefresh())
        .catch(() => {});
    }
  }, [gig.id]);

  const [statusLabel, statusClass] = avs(gig);
  const remainCount = rem(gig);
  const isRemoved = mod.removed.includes(gig.id);
  const urgency = getGigUrgencyStatus(gig, nowMs, remainCount, isRemoved);
  const app = state.apps[gig.id];
  const catMeta =
    CATS.find((x) => categoryMatchesExact(x[0], gig.cat)) || CATS[0];
  const diffPct = Math.round((gig.pay / catMeta[2] - 1) * 100);
  const canApply =
    !urgency.isClosed &&
    (statusLabel === "AVAILABLE" || statusLabel === "LIMITED") &&
    !app &&
    !own;
  const isLocked = locked(gig);
  const isStarred = state.stars.includes(gig.id);
  const isArchived = (state.archived || []).includes(gig.id);
  const isSpam = state.spam.includes(gig.id);
  const isTrash = state.trash.includes(gig.id);
  const snoozedUntil = state.snz[gig.id] || 0;
  const isSnoozed = snoozedUntil > nowMs;
  const isOfferOrWanted =
    gig.kind === "offer" || gig.kind === "wanted" || gig.kind === "advert";
  const isAdvert = gig.kind === "advert";
  const tr = currentLang ? translations[gig.id + currentLang] : undefined;

  const defaultThreadRecipient = own
    ? replyTargetEmail ||
      incomingApps[0]?.applicantEmail ||
      threadMsgs.find((m) => m.senderEmail && m.senderEmail !== user.email)
        ?.senderEmail ||
      GIGMAILS_INBOX
    : ownerAddr;

  const quotaLimitReached =
    Boolean(applyQuota && !applyQuota.unlimited && applyQuota.remaining <= 0);

  const sendFlag = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      await apiFetch(`/api/gigs/${encodeURIComponent(gig.id)}/flag`, {
        method: "POST",
        body: JSON.stringify({ action, ...extra }),
      });
      await onRefresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusy(false);
    }
  };

  const validateBeforeApply = (): boolean => {
    if (urgency.isClosed || (statusLabel !== "AVAILABLE" && statusLabel !== "LIMITED")) {
      toast(`This gig is closed (${urgency.label})`);
      return false;
    }
    if (isLocked) {
      toast(`Pay KSh ${WORKER_PLAN_PRICE} to unlock replies for 12 hours`);
      return false;
    }
    if (quotaLimitReached && applyQuota) {
      setLimitPrompt({
        limit: applyQuota.limit,
        used: applyQuota.used,
        resetsAt: applyQuota.resetsAt,
        upgradePrice: applyQuota.boostPrice,
      });
      return false;
    }
    if (why.trim().length < (isOfferOrWanted ? 10 : 20)) {
      toast(
        isAdvert
          ? "Write your private inquiry (10+ characters)"
          : isOfferOrWanted
          ? "Say what you need, when and where"
          : "Explain why you are suitable (20+ characters)"
      );
      return false;
    }
    if (!isOfferOrWanted) {
      if (skills.trim().length < 3) {
        toast("List your simple skills");
        return false;
      }
      if (isPro(gig) && !licence.trim()) {
        toast("Professional gig: enter your licence or certificate number");
        return false;
      }
      if (!q1 || !q2 || !q3) {
        toast(
          "Please confirm you will be clean and well kempt, polite, and keep time"
        );
        return false;
      }
    }
    return true;
  };

  const handleRequestApplyConfirm = () => {
    if (!validateBeforeApply()) return;
    setConfirmApplyOpen(true);
  };

  const handleApply = async () => {
    if (!validateBeforeApply()) return;
    setConfirmApplyOpen(false);
    setOptimisticApplied(true);
    savePrefill(LS_LAST_WHY, why);
    savePrefill(LS_LAST_SKILLS, skills);

    setBusy(true);
    try {
      const res = await apiFetch<{ message: string; applyQuota?: ApplyQuotaInfo }>(
        `/api/gigs/${encodeURIComponent(gig.id)}/apply`,
        {
          method: "POST",
          body: JSON.stringify({
            why: why.trim(),
            skills: skills.trim(),
            licence: licence.trim(),
            q1,
            q2,
            q3,
          }),
        }
      );
      if (res.applyQuota) {
        onQuotaUpdate?.(res.applyQuota);
      }
      setApplyOpen(false);
      await onRefresh();
      toast(res.message || "Application sent ✓");
    } catch (err) {
      setOptimisticApplied(false);
      if (err instanceof ApiError && err.code === "APPLY_LIMIT") {
        setLimitPrompt({
          limit: err.limit ?? applyQuota?.limit ?? 5,
          used: err.used ?? applyQuota?.used ?? 5,
          resetsAt: err.resetsAt ?? applyQuota?.resetsAt ?? Date.now() + 86400_000,
          upgradePrice: err.upgradePrice ?? applyQuota?.boostPrice ?? APPLY_BOOST_PRICE,
        });
      }
      toast(err instanceof Error ? err.message : "Could not submit application");
    } finally {
      setBusy(false);
    }
  };

  const handleAdvance = async (applicantEmail?: string) => {
    setBusy(true);
    try {
      const res = await apiFetch<{ warning?: string }>(
        `/api/gigs/${encodeURIComponent(gig.id)}/application/advance`,
        {
          method: "POST",
          body: JSON.stringify(applicantEmail ? { applicantEmail } : {}),
        }
      );
      await onRefresh();
      if (res.warning) toast(res.warning);
    } catch (err) {
      await onRefresh();
      toast(err instanceof Error ? err.message : "Could not advance status");
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async (applicantEmail?: string) => {
    setBusy(true);
    try {
      await apiFetch(`/api/gigs/${encodeURIComponent(gig.id)}/application/reject`, {
        method: "POST",
        body: JSON.stringify(applicantEmail ? { applicantEmail } : {}),
      });
      await onRefresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not reject");
    } finally {
      setBusy(false);
    }
  };

  const handleWithdraw = async () => {
    setBusy(true);
    try {
      await apiFetch(
        `/api/gigs/${encodeURIComponent(gig.id)}/application/withdraw`,
        { method: "POST" }
      );
      await onRefresh();
      toast("Application withdrawn");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not withdraw");
    } finally {
      setBusy(false);
    }
  };

  const handleCancelGig = async () => {
    setBusy(true);
    try {
      await apiFetch(`/api/gigs/${encodeURIComponent(gig.id)}/cancel`, {
        method: "POST",
      });
      await onRefresh();
      toast("Gig cancelled");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not cancel gig");
    } finally {
      setBusy(false);
    }
  };

  const handlePublishNow = async () => {
    setBusy(true);
    try {
      await apiFetch(`/api/gigs/${encodeURIComponent(gig.id)}/publish-now`, {
        method: "POST",
      });
      await onRefresh();
      toast(`Delivered to ${GIGMAILS_INBOX} Inbox`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not publish now");
    } finally {
      setBusy(false);
    }
  };

  const handleUnscheduleToDraft = async () => {
    setBusy(true);
    try {
      await apiFetch(`/api/gigs/${encodeURIComponent(gig.id)}/unschedule`, {
        method: "POST",
      });
      await onRefresh();
      onBack();
      toast("Moved back to Drafts");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not cancel schedule");
    } finally {
      setBusy(false);
    }
  };

  const handleSendMessage = async () => {
    if (isLocked) {
      toast(`Pay KSh ${WORKER_PLAN_PRICE} to unlock replies for 12 hours`);
      return;
    }
    const clean = msgText.trim();
    if (!clean) {
      toast("Write a reply message first");
      return;
    }
    setBusy(true);
    try {
      await apiFetch(`/api/gigs/${encodeURIComponent(gig.id)}/messages`, {
        method: "POST",
        body: JSON.stringify({
          message: clean,
          recipientEmail: defaultThreadRecipient,
        }),
      });
      setMsgText("");
      setReplyOpen(false);
      await onRefresh();
      toast(`Reply delivered to ${defaultThreadRecipient}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not send message");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleContact = async () => {
    try {
      await apiFetch("/api/contacts/toggle", {
        method: "POST",
        body: JSON.stringify({ employer: gig.emp }),
      });
      await onRefresh();
      toast("Contacts updated");
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not update contacts");
    }
  };

  const handleLoadOlderMessages = async () => {
    const oldestTs =
      threadMsgs.find((m) => typeof m.createdAt === "number" && m.createdAt > 0)
        ?.createdAt || Date.now();
    setBusy(true);
    try {
      const res = await apiFetch<MessagesListResponse>(
        `/api/gigs/${encodeURIComponent(gig.id)}/messages?limit=50&before=${oldestTs}`
      );
      setOlderMsgs((prev) => [...res.messages, ...prev]);
      setHasOlderMsgs(Boolean(res.hasMore));
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not load older messages");
    } finally {
      setBusy(false);
    }
  };

  const renderLockCard = () => (
    <>
      🔒 Locked.{" "}
      <button type="button" className="btn o" onClick={() => onOpenPay("worker")}>
        Pay KSh {WORKER_PLAN_PRICE} via M-Pesa (12h)
      </button>
    </>
  );

  const snoozePresets = getSnoozePresets(gig.date);

  return (
    <>
      <div className="act">
        <button type="button" className="pill" onClick={onBack}>
          ← Back
        </button>
        <button
          type="button"
          className="pill"
          disabled={busy}
          onClick={() => {
            if (onOptimisticStar) {
              onOptimisticStar(gig.id);
            } else {
              void sendFlag("star");
            }
          }}
        >
          {isStarred ? "★" : "☆"} Star
        </button>
        <button
          type="button"
          className="pill"
          disabled={busy}
          onClick={async () => {
            await sendFlag(isArchived ? "unarchive" : "archive");
            if (!isArchived) {
              onBack();
              toast("Archived (still searchable in All Gigs)");
            } else {
              toast("Moved back to Inbox");
            }
          }}
        >
          {isArchived ? "📥 Move to Inbox" : "🗄️ Archive"}
        </button>
        <button
          type="button"
          className="pill"
          disabled={busy}
          onClick={async () => {
            await sendFlag("unread");
            onBack();
            toast("Marked as unread");
          }}
        >
          📩 Mark unread
        </button>
        <button
          type="button"
          className="pill"
          onClick={() =>
            setInlineAction((cur) => (cur === "snooze" ? null : "snooze"))
          }
        >
          🕒 {isSnoozed ? "Snoozed" : "Snooze"}
        </button>
        {isSpam ? (
          <button
            type="button"
            className="pill"
            disabled={busy}
            onClick={async () => {
              await sendFlag("unspam");
              toast("Moved out of Spam to Inbox");
            }}
          >
            ✅ Not spam
          </button>
        ) : (
          <button
            type="button"
            className="pill"
            onClick={() =>
              setInlineAction((cur) => (cur === "spam" ? null : "spam"))
            }
          >
            ⚠️ Report
          </button>
        )}
        <button
          type="button"
          className="pill"
          onClick={() => {
            if (navigator.clipboard) {
              navigator.clipboard
                .writeText(
                  `${gig.title} – ${gig.emp} ${mon(gig.pay)} (Gigmails ${gig.id})`
                )
                .then(
                  () => toast("Gig details copied"),
                  () => toast("Copy blocked")
                );
            } else {
              toast("Copy blocked");
            }
          }}
        >
          🔗 Share
        </button>
        <button
          type="button"
          className="pill"
          onClick={() =>
            setInlineAction((cur) => (cur === "label" ? null : "label"))
          }
        >
          🏷 Label
        </button>
        {isTrash ? (
          <>
            <button
              type="button"
              className="pill"
              disabled={busy}
              onClick={async () => {
                await sendFlag("untrash");
                toast("Restored from Trash");
              }}
            >
              ♻️ Restore
            </button>
            <button
              type="button"
              className="pill"
              disabled={busy}
              onClick={async () => {
                await sendFlag("deleteForever");
                onBack();
                toast("Deleted forever");
              }}
            >
              🗑️ Delete forever
            </button>
          </>
        ) : (
          <button
            type="button"
            className="pill"
            disabled={busy}
            onClick={async () => {
              await sendFlag("trash");
              onBack();
              toast(`Moved to private Trash (${MAIL_RETENTION_DAYS}-day retention)`);
            }}
          >
            🗑️
          </button>
        )}
      </div>

      {inlineAction === "snooze" && (
        <div
          className="act"
          style={{ position: "static", background: "var(--gl)" }}
        >
          <span>Snooze until:</span>
          {snoozePresets.map((p) => (
            <button
              key={p.label}
              type="button"
              className="pill"
              disabled={busy}
              onClick={async () => {
                await sendFlag("snooze", { snoozeUntil: p.ts });
                setInlineAction(null);
                onBack();
                toast(`Snoozed until ${new Date(p.ts).toLocaleString()}`);
              }}
            >
              {p.label}
            </button>
          ))}
          <input
            type="number"
            min={1}
            max={30}
            value={snoozeDays}
            onChange={(e) => setSnoozeDays(e.target.value)}
            title="Days (1-30)"
          />
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={async () => {
              const d = Number(snoozeDays) || 0;
              if (d > 0) {
                await sendFlag("snooze", { days: d });
                setInlineAction(null);
                onBack();
                toast(`Snoozed for ${d} day(s)`);
              }
            }}
          >
            Snooze {snoozeDays}d
          </button>
          {isSnoozed && (
            <button
              type="button"
              className="btn o"
              disabled={busy}
              onClick={async () => {
                await sendFlag("unsnooze");
                setInlineAction(null);
                toast("Moved back to Inbox");
              }}
            >
              Unsnooze now
            </button>
          )}
          <button
            type="button"
            className="pill"
            onClick={() => setInlineAction(null)}
          >
            Cancel
          </button>
        </div>
      )}

      {inlineAction === "spam" && (
        <div
          className="act"
          style={{ position: "static", background: "var(--ol)" }}
        >
          <span>Not gig/job related, upfront-fee ask, or suspicious?</span>
          <button
            type="button"
            className="btn"
            onClick={async () => {
              await sendFlag("spam");
              setInlineAction(null);
              onBack();
              toast("Moved to Spam");
            }}
          >
            Move to Spam
          </button>
          <button
            type="button"
            className="pill"
            onClick={() => setInlineAction(null)}
          >
            Cancel
          </button>
        </div>
      )}

      {inlineAction === "label" && (
        <div
          className="act"
          style={{ position: "static", background: "var(--gl)" }}
        >
          <span>Label for this gig:</span>
          <input
            type="text"
            value={labelInput}
            onChange={(e) => setLabelInput(e.target.value)}
            placeholder="Label"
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
            onClick={async () => {
              await sendFlag("label", { label: labelInput });
              setInlineAction(null);
            }}
          >
            Save
          </button>
          <button
            type="button"
            className="pill"
            onClick={() => setInlineAction(null)}
          >
            Cancel
          </button>
        </div>
      )}

      <div className="pn pn-detail">
        <div className="safety-banner" role="note">
          🛡️ <b>Safety Reminder:</b> {SAFETY_JOB_FEE_NOTICE}
        </div>

        {isSpam && (
          <div className="wiki" style={{ background: "var(--ol)" }}>
            ⚠️ <b>In Private Spam:</b> Non-gig or reported messages live here
            privately and are automatically cleaned globally within{" "}
            <b>3 hours</b>.{" "}
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void sendFlag("unspam")}
            >
              Not spam (Move to Inbox)
            </button>{" "}
            <button
              type="button"
              className="btn o"
              disabled={busy}
              onClick={async () => {
                await sendFlag("trash");
                onBack();
                toast("Moved to Trash");
              }}
            >
              Delete to Trash
            </button>
          </div>
        )}

        {isTrash && (
          <div className="wiki" style={{ background: "var(--ol)" }}>
            🗑️ <b>In Private Trash:</b> Items in Trash are deleted automatically
            after <b>{MAIL_RETENTION_DAYS} days</b>.{" "}
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void sendFlag("untrash")}
            >
              Restore
            </button>{" "}
            <button
              type="button"
              className="btn o"
              disabled={busy}
              onClick={async () => {
                await sendFlag("deleteForever");
                onBack();
                toast("Deleted forever");
              }}
            >
              Delete forever
            </button>
          </div>
        )}

        {gig.publishStatus === "scheduled" && (
          <div className="wiki">
            🕒 <b>Scheduled Send:</b> Queued for delivery to{" "}
            <b>{gig.recipientEmail || GIGMAILS_INBOX}</b> on{" "}
            {new Date(gig.scheduledAt || 0).toLocaleString()}.{" "}
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void handlePublishNow()}
            >
              Send now
            </button>{" "}
            <button
              type="button"
              className="btn o"
              disabled={busy}
              onClick={() => void handleUnscheduleToDraft()}
            >
              Cancel send (Move to Drafts)
            </button>
          </div>
        )}

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
            flexWrap: "wrap",
            marginBottom: "8px",
          }}
        >
          <BrandLogo variant="detail" />
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <MailClock createdAt={gig.createdAt} nowMs={nowMs} />
            <span className={`urgency-pill tone-${urgency.tone}`}>
              {urgency.label}
              {remainCount > 0 ? ` · ${remainCount}/${gig.total} spots left` : ""}
            </span>
          </div>
        </div>

        <h2>
          {isAdvert && (
            <>
              <span
                className="smp"
                style={{ color: "var(--g)", borderColor: "var(--g)" }}
              >
                📢 GENERAL ADVERT
              </span>{" "}
            </>
          )}
          {gig.title} <span className={`st ${statusClass}`}>● {statusLabel}</span>{" "}
          {gig.sample && <span className="smp">SAMPLE DATA</span>}
        </h2>

        <div className="card">
          <b>{gig.emp}</b>{" "}
          {gig.verified || mod.ver.includes(gig.emp)
            ? "✔️ Verified employer"
            : "⚠️ Not yet verified"}{" "}
          · ⭐ {gig.rating}/5 ·{" "}
          <small style={{ color: "var(--mu)" }}>
            From: {ownerAddr} → {gig.recipientEmail || GIGMAILS_INBOX}
          </small>{" "}
          ·{" "}
          <button
            type="button"
            className="pill"
            onClick={() => void handleToggleContact()}
          >
            ＋ Contact
          </button>
        </div>

        <p>{gig.desc}</p>

        <div className="card">
          <b>📘 What this gig is about</b>
          <br />
          {gig.about || gig.desc}
          <br />
          <br />
          <b>✅ What we expect from you</b>
          <br />
          {gig.expect || "Be on time, follow instructions and be honest."}
        </div>

        <div className="card">
          🌐 <b>Translate:</b>{" "}
          {LANGS.map(([langKey, langLabel]) => {
            const active =
              currentLang === langKey || (!currentLang && langKey === "English");
            return (
              <button
                key={langKey}
                type="button"
                className="pill"
                style={{
                  marginRight: "4px",
                  ...(active
                    ? { background: "var(--g)", color: "#fff" }
                    : undefined),
                }}
                onClick={() => onTranslate(gig.id, langKey)}
              >
                {langLabel}
              </button>
            );
          })}
          {tr && (
            <div style={{ marginTop: "8px" }}>
              <b>{tr.title}</b>
              <p>{tr.desc}</p>
              <p>
                <b>📘</b> {tr.about}
              </p>
              <p>
                <b>✅</b> {tr.expect}
              </p>
            </div>
          )}
        </div>

        <div className="grid">
          <div className="card">
            💰 <b className="pay">{mon(gig.pay)}</b> {gig.basis}
          </div>
          <div className="card">
            📍{" "}
            {[gig.estate, gig.town, gig.county, gig.country]
              .filter(Boolean)
              .join(" › ") || gig.loc}
          </div>
          <div className="card">📅 {fd(gig.date)}</div>
          <div className="card">
            🕐 {hm(gig.st)}–{hm(gig.en)} ({gig.hrs} hrs)
          </div>
          <div className="card">
            👥 {remainCount} of {gig.total} positions left
          </div>
          <div className="card">🧰 {gig.skills}</div>
          <div className="card">
            🎓{" "}
            {isPro(gig)
              ? "Professional gig: licence or certificate required"
              : "No formal education needed. Simple skills are enough."}
          </div>
          <div className="card">📚 Experience: {gig.exp}</div>
          <div className="card">📄 {gig.docs}</div>
          <div className="card">⏳ Apply by {fd(gig.deadline)}</div>
        </div>

        <div className="card">
          ☎️ <b>Owner contact:</b>{" "}
          {isLocked ? renderLockCard() : gig.contact || "Not provided"}
        </div>

        <div className="card">
          💳 {gig.terms}
          <br />
          ↩️ Cancellation: free up to 24h before start; later may affect your
          rating.
        </div>

        <div className="wiki">
          📖 <b>Gigmails insight:</b> {gig.cat} typically pays{" "}
          {mon(catMeta[2])}/day. This gig is {Math.abs(diffPct)}%{" "}
          {diffPct >= 0 ? "above" : "below"} market.
        </div>

        {!own && applyQuota && (
          <div className="apply-quota-meter">
            <div>
              <b>
                {applyQuota.unlimited
                  ? "Applications today: Unlimited (Admin)"
                  : `Applications today: ${applyQuota.used}/${applyQuota.limit}`}
              </b>
              {!applyQuota.unlimited && (
                <small style={{ color: "var(--mu)", marginLeft: "8px" }}>
                  Window: {applyQuota.windowHours}h · Resets{" "}
                  {new Date(applyQuota.resetsAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </small>
              )}
            </div>
            {!applyQuota.unlimited && applyQuota.remaining <= 1 && (
              <button
                type="button"
                className="pill"
                onClick={() => onOpenPay("apply_boost")}
              >
                ⚡ Boost +{applyQuota.boostExtraPerPack} applies (KSh{" "}
                {applyQuota.boostPrice})
              </button>
            )}
          </div>
        )}

        {limitPrompt && (
          <div
            className="card"
            style={{ background: "var(--ol)", borderColor: "var(--o)" }}
          >
            <b>
              🚫 Daily application limit reached ({limitPrompt.used}/{limitPrompt.limit})
            </b>
            <p style={{ margin: "6px 0" }}>
              Your rolling {applyQuota?.windowHours ?? 24}h quota resets at{" "}
              <b>{new Date(limitPrompt.resetsAt).toLocaleString()}</b>. Need to
              apply right now? Unlock <b>+{applyQuota?.boostExtraPerPack ?? APPLY_BOOST_EXTRA} extra applications</b>{" "}
              for <b>KSh {limitPrompt.upgradePrice}</b> via M-Pesa (manual Admin approval).
            </p>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn"
                onClick={() => onOpenPay("apply_boost")}
              >
                Pay KSh {limitPrompt.upgradePrice} via M-Pesa (Apply Boost)
              </button>
              <button
                type="button"
                className="pill"
                onClick={() => setLimitPrompt(null)}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {optimisticApplied && !app ? (
          <div className="card" style={{ borderColor: "#137333", background: "#e6f4ea" }}>
            <b style={{ color: "#137333" }}>Application sent ✓</b> — delivering to{" "}
            {ownerAddr}’s inbox…
          </div>
        ) : app ? (
          <>
            <div className="card">
              <div style={{ marginBottom: "6px", color: "#137333", fontWeight: 700 }}>
                ✓ Application sent
              </div>
              <small>
                Your {isOfferOrWanted ? "booking note" : "application"} (saved in
                Outbox):
              </small>{" "}
              {app.why || ""}
              {app.sk && (
                <>
                  <br />
                  <small>Skills:</small> {app.sk}
                </>
              )}
            </div>
            <div className="stp">
              {ST.map((x, i) => (
                <span key={x} className={i <= ST.indexOf(app.s) ? "dn" : ""}>
                  {x}
                </span>
              ))}
            </div>
            <p>
              Status: <b>{app.s}</b>
              {!["Rejected", "Withdrawn"].includes(app.s) && (
                <>
                  {" "}
                  <button
                    type="button"
                    className="btn o"
                    disabled={busy}
                    onClick={() => void handleAdvance()}
                  >
                    Employer decision (demo) ▸
                  </button>{" "}
                  {ST.indexOf(app.s) <= 2 && (
                    <button
                      type="button"
                      className="btn o"
                      disabled={busy}
                      onClick={() => void handleReject()}
                    >
                      Reject (demo)
                    </button>
                  )}{" "}
                  <button
                    type="button"
                    className="btn o"
                    disabled={busy}
                    onClick={() => void handleWithdraw()}
                  >
                    Withdraw
                  </button>
                </>
              )}
            </p>
          </>
        ) : own ? (
          <>
            <p>
              This is your published gig.{" "}
              <button
                type="button"
                className="btn o"
                disabled={busy || gig.cancel === 1}
                onClick={() => void handleCancelGig()}
              >
                {gig.cancel === 1 ? "Cancelled" : "Cancel gig"}
              </button>
            </p>
            {incomingApps.length > 0 && (
              <div className="card">
                <b>📥 Incoming Applications ({incomingApps.length})</b>
                {incomingApps.map((oa) => (
                  <div
                    key={oa.applicantEmail}
                    className="card"
                    style={{ marginTop: "8px", background: "var(--bg)" }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        gap: "8px",
                        flexWrap: "wrap",
                      }}
                    >
                      <span>
                        <b>{oa.applicantName}</b> ({oa.applicantEmail})
                      </span>
                      <span className="st green">● {oa.s}</span>
                    </div>
                    <p style={{ margin: "6px 0" }}>{oa.why}</p>
                    {oa.sk && (
                      <small style={{ color: "var(--mu)" }}>
                        Skills: {oa.sk}
                      </small>
                    )}
                    <div className="stp">
                      {ST.map((x, i) => (
                        <span
                          key={x}
                          className={i <= ST.indexOf(oa.s) ? "dn" : ""}
                        >
                          {x}
                        </span>
                      ))}
                    </div>
                    <div
                      style={{
                        display: "flex",
                        gap: "6px",
                        flexWrap: "wrap",
                        marginTop: "6px",
                      }}
                    >
                      {!["Rejected", "Withdrawn", "Paid"].includes(oa.s) && (
                        <button
                          type="button"
                          className="btn"
                          disabled={busy}
                          onClick={() => void handleAdvance(oa.applicantEmail)}
                        >
                          Advance stage ▸
                        </button>
                      )}
                      {ST.indexOf(oa.s) <= 2 &&
                        !["Rejected", "Withdrawn"].includes(oa.s) && (
                          <button
                            type="button"
                            className="btn o"
                            disabled={busy}
                            onClick={() => void handleReject(oa.applicantEmail)}
                          >
                            Reject
                          </button>
                        )}
                      <button
                        type="button"
                        className="pill"
                        onClick={() => {
                          setReplyTargetEmail(oa.applicantEmail);
                          setReplyOpen(true);
                        }}
                      >
                        ↩ Reply to {oa.applicantName}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : canApply ? (
          isLocked ? (
            <div className="card">{renderLockCard()}</div>
          ) : !applyOpen ? (
            <div
              className="card"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "12px",
                flexWrap: "wrap",
              }}
            >
              <div>
                <b>
                  {isAdvert
                    ? "📢 Reply privately to this Business Advert"
                    : gig.kind === "wanted"
                    ? "🔎 Offer this tasker a job"
                    : gig.kind === "offer"
                    ? "🙋 Book this tasker"
                    : "📝 Apply for this gig"}
                </b>
                <div style={{ color: "var(--mu)", fontSize: "12px" }}>
                  Your private reply goes directly to <b>{ownerAddr}</b>’s
                  inbox and saves in your private Outbox.
                </div>
              </div>
              {quotaLimitReached && applyQuota ? (
                <button
                  type="button"
                  className="btn"
                  style={{ background: "var(--o)" }}
                  onClick={() => onOpenPay("apply_boost")}
                >
                  Daily limit reached · Boost +
                  {applyQuota.boostExtraPerPack} (KSh {applyQuota.boostPrice})
                </button>
              ) : (
                <button
                  type="button"
                  className="btn"
                  disabled={urgency.isClosed}
                  onClick={() => setApplyOpen(true)}
                >
                  {isAdvert
                    ? "Reply privately"
                    : gig.kind === "wanted"
                    ? "Offer job · Apply this gig"
                    : gig.kind === "offer"
                    ? "Book tasker · Apply this gig"
                    : "Apply this gig"}
                </button>
              )}
            </div>
          ) : (
            <div className={`gm-reply ${applyExpanded ? "exp" : ""}`}>
              <div className="gm-reply-top">
                <div className="gm-reply-addr">
                  <span>↩</span>
                  <span>▾</span>
                  <b>{ownerAddr}</b>
                  <span>· Private reply to owner’s inbox</span>
                </div>
                <button
                  type="button"
                  className="gm-ic"
                  title={applyExpanded ? "Compact view" : "Expand reply box"}
                  onClick={() => setApplyExpanded((v) => !v)}
                >
                  ❐
                </button>
              </div>

              <textarea
                id="ap1"
                className="gm-ta"
                rows={applyExpanded ? 8 : 4}
                placeholder={
                  isAdvert
                    ? "Write your private inquiry to the advertiser (10+ chars)…"
                    : isOfferOrWanted
                    ? "Write your reply: what you need done, when and where…"
                    : "Write your reply to the gig owner (why you are suitable, 20+ chars)…"
                }
                value={why}
                onChange={(e) => setWhy(e.target.value)}
              />

              {applyHelpersOpen && (
                <div
                  style={{
                    display: "flex",
                    gap: "6px",
                    flexWrap: "wrap",
                    marginBottom: "8px",
                  }}
                >
                  {[
                    "Hello, I am available and can keep time for this gig.",
                    "I have hands-on experience and can start immediately.",
                    "Please let me know the exact reporting time.",
                  ].map((snippet) => (
                    <button
                      key={snippet}
                      type="button"
                      className="pill"
                      onClick={() =>
                        setWhy((prev) =>
                          prev ? `${prev.trim()} ${snippet}` : snippet
                        )
                      }
                    >
                      + {snippet.slice(0, 34)}…
                    </button>
                  ))}
                </div>
              )}

              {!isOfferOrWanted && (
                <div style={{ marginBottom: "8px" }}>
                  <input
                    id="ap2"
                    placeholder="Your simple skills (e.g. customer care, lifting, cooking) *"
                    style={IN_STYLE}
                    value={skills}
                    onChange={(e) => setSkills(e.target.value)}
                  />
                  {isPro(gig) && (
                    <input
                      id="ap3"
                      placeholder="Licence / certificate number *"
                      style={IN_STYLE}
                      value={licence}
                      onChange={(e) => setLicence(e.target.value)}
                    />
                  )}
                  <label style={{ display: "block", margin: "4px 0" }}>
                    <input
                      type="checkbox"
                      checked={q1}
                      onChange={(e) => setQ1(e.target.checked)}
                    />{" "}
                    I will be clean and well kempt
                  </label>
                  <label style={{ display: "block", margin: "4px 0" }}>
                    <input
                      type="checkbox"
                      checked={q2}
                      onChange={(e) => setQ2(e.target.checked)}
                    />{" "}
                    I will be polite and respectful
                  </label>
                  <label style={{ display: "block", margin: "4px 0" }}>
                    <input
                      type="checkbox"
                      checked={q3}
                      onChange={(e) => setQ3(e.target.checked)}
                    />{" "}
                    I will keep time
                  </label>
                </div>
              )}

              <div>
                <button
                  type="button"
                  className="gm-dots"
                  title="Show trimmed gig quote"
                  onClick={() => setApplyQuoteOpen((v) => !v)}
                >
                  •••
                </button>
                {applyQuoteOpen && (
                  <div className="gm-quote">
                    <div>
                      On {fd(gig.date)}, {ownerAddr} wrote:
                    </div>
                    <div>
                      <b>{gig.title}</b> — {gig.emp} · {mon(gig.pay)} · {gig.loc}
                    </div>
                    <div>{gig.desc}</div>
                  </div>
                )}
              </div>

              {applyTemplatesOpen && (
                <div
                  className="card"
                  style={{
                    margin: "4px 0 8px",
                    display: "flex",
                    gap: "6px",
                    flexWrap: "wrap",
                  }}
                >
                  <small style={{ width: "100%", color: "var(--mu)" }}>
                    Insert quick application note:
                  </small>
                  {[
                    "I live nearby and will arrive 15 minutes early.",
                    "I hold all required ID and can confirm today.",
                  ].map((tpl) => (
                    <button
                      key={tpl}
                      type="button"
                      className="pill"
                      onClick={() => {
                        setWhy((prev) => (prev ? `${prev.trim()} ${tpl}` : tpl));
                        setApplyTemplatesOpen(false);
                      }}
                    >
                      {tpl}
                    </button>
                  ))}
                </div>
              )}

              {applyInfoOpen && (
                <div style={{ fontSize: "12px", color: "var(--mu)", marginBottom: "6px" }}>
                  Text-only mode: Gigmails does not accept file or media uploads.
                </div>
              )}

              {confirmApplyOpen && (
                <div
                  className="card"
                  style={{
                    background: "var(--gl)",
                    borderColor: "var(--g)",
                    marginBottom: "8px",
                  }}
                >
                  <b>Confirm application to {gig.emp}?</b>
                  <div style={{ fontSize: "12px", color: "var(--mu)", margin: "4px 0 8px" }}>
                    {gig.title} · {mon(gig.pay)} · {fd(gig.date)} ({hm(gig.st)})
                    {applyQuota && !applyQuota.unlimited && (
                      <>
                        {" "}
                        · Uses 1 of {applyQuota.remaining} remaining daily applies
                      </>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy || urgency.isClosed}
                      onClick={() => void handleApply()}
                    >
                      Confirm &amp; Send
                    </button>
                    <button
                      type="button"
                      className="pill"
                      onClick={() => setConfirmApplyOpen(false)}
                    >
                      Edit reply
                    </button>
                  </div>
                </div>
              )}

              <div className="gm-reply-bar">
                <div className="gm-reply-tools">
                  <div className="gm-split">
                    <button
                      type="button"
                      className="gm-send"
                      disabled={busy || urgency.isClosed}
                      onClick={handleRequestApplyConfirm}
                    >
                      Send
                    </button>
                    <button
                      type="button"
                      className="gm-caret"
                      disabled={busy}
                      title="Quick reply phrases"
                      onClick={() => setApplyTemplatesOpen((v) => !v)}
                    >
                      ▾
                    </button>
                  </div>
                  <button
                    type="button"
                    className={`gm-ic ${applyHelpersOpen ? "on" : ""}`}
                    title="Text snippets"
                    onClick={() => setApplyHelpersOpen((v) => !v)}
                  >
                    Aa
                  </button>
                  <button
                    type="button"
                    className="gm-ic"
                    title="Insert gig reference"
                    onClick={() =>
                      setWhy((prev) =>
                        prev
                          ? `${prev.trim()} [Gig Ref: ${gig.id}]`
                          : `[Gig Ref: ${gig.id}]`
                      )
                    }
                  >
                    🔗
                  </button>
                  <button
                    type="button"
                    className="gm-ic"
                    title="Insert polite greeting"
                    onClick={() =>
                      setWhy((prev) =>
                        prev
                          ? `${prev.trim()} Looking forward to working with you.`
                          : "Hello, I am interested in this gig and ready to work."
                      )
                    }
                  >
                    😊
                  </button>
                  <button
                    type="button"
                    className="gm-ic"
                    title="Insert signature"
                    onClick={() =>
                      setWhy((prev) =>
                        `${prev.trimEnd()}\n\n— ${user.name} (${user.email})`
                      )
                    }
                  >
                    ✒️
                  </button>
                  <button
                    type="button"
                    className={`gm-ic ${applyInfoOpen ? "on" : ""}`}
                    title="More info"
                    onClick={() => setApplyInfoOpen((v) => !v)}
                  >
                    ⋮
                  </button>
                </div>
                <button
                  type="button"
                  className="gm-ic"
                  title="Discard reply"
                  onClick={() => {
                    setConfirmApplyOpen(false);
                    setApplyOpen(false);
                  }}
                >
                  🗑️
                </button>
              </div>
            </div>
          )
        ) : (
          <button type="button" className="btn" disabled>
            Applications closed ({urgency.label || statusLabel})
          </button>
        )}

        <h3>Thread</h3>
        {threadLatestFirst.length > 0 ? (
          <>
            {(showOlderThread ? threadLatestFirst : threadLatestFirst.slice(0, 1)).map(
              (x, idx) => {
                const isFromMe = x.senderEmail === user.email;
                const senderDisplay = isFromMe
                  ? "You"
                  : x.senderName || x.senderEmail || ownerAddr;
                const recipientDisplay = x.recipientEmail || ownerAddr;
                return (
                  <div key={`${x.createdAt || idx}-${idx}`} className="card">
                    <small style={{ color: "var(--mu)" }}>
                      <b>{senderDisplay}</b> ({x.senderEmail || user.email}) →{" "}
                      {recipientDisplay} · {x.t}
                      {idx === 0 && (
                        <span
                          style={{
                            marginLeft: "6px",
                            color: "var(--g)",
                            fontWeight: 700,
                          }}
                        >
                          Latest
                        </span>
                      )}
                    </small>
                    <div style={{ marginTop: "4px", whiteSpace: "pre-wrap" }}>
                      {x.m}
                    </div>
                  </div>
                );
              }
            )}
            {(threadLatestFirst.length > 1 || hasOlderMsgs) && (
              <div style={{ margin: "6px 0 10px", display: "flex", gap: "8px", flexWrap: "wrap" }}>
                {threadLatestFirst.length > 1 && (
                  <button
                    type="button"
                    className="pill"
                    onClick={() => setShowOlderThread((v) => !v)}
                  >
                    {showOlderThread
                      ? "Hide older messages"
                      : `Show ${threadLatestFirst.length - 1} older message${
                          threadLatestFirst.length - 1 > 1 ? "s" : ""
                        }`}
                  </button>
                )}
                {showOlderThread && hasOlderMsgs && (
                  <button
                    type="button"
                    className="pill"
                    disabled={busy}
                    onClick={() => void handleLoadOlderMessages()}
                  >
                    ↓ Load earlier messages from server
                  </button>
                )}
              </div>
            )}
          </>
        ) : (
          <small>No messages yet. Conversations stay linked to this gig.</small>
        )}

        {isLocked ? (
          <div style={{ marginTop: "6px" }}>{renderLockCard()}</div>
        ) : !replyOpen ? (
          <div
            style={{
              marginTop: "8px",
              display: "flex",
              gap: "8px",
              flexWrap: "wrap",
            }}
          >
            <button
              type="button"
              className="btn o"
              onClick={() => setReplyOpen(true)}
            >
              ↩ Reply{" "}
              {own && incomingApps.length
                ? `to ${defaultThreadRecipient}`
                : `to ${ownerAddr}`}
            </button>
          </div>
        ) : (
          <div className={`gm-reply ${replyExpanded ? "exp" : ""}`}>
            <div className="gm-reply-top">
              <div className="gm-reply-addr">
                <span>↩</span>
                <span>▾</span>
                {own && incomingApps.length > 1 ? (
                  <select
                    value={defaultThreadRecipient}
                    onChange={(e) => setReplyTargetEmail(e.target.value)}
                    style={{
                      padding: "2px 6px",
                      border: "1px solid var(--ln)",
                      borderRadius: "6px",
                      background: "var(--sf)",
                    }}
                  >
                    {incomingApps.map((oa) => (
                      <option key={oa.applicantEmail} value={oa.applicantEmail}>
                        {oa.applicantName} ({oa.applicantEmail})
                      </option>
                    ))}
                  </select>
                ) : (
                  <b>{defaultThreadRecipient}</b>
                )}
              </div>
              <button
                type="button"
                className="gm-ic"
                title={replyExpanded ? "Compact view" : "Expand reply box"}
                onClick={() => setReplyExpanded((v) => !v)}
              >
                ❐
              </button>
            </div>

            <textarea
              id="mi"
              className="gm-ta"
              rows={replyExpanded ? 7 : 3}
              placeholder={`Reply to ${defaultThreadRecipient}…`}
              value={msgText}
              onChange={(e) => setMsgText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleSendMessage();
                }
              }}
            />

            {replyHelpersOpen && (
              <div
                style={{
                  display: "flex",
                  gap: "6px",
                  flexWrap: "wrap",
                  marginBottom: "8px",
                }}
              >
                {[
                  "Thanks for your reply — confirmed.",
                  "Please arrive 15 minutes before the shift.",
                  "Could you confirm your availability for this date?",
                ].map((snippet) => (
                  <button
                    key={snippet}
                    type="button"
                    className="pill"
                    onClick={() =>
                      setMsgText((prev) =>
                        prev ? `${prev.trim()} ${snippet}` : snippet
                      )
                    }
                  >
                    + {snippet}
                  </button>
                ))}
              </div>
            )}

            <div>
              <button
                type="button"
                className="gm-dots"
                title="Show trimmed quote"
                onClick={() => setReplyQuoteOpen((v) => !v)}
              >
                •••
              </button>
              {replyQuoteOpen && (
                <div className="gm-quote">
                  {threadMsgs.length > 0 ? (
                    <>
                      <div>
                        On {threadMsgs[threadMsgs.length - 1].t},{" "}
                        {threadMsgs[threadMsgs.length - 1].senderEmail ||
                          ownerAddr}{" "}
                        wrote:
                      </div>
                      <div>{threadMsgs[threadMsgs.length - 1].m}</div>
                    </>
                  ) : (
                    <>
                      <div>
                        Gig: {gig.title} · {gig.emp} · {mon(gig.pay)}
                      </div>
                      <div>{gig.desc}</div>
                    </>
                  )}
                </div>
              )}
            </div>

            {replyTemplatesOpen && (
              <div
                className="card"
                style={{
                  margin: "4px 0 8px",
                  display: "flex",
                  gap: "6px",
                  flexWrap: "wrap",
                }}
              >
                {[
                  "I am ready for this shift.",
                  "Thank you, I have received your message.",
                ].map((tpl) => (
                  <button
                    key={tpl}
                    type="button"
                    className="pill"
                    onClick={() => {
                      setMsgText((prev) =>
                        prev ? `${prev.trim()} ${tpl}` : tpl
                      );
                      setReplyTemplatesOpen(false);
                    }}
                  >
                    {tpl}
                  </button>
                ))}
              </div>
            )}

            {replyInfoOpen && (
              <div
                style={{
                  fontSize: "12px",
                  color: "var(--mu)",
                  marginBottom: "6px",
                }}
              >
                Text-only reply — delivered directly to recipient’s Inbox.
              </div>
            )}

            <div className="gm-reply-bar">
              <div className="gm-reply-tools">
                <div className="gm-split">
                  <button
                    type="button"
                    className="gm-send"
                    disabled={busy}
                    onClick={() => void handleSendMessage()}
                  >
                    Send
                  </button>
                  <button
                    type="button"
                    className="gm-caret"
                    disabled={busy}
                    onClick={() => setReplyTemplatesOpen((v) => !v)}
                  >
                    ▾
                  </button>
                </div>
                <button
                  type="button"
                  className={`gm-ic ${replyHelpersOpen ? "on" : ""}`}
                  title="Text snippets"
                  onClick={() => setReplyHelpersOpen((v) => !v)}
                >
                  Aa
                </button>
                <button
                  type="button"
                  className="gm-ic"
                  title="Insert gig reference"
                  onClick={() =>
                    setMsgText((prev) =>
                      prev
                        ? `${prev.trim()} [Gig Ref: ${gig.id}]`
                        : `[Gig Ref: ${gig.id}]`
                    )
                  }
                >
                  🔗
                </button>
                <button
                  type="button"
                  className="gm-ic"
                  title="Insert greeting"
                  onClick={() =>
                    setMsgText((prev) =>
                      prev ? `${prev.trim()} Hello!` : "Hello, "
                    )
                  }
                >
                  😊
                </button>
                <button
                  type="button"
                  className="gm-ic"
                  title="Insert signature"
                  onClick={() =>
                    setMsgText(
                      (prev) =>
                        `${prev.trimEnd()}\n\n— ${user.name} (${user.email})`
                    )
                  }
                >
                  ✒️
                </button>
                <button
                  type="button"
                  className={`gm-ic ${replyInfoOpen ? "on" : ""}`}
                  title="More info"
                  onClick={() => setReplyInfoOpen((v) => !v)}
                >
                  ⋮
                </button>
              </div>
              <button
                type="button"
                className="gm-ic"
                title="Discard reply"
                onClick={() => {
                  setMsgText("");
                  setReplyOpen(false);
                }}
              >
                🗑️
              </button>
            </div>
          </div>
        )}
      </div>

      {!own && !app && !applyOpen && (
        <div className="sticky-apply-bar">
          <div className="sticky-apply-meta">
            <b className="pay">{mon(gig.pay)}</b>
            <small>{urgency.label}</small>
          </div>
          {urgency.isClosed ? (
            <button type="button" className="btn" disabled>
              {urgency.label}
            </button>
          ) : isLocked ? (
            <button
              type="button"
              className="btn"
              onClick={() => onOpenPay("worker")}
            >
              Pay KSh {WORKER_PLAN_PRICE} to Apply
            </button>
          ) : quotaLimitReached && applyQuota ? (
            <button
              type="button"
              className="btn"
              style={{ background: "var(--o)" }}
              onClick={() => onOpenPay("apply_boost")}
            >
              Boost +{applyQuota.boostExtraPerPack} (KSh {applyQuota.boostPrice})
            </button>
          ) : (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setApplyOpen(true);
                window.setTimeout(() => {
                  document.getElementById("ap1")?.focus();
                }, 40);
              }}
            >
              {isAdvert ? "Reply privately" : "Apply now"}
            </button>
          )}
        </div>
      )}
    </>
  );
};

export default GigDetail;
