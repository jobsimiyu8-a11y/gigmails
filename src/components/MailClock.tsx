import React from "react";
import { MAIL_RETENTION_DAYS, RETENTION_MS } from "../shared/gigmailsData";

interface MailClockProps {
  createdAt?: number;
  nowMs?: number;
  compact?: boolean;
}

export const MailClock: React.FC<MailClockProps> = ({
  createdAt,
  nowMs = Date.now(),
  compact = false,
}) => {
  const baseCreated =
    typeof createdAt === "number" && createdAt > 0 ? createdAt : nowMs;
  const expiresAt = baseCreated + RETENTION_MS;
  const remainingMs = Math.max(0, expiresAt - nowMs);
  const daysLeft = Math.ceil(remainingMs / 86_400_000);
  const clampedDays = Math.max(0, Math.min(MAIL_RETENTION_DAYS, daysLeft));
  const pct = Math.max(0, Math.min(1, remainingMs / RETENTION_MS));

  const tone =
    clampedDays <= 3 ? "red" : clampedDays <= 14 ? "amber" : "green";
  const label =
    remainingMs <= 86_400_000 ? "Today" : `${clampedDays}d left`;

  const r = 7;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - pct);

  return (
    <span
      className={`mail-clock mail-clock-${tone} ${compact ? "is-compact" : ""}`.trim()}
      title={`Auto-deletes after ${MAIL_RETENTION_DAYS} days (${clampedDays} day${clampedDays === 1 ? "" : "s"} remaining)`}
      aria-label={`${label} before ${MAIL_RETENTION_DAYS}-day auto-deletion`}
    >
      <svg
        className="mail-clock-svg"
        width="16"
        height="16"
        viewBox="0 0 18 18"
        aria-hidden="true"
      >
        <circle
          cx="9"
          cy="9"
          r={r}
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.22"
          strokeWidth="2"
        />
        <circle
          cx="9"
          cy="9"
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={dashOffset}
          transform="rotate(-90 9 9)"
        />
        <line
          className="mail-clock-hand"
          x1="9"
          y1="9"
          x2="9"
          y2="4.8"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
      <span className="mail-clock-lbl">{label}</span>
    </span>
  );
};

export default MailClock;
