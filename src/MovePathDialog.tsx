import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import DialogBanner from "./DialogBanner";
import type { PathMoveOutcome, PathMovePreview } from "./types";
import { emitOperation, nextOperationId } from "./operations";

const errorText = (reason: unknown) =>
  typeof reason === "object" && reason && "message" in reason
    ? String(reason.message)
    : "No se pudo mover la ruta seleccionada.";

export default function MovePathDialog({
  repoId,
  initialSource,
  onClose,
  onLock,
  onMoved,
}: {
  repoId: string;
  initialSource: string;
  onClose: () => void;
  onLock: (busy: boolean) => void;
  onMoved: (outcome: PathMoveOutcome) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const flight = useRef(false);
  const reqRef = useRef(0);
  const [source, setSource] = useState(initialSource);
  const [destination, setDestination] = useState(initialSource);
  const [preview, setPreview] = useState<PathMovePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const el = dialog.current;
    const prev = document.activeElement;
    el?.showModal?.();
    return () => {
      el?.close?.();
      if (prev instanceof HTMLElement && prev.isConnected) prev.focus();
    };
  }, []);

  useEffect(() => {
    const seq = ++reqRef.current;
    const src = source.trim();
    const dst = destination.trim();
    if (!src || !dst || src === dst) {
      setPreview(null);
      setError("");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    void invoke<PathMovePreview>("preview_move_repo_path", {
      id: repoId,
      source: src,
      destination: dst,
    })
      .then((res) => {
        if (seq === reqRef.current) setPreview(res);
      })
      .catch((reason) => {
        if (seq === reqRef.current) {
          setPreview(null);
          setError(errorText(reason));
        }
      })
      .finally(() => {
        if (seq === reqRef.current) setLoading(false);
      });
  }, [repoId, source, destination]);

  function close() {
    if (flight.current) return;
    dialog.current?.close?.();
    onClose();
  }

  async function handleConfirm() {
    if (!preview || flight.current || busy) return;
    flight.current = true;
    setBusy(true);
    onLock(true);
    setError("");
    const opId = nextOperationId();
    emitOperation({
      id: opId,
      repoId,
      operation: "stage",
      status: "progress",
      title: "Moviendo ubicación en el repositorio",
      destination: preview.destination,
      message: `${preview.source} → ${preview.destination}`,
    });
    try {
      const outcome = await invoke<PathMoveOutcome>("move_repo_path", {
        id: repoId,
        source: preview.source,
        destination: preview.destination,
      });
      emitOperation({
        id: opId,
        repoId,
        operation: "stage",
        status: "confirmed",
        title: "Ubicación actualizada",
        destination: outcome.destination,
        message: outcome.message,
      });
      await onMoved(outcome);
      flight.current = false;
      close();
    } catch (reason) {
      const msg = errorText(reason);
      setError(msg);
      emitOperation({
        id: opId,
        repoId,
        operation: "stage",
        status: "error",
        title: "No se pudo mover la ubicación",
        message: msg,
      });
    } finally {
      flight.current = false;
      setBusy(false);
      onLock(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="operation-dialog dialog-sm"
      aria-labelledby="move-path-title"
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
          <span className="dialog-eyebrow">ÁRBOL DE TRABAJO</span>
          <h2 id="move-path-title">Mover o renombrar ubicación</h2>
          <p className="dialog-subtitle">
            Reubica un archivo o carpeta dentro del repositorio usando{" "}
            <code>git mv</code> si está rastreado.
          </p>
        </div>
        <button
          type="button"
          className="modal-close"
          aria-label="Cerrar diálogo de traslado"
          disabled={busy}
          onClick={close}
        >
          ×
        </button>
      </header>

      <div className="dialog-body">
        <label>
          Ruta actual (relativa al repositorio)
          <input
            type="text"
            value={source}
            maxLength={1024}
            disabled={busy}
            onChange={(e) => setSource(e.target.value)}
          />
        </label>
        <label>
          Nueva ubicación o nombre
          <input
            type="text"
            autoFocus
            value={destination}
            maxLength={1024}
            disabled={busy}
            onChange={(e) => setDestination(e.target.value)}
          />
        </label>

        {loading && <p role="status">Validando destino…</p>}

        {error && (
          <DialogBanner
            variant="error"
            onDismiss={() => setError("")}
            dismissLabel="Cerrar error"
          >
            {error}
          </DialogBanner>
        )}

        {preview && !loading && (
          <DialogBanner variant="notice">
            <span>
              Se moverá{" "}
              <strong>
                {preview.isDir
                  ? `la carpeta (${preview.affectedCount} archivos)`
                  : "el archivo"}
              </strong>{" "}
              a <code>{preview.destination}</code>
              {preview.tracked ? " mediante git mv." : " en disco."}
              {preview.willCreateParents
                ? " Se crearán las carpetas intermedias."
                : ""}
            </span>
          </DialogBanner>
        )}
      </div>

      <footer className="dialog-footer">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={close}
        >
          Cancelar
        </button>
        <button
          type="button"
          className="button primary"
          disabled={!preview || busy || loading}
          onClick={() => void handleConfirm()}
        >
          {busy ? "Moviendo…" : "Mover ubicación"}
        </button>
      </footer>
    </dialog>
  );
}
