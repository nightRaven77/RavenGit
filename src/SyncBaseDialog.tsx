import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ReloadIcon } from "@radix-ui/react-icons";
import DialogBanner from "./DialogBanner";
import { emitOperation, nextOperationId } from "./operations";
import type {
  SyncBaseOptions,
  SyncBaseOutcome,
  SyncBasePreview,
} from "./types";

export interface SyncBaseDialogProps {
  repoId: string;
  onClose: () => void;
  onLock: (busy: boolean) => void;
  onUpdated: () => Promise<boolean>;
  onGoChanges?: () => void;
  onOpenStash?: () => void;
  onGoBranches?: () => void;
  onAuthorize?: () => void;
}

const errorMessage = (error: unknown) =>
  typeof error === "object" && error && "message" in error
    ? String(error.message)
    : String(error);

export default function SyncBaseDialog({
  repoId,
  onClose,
  onLock,
  onUpdated,
  onGoChanges,
  onOpenStash,
  onGoBranches,
  onAuthorize,
}: SyncBaseDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const requestRef = useRef(0);
  const flightRef = useRef(false);

  const [options, setOptions] = useState<SyncBaseOptions | null>(null);
  const [remote, setRemote] = useState("");
  const [baseBranch, setBaseBranch] = useState("");
  const [preview, setPreview] = useState<SyncBasePreview | null>(null);
  const [outcome, setOutcome] = useState<SyncBaseOutcome | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function loadOptions(keepSelection = false) {
    const sequence = ++requestRef.current;
    setLoading(true);
    setError("");
    if (!keepSelection) {
      setPreview(null);
      setOutcome(null);
    }
    try {
      const next = await invoke<SyncBaseOptions>("read_sync_base_options", {
        id: repoId,
      });
      if (sequence !== requestRef.current) return;
      setOptions(next);
      setRemote((prev) =>
        keepSelection && next.remotes.some((item) => item.name === prev)
          ? prev
          : (next.defaultRemote ?? next.remotes[0]?.name ?? ""),
      );
      setBaseBranch((prev) =>
        keepSelection && next.branches.includes(prev)
          ? prev
          : (next.defaultBaseBranch ?? next.branches[0] ?? ""),
      );
    } catch (reason) {
      if (sequence === requestRef.current) {
        setError(errorMessage(reason));
      }
    } finally {
      if (sequence === requestRef.current) {
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    const element = dialogRef.current;
    const previous = document.activeElement;
    element?.showModal?.();
    void loadOptions();
    return () => {
      requestRef.current++;
      element?.close?.();
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus();
      }
    };
  }, [repoId]);

  function handleClose() {
    if (flightRef.current) return;
    requestRef.current++;
    dialogRef.current?.close?.();
    onClose();
  }

  async function handleAuthorize() {
    if (flightRef.current || loading) return;
    if (onAuthorize) {
      handleClose();
      onAuthorize();
      return;
    }
    flightRef.current = true;
    setBusy(true);
    onLock(true);
    setError("");
    try {
      await invoke("authorize_repository", { id: repoId });
      await loadOptions();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      flightRef.current = false;
      setBusy(false);
      onLock(false);
    }
  }

  async function handlePreview() {
    if (
      flightRef.current ||
      loading ||
      !options?.trusted ||
      options.restriction ||
      !remote ||
      !baseBranch
    ) {
      return;
    }
    flightRef.current = true;
    const sequence = ++requestRef.current;
    setBusy(true);
    onLock(true);
    setError("");
    setNotice("");
    setOutcome(null);
    setPreview(null);
    try {
      const next = await invoke<SyncBasePreview>("preview_sync_base", {
        id: repoId,
        token: options.token,
        remote,
        baseBranch,
      });
      if (sequence === requestRef.current) {
        setPreview(next);
      }
    } catch (reason) {
      if (sequence === requestRef.current) {
        setError(errorMessage(reason));
      }
    } finally {
      flightRef.current = false;
      setBusy(false);
      onLock(false);
    }
  }

  async function handleConfirm() {
    if (
      flightRef.current ||
      loading ||
      !options?.trusted ||
      options.restriction ||
      options.integrationRestriction ||
      !preview?.canConfirm
    ) {
      return;
    }
    const reviewed = preview;
    const operationId = nextOperationId();
    const destination = reviewed.sameBranch
      ? `${reviewed.remote}/${reviewed.baseBranch} → ${reviewed.baseBranch}`
      : `${reviewed.remote}/${reviewed.baseBranch} → ${reviewed.baseBranch} → ${reviewed.currentBranch}`;
    flightRef.current = true;
    setBusy(true);
    onLock(true);
    setError("");
    setNotice("");
    emitOperation({
      id: operationId,
      repoId,
      operation: "syncBase",
      status: "progress",
      title: "Sincronizando rama base",
      destination,
      message: "Actualizando rama base e integrando cambios revisados…",
    });
    try {
      const result = await invoke<SyncBaseOutcome>("confirm_sync_base", {
        id: repoId,
        previewToken: reviewed.token,
      });
      setPreview(null);
      setOutcome(result);
      let warning = result.warning ?? "";
      if (!(await onUpdated())) {
        warning = [
          warning,
          "El historial no pudo actualizarse. Refresca sin repetir la sincronización.",
        ]
          .filter(Boolean)
          .join(" ");
      }
      const summary = [result.message, warning].filter(Boolean).join(" ");
      setNotice(summary);
      emitOperation({
        id: operationId,
        repoId,
        operation: "syncBase",
        status: warning || result.mergePending ? "warning" : "confirmed",
        title: result.mergePending
          ? "Merge iniciado con conflictos"
          : "Rama base sincronizada",
        destination,
        message: result.message,
        warning: warning || undefined,
      });
      await loadOptions(true);
    } catch (reason) {
      const text = errorMessage(reason);
      setError(text);
      emitOperation({
        id: operationId,
        repoId,
        operation: "syncBase",
        status: "error",
        title: "Sincronización no completada",
        destination,
        message: text,
      });
      await onUpdated();
    } finally {
      flightRef.current = false;
      setBusy(false);
      onLock(false);
    }
  }

  const canPreview =
    !!options?.trusted &&
    !options.restriction &&
    !!remote &&
    !!baseBranch &&
    !busy &&
    !loading;
  const canConfirm =
    !!options?.trusted &&
    !options.restriction &&
    !options.integrationRestriction &&
    !!preview?.canConfirm &&
    !busy &&
    !loading;

  const confirmLabel = !preview
    ? "Confirmar sincronización"
    : preview.sameBranch
      ? `Actualizar ${preview.baseBranch}`
      : preview.baseRelation === "fastForward" &&
          preview.merge.relation !== "upToDate"
        ? `Actualizar ${preview.baseBranch} e integrar en ${preview.currentBranch}`
        : preview.baseRelation === "fastForward"
          ? `Actualizar ${preview.baseBranch}`
          : `Integrar ${preview.baseBranch} en ${preview.currentBranch}`;

  return (
    <dialog
      ref={dialogRef}
      className="operation-dialog dialog-md sync-base-dialog"
      aria-labelledby="sync-base-title"
      onCancel={(event) => {
        event.preventDefault();
        handleClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) handleClose();
      }}
    >
      <header className="dialog-header">
        <div>
          <span className="dialog-eyebrow">FLUJO PR / RAMA BASE</span>
          <h2 id="sync-base-title">Sincronizar rama base</h2>
          <p className="dialog-subtitle">
            Actualiza tu rama base local sin cambiar de rama e intégrala en tu
            rama actual.
          </p>
        </div>
        <button
          type="button"
          className="modal-close"
          disabled={busy}
          onClick={handleClose}
          aria-label="Cerrar sincronización de rama base"
        >
          ×
        </button>
      </header>

      <div className="dialog-body sync-base-body">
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
            variant={outcome?.mergePending ? "warning" : "success"}
            onDismiss={() => setNotice("")}
            dismissLabel="Cerrar aviso"
          >
            <span>{notice}</span>
            {outcome?.mergePending && onGoBranches && (
              <button
                type="button"
                className="button"
                onClick={() => {
                  handleClose();
                  onGoBranches();
                }}
              >
                Ir a Ramas para revisar merge
              </button>
            )}
          </DialogBanner>
        )}

        {loading && (
          <p className="inline-busy-status" role="status">
            <ReloadIcon className="spin-icon" aria-hidden="true" />
            <span>Leyendo ramas y remotos locales…</span>
          </p>
        )}

        {options && !options.trusted && (
          <section className="trust-panel">
            <h3>Autorizar este repositorio</h3>
            <p>
              Para consultar remotos y actualizar ramas locales necesitas
              autorizar primero este repositorio.
            </p>
            <button
              type="button"
              className="button primary"
              disabled={busy || loading}
              onClick={() => void handleAuthorize()}
            >
              Autorizar repositorio
            </button>
          </section>
        )}

        {options?.trusted && (
          <>
            <p className="sync-base-current">
              Rama activa:{" "}
              <strong>{options.currentBranch ?? "HEAD separado"}</strong>
            </p>

            {options.restriction && (
              <DialogBanner variant="warning" role="alert">
                {options.restriction}
              </DialogBanner>
            )}

            {options.integrationRestriction && (
              <DialogBanner variant="warning" role="alert">
                <span>{options.integrationRestriction}</span>
                {(onGoChanges || onOpenStash) && (
                  <div className="sync-base-inline-links">
                    {onGoChanges && (
                      <button
                        type="button"
                        className="button"
                        onClick={() => {
                          handleClose();
                          onGoChanges();
                        }}
                      >
                        Ir a Cambios
                      </button>
                    )}
                    {onOpenStash && (
                      <button
                        type="button"
                        className="button"
                        onClick={() => {
                          handleClose();
                          onOpenStash();
                        }}
                      >
                        Abrir Stash
                      </button>
                    )}
                  </div>
                )}
              </DialogBanner>
            )}

            <div className="sync-base-selectors">
              <label>
                Remoto
                <select
                  aria-label="Remoto de origen"
                  value={remote}
                  disabled={busy || loading || options.remotes.length === 0}
                  onChange={(event) => {
                    setRemote(event.target.value);
                    setPreview(null);
                    setOutcome(null);
                    setError("");
                    setNotice("");
                  }}
                >
                  {options.remotes.map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                Rama base local
                <select
                  aria-label="Rama base local"
                  value={baseBranch}
                  disabled={busy || loading || options.branches.length === 0}
                  onChange={(event) => {
                    setBaseBranch(event.target.value);
                    setPreview(null);
                    setOutcome(null);
                    setError("");
                    setNotice("");
                  }}
                >
                  {options.branches.map((branchName) => (
                    <option key={branchName} value={branchName}>
                      {branchName}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="sync-base-actions">
              <button
                type="button"
                className="button"
                disabled={!canPreview}
                onClick={() => void handlePreview()}
              >
                {busy && !preview
                  ? "Consultando remoto…"
                  : "Consultar y revisar"}
              </button>
            </div>

            {preview && (
              <section
                className="sync-base-plan"
                aria-label="Resumen de sincronización de rama base"
              >
                <div className="sync-base-step">
                  <h3>
                    Paso 1 · Actualizar <code>{preview.baseBranch}</code> desde{" "}
                    <code>
                      {preview.remote}/{preview.baseBranch}
                    </code>
                  </h3>
                  <p>
                    <code>{preview.localBaseHash.slice(0, 8)}</code> →{" "}
                    <code>{preview.remoteBaseHash.slice(0, 8)}</code>
                  </p>
                  <p role="status">
                    {preview.baseRelation === "fastForward"
                      ? `Puede avanzar ${preview.baseIncoming} ${preview.baseIncoming === 1 ? "commit" : "commits"} por fast-forward${preview.sameBranch ? "." : " sin cambiar de rama."}`
                      : preview.baseRelation === "upToDate"
                        ? `Tu rama ${preview.baseBranch} local ya coincide con ${preview.remote}/${preview.baseBranch}.`
                        : preview.baseRelation === "ahead"
                          ? `Tu rama ${preview.baseBranch} local tiene ${preview.baseLocal} ${preview.baseLocal === 1 ? "commit" : "commits"} no publicados en ${preview.remote}/${preview.baseBranch}; no se sobreescribirá.`
                          : `Tu rama ${preview.baseBranch} local y ${preview.remote}/${preview.baseBranch} han divergido (${preview.baseLocal} locales, ${preview.baseIncoming} remotos). No se fuerza fast-forward.`}
                  </p>
                </div>

                {!preview.sameBranch && (
                  <div className="sync-base-step">
                    <h3>
                      Paso 2 · Integrar <code>{preview.baseBranch}</code> en{" "}
                      <code>{preview.currentBranch}</code>
                    </h3>
                    <p role="status">
                      {preview.merge.shallow
                        ? "Historial superficial: completa el historial antes de integrar."
                        : preview.merge.relation === "upToDate"
                          ? `Tu rama ${preview.currentBranch} ya contiene los cambios de ${preview.baseBranch}.`
                          : preview.merge.relation === "fastForward"
                            ? `Se integrarán ${preview.merge.incoming} commits mediante fast-forward.`
                            : `Las ramas han divergido (${preview.merge.incoming} entrantes · ${preview.merge.local} locales). El merge se detendrá antes del commit para revisar o resolver conflictos.`}
                    </p>
                    {preview.merge.commits.length > 0 && (
                      <ul
                        className="sync-base-commits"
                        aria-label="Commits entrantes desde la rama base"
                      >
                        {preview.merge.commits.map((commit) => (
                          <li key={commit.hash}>
                            <code>{commit.hash.slice(0, 8)}</code>{" "}
                            {commit.subject}
                          </li>
                        ))}
                      </ul>
                    )}
                    {preview.merge.truncated && (
                      <p>Se muestran los primeros 100 commits entrantes.</p>
                    )}
                  </div>
                )}

                <div className="sync-base-actions">
                  <button
                    type="button"
                    className="button primary"
                    disabled={!canConfirm}
                    onClick={() => void handleConfirm()}
                  >
                    {busy ? "Sincronizando…" : confirmLabel}
                  </button>
                </div>
              </section>
            )}
          </>
        )}
      </div>

      <footer className="dialog-footer">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={handleClose}
        >
          Cerrar
        </button>
      </footer>
    </dialog>
  );
}
