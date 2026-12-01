import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import {
  CheckCircledIcon,
  ExclamationTriangleIcon,
  ReloadIcon,
} from "@radix-ui/react-icons";
export type OperationResult = {
  id: string;
  status:
    "progress" | "confirmed" | "unchanged" | "warning" | "uncertain" | "error";
  title: string;
  repository: string;
  path: string;
  destination: string;
  message: string;
  warning?: string;
};
export type OperationNoticeAction = {
  label: string;
  onAction: () => void;
};

function useAutoHideTimer(
  durationMs: number | null,
  resetKey: string,
  onClose: () => void,
) {
  const [paused, setPaused] = useState(false);
  const remainingRef = useRef<number>(durationMs ?? 0);
  const startedAtRef = useRef<number>(0);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    remainingRef.current = durationMs ?? 0;
    startedAtRef.current = Date.now();
    setPaused(false);
  }, [resetKey, durationMs]);

  useEffect(() => {
    if (!durationMs || paused) return;
    const wait = Math.max(0, remainingRef.current);
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => {
      onCloseRef.current();
    }, wait);
    return () => {
      window.clearTimeout(timer);
      const elapsed = Date.now() - startedAtRef.current;
      remainingRef.current = Math.max(0, remainingRef.current - elapsed);
    };
  }, [durationMs, paused, resetKey]);

  const hoverAndFocusHandlers = durationMs
    ? {
        onMouseEnter: () => setPaused(true),
        onMouseLeave: () => setPaused(false),
        onFocus: () => setPaused(true),
        onBlur: (event: React.FocusEvent<HTMLElement>) => {
          if (
            !event.currentTarget.contains(event.relatedTarget as Node | null)
          ) {
            setPaused(false);
          }
        },
      }
    : {};

  return { paused, hoverAndFocusHandlers };
}

export function AutoHideBanner({
  message,
  autoHideMs = null,
  onClose,
  className = "banner notice",
  closeLabel = "Cerrar aviso",
  bannerRef,
  tabIndex,
  children,
}: {
  message: string;
  autoHideMs?: number | null;
  onClose: () => void;
  className?: string;
  closeLabel?: string;
  bannerRef?: Ref<HTMLDivElement>;
  tabIndex?: number;
  children?: ReactNode;
}) {
  const effectiveMs =
    typeof autoHideMs === "number" && autoHideMs > 0 ? autoHideMs : null;
  const { paused, hoverAndFocusHandlers } = useAutoHideTimer(
    effectiveMs,
    message,
    onClose,
  );
  return (
    <div
      ref={bannerRef}
      tabIndex={tabIndex}
      className={`${className}${effectiveMs ? " auto-hiding" : ""}${paused ? " paused" : ""}`}
      role="status"
      aria-atomic="true"
      style={
        effectiveMs
          ? ({ "--notice-duration": `${effectiveMs}ms` } as CSSProperties)
          : undefined
      }
      {...hoverAndFocusHandlers}
    >
      <span>{message}</span>
      {children}
      <button
        type="button"
        className="operation-notice-close"
        onClick={onClose}
        aria-label={closeLabel}
      >
        ×
      </button>
      {effectiveMs && (
        <span className="operation-notice-progress" aria-hidden="true" />
      )}
    </div>
  );
}

export default function OperationNotice({
  result,
  onClose,
  autoHideMs = null,
  action,
}: {
  result: OperationResult;
  onClose: () => void;
  autoHideMs?: number | null;
  action?: OperationNoticeAction;
}) {
  const important =
    result.status === "warning" ||
    result.status === "uncertain" ||
    result.status === "error";
  const transient =
    result.status === "confirmed" || result.status === "unchanged";
  const effectiveAutoHideMs =
    transient && typeof autoHideMs === "number" && autoHideMs > 0
      ? autoHideMs
      : null;

  const { paused, hoverAndFocusHandlers } = useAutoHideTimer(
    effectiveAutoHideMs,
    `${result.id}:${result.status}`,
    onClose,
  );

  const Icon =
    result.status === "progress"
      ? ReloadIcon
      : important
        ? ExclamationTriangleIcon
        : CheckCircledIcon;
  return (
    <div
      className={`banner operation-notice ${result.status === "error" ? "error" : important ? "warning" : "notice"}${effectiveAutoHideMs ? " auto-hiding" : ""}${paused ? " paused" : ""}`}
      role={important ? "alert" : "status"}
      aria-atomic="true"
      style={
        effectiveAutoHideMs
          ? ({
              "--notice-duration": `${effectiveAutoHideMs}ms`,
            } as CSSProperties)
          : undefined
      }
      {...hoverAndFocusHandlers}
    >
      <Icon aria-hidden="true" />
      <div className="operation-notice-body">
        <strong>{result.title}</strong>
        <p title={result.path}>
          {result.repository} · {result.destination}
        </p>
        {result.path && <p>{result.path}</p>}
        <p>{result.message}</p>
        {result.warning && <p>{result.warning}</p>}
        {action && result.status !== "progress" && (
          <div className="operation-notice-actions">
            <button
              type="button"
              className="button operation-notice-action"
              onClick={action.onAction}
            >
              {action.label}
            </button>
          </div>
        )}
      </div>
      {result.status !== "progress" && (
        <button
          type="button"
          className="operation-notice-close"
          onClick={onClose}
          aria-label="Cerrar resultado de operación"
        >
          ×
        </button>
      )}
      {effectiveAutoHideMs && (
        <span className="operation-notice-progress" aria-hidden="true" />
      )}
    </div>
  );
}
