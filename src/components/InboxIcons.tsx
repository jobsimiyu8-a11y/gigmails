import React from "react";

interface IconProps {
  size?: number;
  className?: string;
  filled?: boolean;
}

const baseProps = (size = 20) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.9,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true as const,
});

export const MenuIcon: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size)} className={className}>
    <line x1="4" y1="6" x2="20" y2="6" />
    <line x1="4" y1="12" x2="20" y2="12" />
    <line x1="4" y1="18" x2="20" y2="18" />
  </svg>
);

export const SearchIcon: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size)} className={className}>
    <circle cx="11" cy="11" r="7" />
    <line x1="20" y1="20" x2="16" y2="16" />
  </svg>
);

export const PencilIcon: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size)} className={className}>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
);

export const RefreshIcon: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size)} className={className}>
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <polyline points="21 3 21 9 15 9" />
  </svg>
);

export const StarOutlineIcon: React.FC<IconProps> = ({
  size = 20,
  className,
  filled = false,
}) => (
  <svg
    {...baseProps(size)}
    fill={filled ? "currentColor" : "none"}
    className={className}
  >
    <polygon points="12 2.5 14.9 8.4 21.4 9.3 16.7 13.9 17.8 20.4 12 17.3 6.2 20.4 7.3 13.9 2.6 9.3 9.1 8.4 12 2.5" />
  </svg>
);

export const MailMiniIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg {...baseProps(size)} className={className}>
    <rect x="2.5" y="4.5" width="19" height="15" rx="2.5" />
    <polyline points="3.5 6.5 12 13 20.5 6.5" />
  </svg>
);

export const VerifiedTickIcon: React.FC<IconProps> = ({
  size = 15,
  className,
}) => (
  <svg {...baseProps(size)} className={className}>
    <circle cx="12" cy="12" r="9.5" />
    <polyline points="8.5 12.2 10.8 14.5 15.8 9.5" />
  </svg>
);

export const ActionIcon: React.FC<{ name: string; size?: number }> = ({
  name,
  size = 20,
}) => {
  switch (name) {
    case "sel":
      return (
        <svg {...baseProps(size)}>
          <rect x="3.5" y="3.5" width="17" height="17" rx="3.5" />
          <polyline points="8.2 12.2 10.8 14.8 16.2 9.4" />
        </svg>
      );
    case "ref":
      return <RefreshIcon size={size} />;
    case "today":
      return (
        <svg {...baseProps(size)}>
          <circle cx="12" cy="12" r="9" />
          <polyline points="8.5 12.3 11 14.8 15.8 9.8" />
        </svg>
      );
    case "cal":
      return (
        <svg {...baseProps(size)}>
          <rect x="3.5" y="4.5" width="17" height="16" rx="2.5" />
          <line x1="8" y1="2.5" x2="8" y2="6.5" />
          <line x1="16" y1="2.5" x2="16" y2="6.5" />
          <line x1="3.5" y1="10" x2="20.5" y2="10" />
        </svg>
      );
    case "con":
      return (
        <svg {...baseProps(size)}>
          <circle cx="9" cy="8" r="3.5" />
          <path d="M2.5 19.5a6.5 6.5 0 0 1 13 0" />
          <path d="M16.5 5.2a3 3 0 0 1 0 5.6" />
          <path d="M19 14.2a5.5 5.5 0 0 1 3 5.3" />
        </svg>
      );
    case "admin":
      return (
        <svg {...baseProps(size)}>
          <path d="M12 2.8 19.5 6v5.5c0 4.8-3.2 8.9-7.5 10.2C7.7 20.4 4.5 16.3 4.5 11.5V6L12 2.8Z" />
          <polyline points="9 12 11 14 15.5 9.5" />
        </svg>
      );
    case "email":
      return (
        <svg {...baseProps(size)}>
          <rect x="3" y="5" width="18" height="14" rx="2.5" />
          <polyline points="4 7 12 13 20 7" />
        </svg>
      );
    case "notif":
      return (
        <svg {...baseProps(size)}>
          <path d="M6.5 15.5h11l-1.3-2.4V9.5a4.2 4.2 0 1 0-8.4 0v3.6l-1.3 2.4Z" />
          <path d="M10 18.5a2 2 0 0 0 4 0" />
        </svg>
      );
    case "more":
      return (
        <svg {...baseProps(size)}>
          <circle cx="12" cy="5.5" r="1.3" fill="currentColor" stroke="none" />
          <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
          <circle cx="12" cy="18.5" r="1.3" fill="currentColor" stroke="none" />
        </svg>
      );
    case "sup":
      return (
        <svg {...baseProps(size)}>
          <path d="M4 13v-1a8 8 0 0 1 16 0v1" />
          <rect x="3" y="13" width="4" height="6" rx="1.5" />
          <rect x="17" y="13" width="4" height="6" rx="1.5" />
        </svg>
      );
    case "set":
      return (
        <svg {...baseProps(size)}>
          <circle cx="12" cy="12" r="3.2" />
          <path d="M19.4 15a1.6 1.6 0 0 0 .32 1.76l.06.06a1.9 1.9 0 0 1-2.69 2.69l-.06-.06a1.6 1.6 0 0 0-1.76-.32 1.6 1.6 0 0 0-.97 1.46V21a1.9 1.9 0 0 1-3.8 0v-.09a1.6 1.6 0 0 0-1-1.46 1.6 1.6 0 0 0-1.76.32l-.06.06a1.9 1.9 0 0 1-2.69-2.69l.06-.06a1.6 1.6 0 0 0 .32-1.76 1.6 1.6 0 0 0-1.46-.97H3a1.9 1.9 0 0 1 0-3.8h.09a1.6 1.6 0 0 0 1.46-1 1.6 1.6 0 0 0-.32-1.76l-.06-.06a1.9 1.9 0 0 1 2.69-2.69l.06.06a1.6 1.6 0 0 0 1.76.32H9a1.6 1.6 0 0 0 .97-1.46V3a1.9 1.9 0 0 1 3.8 0v.09a1.6 1.6 0 0 0 .97 1.46 1.6 1.6 0 0 0 1.76-.32l.06-.06a1.9 1.9 0 0 1 2.69 2.69l-.06.06a1.6 1.6 0 0 0-.32 1.76V9c.23.62.82 1.02 1.46.97H21a1.9 1.9 0 0 1 0 3.8h-.09a1.6 1.6 0 0 0-1.46.97Z" />
        </svg>
      );
    case "wallet":
      return (
        <svg {...baseProps(size)}>
          <rect x="3" y="6" width="18" height="13" rx="2.5" />
          <path d="M16 11.5h5v3h-5a1.5 1.5 0 0 1 0-3Z" />
          <path d="M5 6V5a2 2 0 0 1 2-2h11" />
        </svg>
      );
    case "sub":
      return (
        <svg {...baseProps(size)}>
          <path d="M3.5 17.5h17l-1.2-9.5-4.3 3.8L12 5.5l-3 6.3-4.3-3.8-1.2 9.5Z" />
          <line x1="4" y1="20" x2="20" y2="20" />
        </svg>
      );
    default:
      return null;
  }
};

export const FolderIcon: React.FC<{ name: string; size?: number }> = ({
  name,
  size = 20,
}) => {
  switch (name) {
    case "compose":
      return <PencilIcon size={size} />;
    case "inbox":
      return (
        <svg {...baseProps(size)}>
          <polyline points="3.5 13 8.5 13 10 16 14 16 15.5 13 20.5 13" />
          <path d="M5.4 5.5h13.2a2 2 0 0 1 1.9 1.4l1 4.6V18a2 2 0 0 1-2 2H4.5a2 2 0 0 1-2-2v-6.5l1-4.6a2 2 0 0 1 1.9-1.4Z" />
        </svg>
      );
    case "outbox":
      return (
        <svg {...baseProps(size)}>
          <path d="M21 11.5 3.5 4l3.5 7.5-3.5 7.5L21 11.5Z" />
          <line x1="7" y1="11.5" x2="14" y2="11.5" />
        </svg>
      );
    case "starred":
      return <StarOutlineIcon size={size} />;
    case "snoozed":
      return (
        <svg {...baseProps(size)}>
          <circle cx="12" cy="12" r="9" />
          <polyline points="12 7.5 12 12 15.2 13.8" />
        </svg>
      );
    case "scheduled":
      return (
        <svg {...baseProps(size)}>
          <rect x="3.5" y="4.5" width="17" height="16" rx="2.5" />
          <line x1="8" y1="2.5" x2="8" y2="6.5" />
          <line x1="16" y1="2.5" x2="16" y2="6.5" />
          <line x1="3.5" y1="9.5" x2="20.5" y2="9.5" />
          <circle cx="15" cy="15" r="2.2" />
        </svg>
      );
    case "drafts":
      return (
        <svg {...baseProps(size)}>
          <path d="M14 3.5H6.5A2 2 0 0 0 4.5 5.5v13a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V9Z" />
          <polyline points="14 3.5 14 9 19.5 9" />
          <line x1="8" y1="13" x2="16" y2="13" />
          <line x1="8" y1="16.5" x2="13" y2="16.5" />
        </svg>
      );
    case "all":
      return (
        <svg {...baseProps(size)}>
          <path d="M3.5 7.5a2 2 0 0 1 2-2h4.2l1.8 2H18.5a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-9.5Z" />
        </svg>
      );
    case "spam":
      return (
        <svg {...baseProps(size)}>
          <path d="M10.3 3.9 2.9 17.2A1.8 1.8 0 0 0 4.5 20h15a1.8 1.8 0 0 0 1.6-2.8L13.7 3.9a1.9 1.9 0 0 0-3.4 0Z" />
          <line x1="12" y1="9" x2="12" y2="13.2" />
          <circle cx="12" cy="16.5" r="0.9" fill="currentColor" stroke="none" />
        </svg>
      );
    case "trash":
      return (
        <svg {...baseProps(size)}>
          <polyline points="3.5 6.5 20.5 6.5" />
          <path d="M8.5 6.5V4.5a1.5 1.5 0 0 1 1.5-1.5h4a1.5 1.5 0 0 1 1.5 1.5v2" />
          <path d="M6.5 6.5l.8 12.2A1.8 1.8 0 0 0 9.1 20.5h5.8a1.8 1.8 0 0 0 1.8-1.8l.8-12.2" />
        </svg>
      );
    case "sub":
      return <ActionIcon name="sub" size={size} />;
    default:
      return null;
  }
};
