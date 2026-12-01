import { useEffect, useRef, type ReactNode, type Ref } from "react";
import {
  CheckCircledIcon,
  ExclamationTriangleIcon,
  InfoCircledIcon,
} from "@radix-ui/react-icons";

export type BannerVariant = "error" | "warning" | "notice" | "success";

export interface DialogBannerProps {
  variant: BannerVariant;
  children: ReactNode;
  role?: "alert" | "status";
  className?: string;
  autoScroll?: boolean;
  onDismiss?: () => void;
  dismissLabel?: string;
  actions?: ReactNode;
  ariaLabel?: string;
  bannerRef?: Ref<HTMLDivElement>;
  tabIndex?: number;
}

export default function DialogBanner({
  variant,
  children,
  role,
  className,
  autoScroll = variant === "error",
  onDismiss,
  dismissLabel = "Cerrar aviso",
  actions,
  ariaLabel,
  bannerRef: externalRef,
  tabIndex,
}: DialogBannerProps) {
  const bannerRef = useRef<HTMLDivElement | null>(null);
  const resolvedRole = role ?? (variant === "error" ? "alert" : "status");

  function assignRef(node: HTMLDivElement | null) {
    bannerRef.current = node;
    if (typeof externalRef === "function") {
      externalRef(node);
    } else if (externalRef && typeof externalRef === "object") {
      (externalRef as { current: HTMLDivElement | null }).current = node;
    }
  }

  useEffect(() => {
    if (!autoScroll) return;
    bannerRef.current?.scrollIntoView?.({
      block: "nearest",
      behavior: "smooth",
    });
  }, [autoScroll, children]);

  const Icon =
    variant === "error" || variant === "warning"
      ? ExclamationTriangleIcon
      : variant === "success"
        ? CheckCircledIcon
        : InfoCircledIcon;

  return (
    <div
      ref={assignRef}
      tabIndex={tabIndex}
      className={`banner ${variant}${className ? ` ${className}` : ""}`}
      role={resolvedRole}
      aria-label={ariaLabel}
    >
      <Icon aria-hidden="true" />
      <div className="banner-content">
        <div className="banner-message">{children}</div>
        {actions && <div className="banner-actions">{actions}</div>}
      </div>
      {onDismiss && (
        <button
          type="button"
          className="banner-close"
          onClick={onDismiss}
          aria-label={dismissLabel}
        >
          ×
        </button>
      )}
    </div>
  );
}
