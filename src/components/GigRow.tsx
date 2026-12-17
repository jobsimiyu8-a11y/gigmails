import React from "react";
import {
  fd,
  getGigUrgencyStatus,
  hm,
  mon,
  type GigRecord,
} from "../shared/gigmailsData";
import {
  MailMiniIcon,
  StarOutlineIcon,
  VerifiedTickIcon,
} from "./InboxIcons";
import { MailClock } from "./MailClock";

interface GigRowProps {
  gig: GigRecord;
  isRead: boolean;
  isStarred: boolean;
  isArchived?: boolean;
  isChecked: boolean;
  isFocused?: boolean;
  isVer: boolean;
  remain: number;
  stLabel: string;
  stColor: string;
  appStatus?: string;
  labelText?: string;
  msgCount: number;
  ownerAppCount: number;
  isSnoozedFold: boolean;
  snoozeUntil?: number;
  nowMs?: number;
  onOpen: (gigId: string) => void;
  onToggleCheck: (gigId: string, checked: boolean) => void;
  onToggleStar: (e: React.MouseEvent, gigId: string) => void;
  onQuickAction?: (
    e: React.MouseEvent,
    gigId: string,
    action: "archive" | "unarchive" | "read" | "unread" | "spam" | "trash"
  ) => void;
}

export const GigRow: React.FC<GigRowProps> = React.memo(
  ({
    gig,
    isRead,
    isStarred,
    isArchived = false,
    isChecked,
    isFocused = false,
    isVer,
    remain,
    stLabel,
    stColor,
    appStatus,
    labelText,
    msgCount,
    ownerAppCount,
    isSnoozedFold,
    snoozeUntil,
    nowMs = Date.now(),
    onOpen,
    onToggleCheck,
    onToggleStar,
    onQuickAction,
  }) => {
    const urgency = getGigUrgencyStatus(gig, nowMs, remain, false);
    const spotsText =
      remain > 0
        ? `${remain}/${gig.total} left`
        : stLabel === "FULL"
        ? "0 left"
        : "";

    const metaParts: string[] = [];
    if (labelText) metaParts.push(`🏷 ${labelText}`);
    if (appStatus) metaParts.push(appStatus);
    if (ownerAppCount > 0) {
      metaParts.push(
        `${ownerAppCount} applicant${ownerAppCount > 1 ? "s" : ""}`
      );
    }
    if (msgCount > 0) {
      metaParts.push(`${msgCount} repl${msgCount > 1 ? "ies" : "y"}`);
    }
    if (isSnoozedFold && snoozeUntil) {
      metaParts.push(`Snoozed ${new Date(snoozeUntil).toLocaleDateString()}`);
    }

    return (
      <div
        className={`row ${isRead ? "rd" : "unread"} ${
          isFocused ? "kb-focus" : ""
        }`.trim()}
        onClick={() => onOpen(gig.id)}
      >
        <div className="row-left">
          <input
            type="checkbox"
            checked={isChecked}
            aria-label="Select"
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => onToggleCheck(gig.id, e.target.checked)}
          />
          <button
            type="button"
            className={`star ${isStarred ? "on" : ""}`}
            aria-label={isStarred ? "Unstar" : "Star"}
            onClick={(e) => onToggleStar(e, gig.id)}
          >
            <StarOutlineIcon size={20} filled={isStarred} />
          </button>
        </div>

        <div className="row-main">
          <div className="row-l1">
            <span className="row-mail-ic">
              <MailMiniIcon size={14} />
            </span>
            <span className="row-emp">{gig.emp}</span>
            {gig.sample && <span className="smp">SAMPLE</span>}
            {isVer && (
              <span className="row-ver" title="Verified" aria-label="Verified">
                <VerifiedTickIcon size={14} />
              </span>
            )}
            <span className="row-l1-right">
              <MailClock createdAt={gig.createdAt} nowMs={nowMs} compact />
              {onQuickAction && (
                <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className="row-act-btn"
                    title={isArchived ? "Move to Inbox" : "Archive"}
                    aria-label={isArchived ? "Move to Inbox" : "Archive"}
                    onClick={(e) =>
                      onQuickAction(
                        e,
                        gig.id,
                        isArchived ? "unarchive" : "archive"
                      )
                    }
                  >
                    {isArchived ? "📥" : "🗄️"}
                  </button>
                  <button
                    type="button"
                    className="row-act-btn"
                    title={isRead ? "Mark as unread" : "Mark as read"}
                    aria-label={isRead ? "Mark as unread" : "Mark as read"}
                    onClick={(e) =>
                      onQuickAction(e, gig.id, isRead ? "unread" : "read")
                    }
                  >
                    {isRead ? "📩" : "✓"}
                  </button>
                  <button
                    type="button"
                    className="row-act-btn"
                    title="Report spam"
                    aria-label="Report spam"
                    onClick={(e) => onQuickAction(e, gig.id, "spam")}
                  >
                    ⚠️
                  </button>
                  <button
                    type="button"
                    className="row-act-btn"
                    title="Delete"
                    aria-label="Delete"
                    onClick={(e) => onQuickAction(e, gig.id, "trash")}
                  >
                    🗑️
                  </button>
                </span>
              )}
            </span>
          </div>

          <div className="row-l2 t">
            {gig.publishStatus === "scheduled" && (
              <>
                <span
                  className="smp row-tag"
                  style={{
                    color: "var(--g)",
                    borderColor: "var(--g)",
                  }}
                >
                  SCHED
                </span>{" "}
              </>
            )}
            {(gig.kind === "offer" ||
              gig.kind === "wanted" ||
              gig.kind === "advert") && (
              <>
                <span
                  className="smp row-tag"
                  style={{
                    color: gig.kind === "advert" ? "var(--g)" : "var(--o)",
                    borderColor:
                      gig.kind === "advert" ? "var(--g)" : "var(--o)",
                  }}
                >
                  {gig.kind === "advert"
                    ? "ADVERT"
                    : gig.kind === "offer"
                    ? "OFFER"
                    : "WANTED"}
                </span>{" "}
              </>
            )}
            {gig.title}
          </div>

          <div className="row-l3 d">
            {gig.desc}
            {metaParts.length > 0 ? ` · ${metaParts.join(" · ")}` : ""}
          </div>

          <div className="row-l4">
            <span>{gig.loc}</span>
            <span>{fd(gig.date)}</span>
            <span>
              {hm(gig.st)}–{hm(gig.en)}
            </span>
            <span>{gig.hrs} hrs</span>
            <span className="pay">{mon(gig.pay)}</span>
            <span
              className={`urgency-pill tone-${urgency.tone}`}
              title={`${remain} of ${gig.total} positions left`}
            >
              {urgency.label}
              {spotsText ? ` · ${spotsText}` : ""}
            </span>
            <span
              className={`st ${stColor}`}
              title={`${remain} of ${gig.total} positions left`}
            >
              ● {stLabel}
            </span>
          </div>
        </div>
      </div>
    );
  }
);

GigRow.displayName = "GigRow";
