export type OperationKey =
  | "initialize"
  | "clone"
  | "stage"
  | "unstage"
  | "commit"
  | "amend"
  | "branch"
  | "remote"
  | "fetch"
  | "pull"
  | "syncBase"
  | "push"
  | "tag"
  | "publishTag"
  | "stash"
  | "merge"
  | "rebase"
  | "replay"
  | "conflict"
  | "restoreConflict"
  | "trust"
  | "sshAccounts";

export type OperationStatus =
  "progress" | "confirmed" | "unchanged" | "warning" | "uncertain" | "error";

export type OperationReport = {
  id: string;
  repoId?: string;
  operation: OperationKey;
  status: OperationStatus;
  title: string;
  message: string;
  destination?: string;
  warning?: string;
};

export const operationEvent = "ravengit-operation-result";

export type ActivityState = {
  id: string;
  label: string;
  detail?: string;
  active: boolean;
};

export const activityEvent = "ravengit-activity-state";

export function nextOperationId() {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `operation-${Date.now()}-${Math.random().toString(16).slice(2)}`
  );
}

export function emitOperation(report: OperationReport) {
  window.dispatchEvent(
    new CustomEvent<OperationReport>(operationEvent, { detail: report }),
  );
}

export function emitActivity(state: ActivityState) {
  window.dispatchEvent(
    new CustomEvent<ActivityState>(activityEvent, { detail: state }),
  );
}

export function formatElapsed(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe < 60) return `${safe}s`;
  const minutes = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${minutes}m ${String(rem).padStart(2, "0")}s`;
}
