import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import DialogBanner from "./DialogBanner";
import type {
  MutationResult,
  WorktreeBatchOutcome,
  WorktreeBatchPlan,
} from "./types";
import { emitOperation, nextOperationId } from "./operations";

export type RestorePlan = {
  token: string;
  path: string;
  diff: string;
  currentContent: string;
  targetContent: string;
  isRedo: boolean;
  backupId: string;
  untracked?: boolean;
  deleted?: boolean;
};

export type RestoreOutcome = {
  result: MutationResult;
  backup: string;
  isRedo: boolean;
  message: string;
};

const messageOf = (error: unknown) =>
  typeof error === "object" && error && "message" in error
    ? String(error.message)
    : "No se pudo completar la operación. Actualiza antes de continuar.";

function navigateContent(event: KeyboardEvent<HTMLPreElement>) {
  if (event.altKey || event.shiftKey) return;
  const start =
    event.key === "Home" || (event.metaKey && event.key === "ArrowUp");
  const end =
    event.key === "End" || (event.metaKey && event.key === "ArrowDown");
  if (!start && !end) return;
  event.preventDefault();
  event.currentTarget.scrollTop = start ? 0 : event.currentTarget.scrollHeight;
}

export default function RestoreDialog({
  repoId,
  path,
  paths,
  isRedo,
  onClose,
  onLock,
  onRestored,
  onBatchRestored,
}: {
  repoId: string;
  path: string;
  paths?: string[];
  isRedo: boolean;
  onClose: () => void;
  onLock: (busy: boolean) => void;
  onRestored: (result: MutationResult) => Promise<void>;
  onBatchRestored?: (outcome: WorktreeBatchOutcome) => Promise<void>;
}) {
  const isBatch = !isRedo && Array.isArray(paths) && paths.length > 0;
  const dialog = useRef<HTMLDialogElement>(null);
  const flight = useRef(false);
  const request = useRef(0);
  const [plan, setPlan] = useState<RestorePlan | null>(null);
  const [batchPlan, setBatchPlan] = useState<WorktreeBatchPlan | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load() {
    const sequence = ++request.current;
    setLoading(true);
    setError("");
    setPlan(null);
    setBatchPlan(null);
    setConfirmed(false);
    try {
      if (isBatch && paths) {
        const bp = await invoke<WorktreeBatchPlan>(
          "preview_worktree_restore_batch",
          {
            id: repoId,
            paths,
          },
        );
        if (sequence === request.current) {
          setBatchPlan(bp);
        }
      } else {
        const p = await invoke<RestorePlan>("preview_worktree_restore", {
          id: repoId,
          path,
          isRedo,
        });
        if (sequence === request.current) {
          setPlan(p);
        }
      }
    } catch (err) {
      if (sequence === request.current) {
        setError(messageOf(err));
      }
    } finally {
      if (sequence === request.current) {
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    const el = dialog.current;
    const previous = document.activeElement;
    el?.showModal();
    void load();
    return () => {
      request.current++;
      el?.close();
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus();
      }
    };
  }, [repoId, path, isRedo, isBatch, paths?.join("\0")]);

  function close() {
    if (flight.current) return;
    request.current++;
    dialog.current?.close();
    onClose();
  }

  async function handleConfirm() {
    if ((!plan && !batchPlan) || !confirmed || flight.current || busy) return;
    flight.current = true;
    setBusy(true);
    onLock(true);
    setError("");
    const opId = nextOperationId();
    emitOperation({
      id: opId,
      repoId,
      operation: isRedo ? "stage" : "unstage",
      status: "progress",
      title: isRedo
        ? "Rehaciendo cambios"
        : isBatch
          ? "Deshaciendo cambios seleccionados"
          : "Restaurando archivo",
      message: isRedo
        ? "Aplicando respaldo al archivo de trabajo…"
        : "Guardando copia de seguridad y restaurando árbol de trabajo…",
    });

    try {
      if (isBatch && batchPlan) {
        const outcome = await invoke<WorktreeBatchOutcome>(
          "confirm_worktree_restore_batch",
          {
            id: repoId,
            token: batchPlan.token,
          },
        );
        setNotice(outcome.message);
        emitOperation({
          id: opId,
          repoId,
          operation: "unstage",
          status: "confirmed",
          title: "Cambios deshechos",
          message: outcome.message,
        });
        if (onBatchRestored) await onBatchRestored(outcome);
        else await onRestored(outcome.result);
      } else if (plan) {
        const outcome = await invoke<RestoreOutcome>(
          "confirm_worktree_restore",
          {
            id: repoId,
            token: plan.token,
          },
        );
        setNotice(outcome.message);
        emitOperation({
          id: opId,
          repoId,
          operation: isRedo ? "stage" : "unstage",
          status: "confirmed",
          title: isRedo
            ? "Cambios rehechos"
            : plan.untracked
              ? "Archivo nuevo descartado"
              : "Archivo restaurado",
          message: outcome.message,
        });
        await onRestored(outcome.result);
      }
      flight.current = false;
      close();
    } catch (err) {
      const msg = messageOf(err);
      setError(msg);
      emitOperation({
        id: opId,
        repoId,
        operation: isRedo ? "stage" : "unstage",
        status: "error",
        title: isRedo ? "Error al rehacer" : "Error al deshacer cambios",
        message: msg,
      });
    } finally {
      flight.current = false;
      setBusy(false);
      onLock(false);
    }
  }

  const readyPlan = isBatch ? batchPlan : plan;
  const isUntrackedSingle = !isBatch && !!plan?.untracked;

  return (
    <dialog
      ref={dialog}
      className="operation-dialog dialog-md restore-file-dialog"
      aria-label={
        isRedo
          ? "Rehacer cambios de archivo"
          : isBatch
            ? "Deshacer cambios seleccionados"
            : "Restaurar archivo de trabajo"
      }
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === dialog.current && !busy) close();
      }}
    >
      <header className="dialog-header">
        <div>
          <span className="dialog-eyebrow">SEGURIDAD DE ARCHIVOS</span>
          <h2>
            {isRedo
              ? "Rehacer cambios respaldados"
              : isBatch
                ? "Deshacer cambios seleccionados"
                : isUntrackedSingle
                  ? "Descartar archivo nuevo"
                  : "Restaurar archivo de trabajo"}
          </h2>
        </div>
        <button
          type="button"
          className="modal-close"
          aria-label="Cerrar diálogo de restauración"
          disabled={busy}
          onClick={close}
        >
          ×
        </button>
      </header>

      <div className="dialog-body">
        {!isBatch ? (
          <p className="dialog-description">
            Archivo: <code>{path}</code>
          </p>
        ) : (
          <p className="dialog-description">
            Archivos seleccionados:{" "}
            <strong>{paths?.length ?? batchPlan?.items.length ?? 0}</strong>
          </p>
        )}
        <p>
          {isRedo
            ? "Se aplicará la última copia de seguridad al archivo de trabajo."
            : isBatch
              ? "Se restaurarán los archivos modificados al índice y se descartarán los archivos sin seguimiento, creando una copia de seguridad individual para poder rehacer cada archivo."
              : isUntrackedSingle
                ? "Se eliminará este archivo sin seguimiento del árbol de trabajo. Se guardará una copia de seguridad en .git/ravengit-restore para poder recuperarlo."
                : "Se sustituirán las modificaciones de este archivo por la versión del índice. Se creará una copia de seguridad para que puedas rehacer los cambios."}
        </p>

        {loading && (
          <p role="status">Calculando vista previa de restauración…</p>
        )}

        {error && (
          <DialogBanner
            variant="error"
            onDismiss={() => setError("")}
            dismissLabel="Cerrar error"
          >
            {error}
          </DialogBanner>
        )}

        {notice && (
          <DialogBanner
            variant="success"
            onDismiss={() => setNotice("")}
            dismissLabel="Cerrar aviso"
          >
            {notice}
          </DialogBanner>
        )}

        {isBatch && batchPlan && (
          <div className="restore-review">
            <ul className="restore-batch-list">
              {batchPlan.items.map((item) => (
                <li key={item.path}>
                  <code>{item.path}</code>
                  <small>{item.summary}</small>
                </li>
              ))}
            </ul>
            <label
              className="dialog-checkbox-card"
              style={{ marginTop: "1rem" }}
            >
              <input
                type="checkbox"
                id="confirm-restore"
                checked={confirmed}
                disabled={busy}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              <span>
                Confirmo deshacer los cambios de {batchPlan.items.length}{" "}
                {batchPlan.items.length === 1 ? "archivo" : "archivos"} con
                respaldo
              </span>
            </label>
          </div>
        )}

        {!isBatch && plan && (
          <div className="restore-review">
            <p id="restore-diff-help">
              Revisión de diferencias que se aplicarán (Inicio/Fin para
              desplazarse):
            </p>
            <pre
              className="diff-view"
              tabIndex={0}
              aria-describedby="restore-diff-help"
              onKeyDown={navigateContent}
              style={{
                maxHeight: "240px",
                overflow: "auto",
                whiteSpace: "pre-wrap",
              }}
            >
              {plan.diff || "Sin diferencias textuales calculables."}
            </pre>

            <div className="checkbox-row" style={{ marginTop: "1rem" }}>
              <label className="dialog-checkbox-card">
                <input
                  type="checkbox"
                  id="confirm-restore"
                  checked={confirmed}
                  disabled={busy}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />{" "}
                {isRedo
                  ? "Confirmo rehacer los cambios respaldados"
                  : isUntrackedSingle
                    ? "Confirmo descartar el archivo nuevo con respaldo"
                    : "Confirmo restaurar los bytes revisados con respaldo"}
              </label>
            </div>
          </div>
        )}
      </div>

      <footer className="dialog-footer">
        <button className="button" disabled={busy} onClick={close}>
          Cancelar
        </button>
        <button
          className="button primary"
          disabled={!readyPlan || !confirmed || busy || loading}
          onClick={() => void handleConfirm()}
        >
          {busy
            ? "Procesando…"
            : isRedo
              ? "Confirmar rehacer"
              : isBatch
                ? "Confirmar deshacer selección"
                : isUntrackedSingle
                  ? "Confirmar descarte"
                  : "Confirmar restauración"}
        </button>
      </footer>
    </dialog>
  );
}
