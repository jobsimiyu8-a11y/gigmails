import React from "react";
import { BRAND_LOGO_URL } from "../shared/gigmailsData";

export type BrandLogoVariant = "compact" | "hero" | "detail";

interface BrandLogoProps {
  variant?: BrandLogoVariant;
  className?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({
  variant = "compact",
  className = "",
}) => {
  return (
    <span className={`brand-logo-wrap brand-logo-${variant} ${className}`.trim()}>
      <img
        src={BRAND_LOGO_URL}
        alt="GigMails — Find, Offer, Hire, Earn"
        className="brand-logo-img"
        decoding="async"
      />
    </span>
  );
};

export default BrandLogo;
