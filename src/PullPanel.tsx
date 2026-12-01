import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ReloadIcon } from "@radix-ui/react-icons";
import DialogBanner from "./DialogBanner";
import type {
  BranchOutcome,
  PullOptions,
  PullPreview,
  PullStashOutcome,
} from "./types";
import { emitOperation, nextOperationId } from "./operations";

type Props = {
  active: boolean;
  repoId: string;
  onLock: (value: boolean) => void;
  onUpdated: () => Promise<boolean>;
  onBranches: () => void;
  onChanges?: () => void;
  onStash?: () => void;
};
const message = (error: unknown) =>
  typeof error === "object" && error && "message" in error
    ? String(error.message)
    : String(error);

function formatPendingSummary(
  total: number,
  tracked: number,
  untracked: number,
): string {
  if (total <= 0) return "";
  const parts: string[] = [];
  if (tracked > 0) {
    parts.push(`${tracked} con seguimiento`);
  }
  if (untracked > 0) {
    parts.push(`${untracked} sin seguimiento`);
  }
  const suffix = parts.length > 0 ? ` (${parts.join(" · ")})` : "";
  return `Tienes ${total} ${total === 1 ? "cambio pendiente" : "cambios pendientes"}${suffix}.`;
}

export default function PullPanel({
  active,
  repoId,
  onLock,
  onUpdated,
  onBranches,
  onChanges,
  onStash,
}: Props) {
  const [state, setState] = useState<PullOptions | null>(null);
  const [review, setReview] = useState<PullPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [warningBanner, setWarningBanner] = useState("");
  const [activeActionLabel, setActiveActionLabel] = useState("");
  const [includeTagsOnFetch, setIncludeTagsOnFetch] = useState(false);
  const [includeUntrackedInStash, setIncludeUntrackedInStash] = useState(true);
  const request = useRef(0);
  const flight = useRef(false);

  const pendingChanges = state?.pendingChanges ?? 0;
  const trackedChanges = state?.trackedChanges ?? 0;
  const untrackedChanges = state?.untrackedChanges ?? 0;
  const hasPendingChanges =
    pendingChanges > 0 || !!state?.integrationRestriction;
  const canFetch = !!state?.trusted && !state.restriction && !busy && !loading;
  const canDirectIntegrate = canFetch && !hasPendingChanges;
  const canGuidedStashPull =
    canFetch &&
    hasPendingChanges &&
    (state?.canStashAndPull ?? true) &&
    (includeUntrackedInStash || untrackedChanges === 0);

  async function reload(clearReview = true) {
    if (clearReview) setReview(null);
    const sequence = ++request.current;
    setLoading(true);
    setState(null);
    try {
      const next = await invoke<PullOptions>("read_pull_options", {
        id: repoId,
      });
      if (sequence === request.current) setState(next);
    } catch (error) {
      if (sequence === request.current) {
        setError(message(error));
        setReview(null);
      }
    } finally {
      if (sequence === request.current) setLoading(false);
    }
  }
  useEffect(() => {
    if (active) {
      setError("");
      setNotice("");
      setWarningBanner("");
      void reload();
    }
    return () => {
      request.current++;
    };
  }, [active, repoId]);

  async function perform(
    kind: "authorize" | "preview" | "integrate" | "stashIntegrate",
  ) {
    if (
      flight.current ||
      loading ||
      !state ||
      (kind === "preview" && !canFetch) ||
      (kind === "integrate" && (!canDirectIntegrate || !review)) ||
      (kind === "stashIntegrate" && (!canGuidedStashPull || !review))
    )
      return;
    flight.current = true;
    const operationId = nextOperationId();
    const operation =
      kind === "preview"
        ? "fetch"
        : kind === "integrate" || kind === "stashIntegrate"
          ? "pull"
          : "trust";
    const destination =
      kind === "preview"
        ? `${state.remote ?? "remoto"}/${state.remoteBranch ?? "upstream"}`
        : kind === "integrate" || kind === "stashIntegrate"
          ? (state.branch ?? "Rama actual")
          : "Confianza local";
    setBusy(true);
    onLock(true);
    setError("");
    setNotice("");
    setWarningBanner("");
    setActiveActionLabel(
      kind === "preview"
        ? "Ejecutando Fetch en el remoto…"
        : kind === "stashIntegrate"
          ? "Guardando en Stash, integrando Pull y restaurando cambios…"
          : kind === "integrate"
            ? "Integrando Pull con merge…"
            : "Autorizando repositorio…",
    );
    const activeReview = review;
    setReview(null);
    emitOperation({
      id: operationId,
      repoId,
      operation,
      status: "progress",
      title:
        kind === "preview"
          ? "Fetch en curso"
          : kind === "stashIntegrate"
            ? "Stash + Pull en curso"
            : kind === "integrate"
              ? "Integrando Pull"
              : "Autorizando repositorio",
      destination,
      message:
        kind === "stashIntegrate"
          ? "Guardando cambios en Stash, integrando commits y restaurando tu trabajo…"
          : kind === "integrate"
            ? "Integrando mediante merge explícito…"
            : kind === "preview"
              ? "Contactando al remoto para actualizar la referencia de seguimiento…"
              : "Aplicando la operación revisada…",
    });
    try {
      let resultMessage =
        "Repositorio autorizado para operaciones locales y de red.";
      let resultWarning = "";
      if (kind === "authorize")
        await invoke("authorize_repository", { id: repoId });
      else if (kind === "preview") {
        const next = await invoke<PullPreview>("preview_pull", {
          id: repoId,
          token: state.token,
          ...(includeTagsOnFetch ? { includeTags: true } : {}),
        });
        setReview(next);
        resultMessage =
          "Fetch completado. No se han integrado cambios: revisa los commits y confirma el merge por separado.";
        resultWarning = next.tagsWarning ?? "";
        setNotice([resultMessage, resultWarning].filter(Boolean).join(" "));
      } else if (kind === "integrate") {
        const result = await invoke<BranchOutcome>("integrate_pull", {
          id: repoId,
          previewToken: activeReview!.token,
        });
        resultMessage = result.message;
        resultWarning = result.warning ?? "";
        setNotice([resultMessage, resultWarning].filter(Boolean).join(" "));
      } else {
        const result = await invoke<PullStashOutcome>(
          "integrate_pull_with_stash",
          {
            id: repoId,
            previewToken: activeReview!.token,
            includeUntracked: includeUntrackedInStash,
          },
        );
        resultMessage = result.message;
        resultWarning = result.warning ?? "";
        setNotice(resultMessage);
        if (resultWarning) {
          setWarningBanner(resultWarning);
        }
      }
      if (kind !== "authorize" && !(await onUpdated())) {
        resultWarning = [
          resultWarning,
          "No se pudo actualizar el historial. Actualiza la vista sin repetir la operación.",
        ]
          .filter(Boolean)
          .join(" ");
        setNotice(
          (previous) =>
            `${previous} No se pudo actualizar el historial. No repitas la operación para refrescarlo.`,
        );
      }
      emitOperation({
        id: operationId,
        repoId,
        operation,
        status: resultWarning ? "warning" : "confirmed",
        title:
          kind === "preview"
            ? "Fetch completado"
            : kind === "stashIntegrate"
              ? resultWarning
                ? "Pull integrado con seguimiento pendiente"
                : "Stash + Pull completado"
              : kind === "integrate"
                ? "Pull integrado"
                : "Repositorio autorizado",
        destination,
        message: resultMessage,
        warning: resultWarning || undefined,
      });
    } catch (error) {
      setReview(null);
      const text = message(error);
      setError(text);
      emitOperation({
        id: operationId,
        repoId,
        operation,
        status: "error",
        title:
          kind === "preview"
            ? "Fetch no completado"
            : kind === "integrate" || kind === "stashIntegrate"
              ? "Pull no integrado"
              : "Autorización no completada",
        destination,
        message: text,
      });
      if (kind !== "authorize") await onUpdated();
    } finally {
      await reload(kind !== "preview");
      flight.current = false;
      setBusy(false);
      setActiveActionLabel("");
      onLock(false);
    }
  }
  return (
    <>
      <section
        id="pull-content"
        tabIndex={-1}
        hidden={!active}
        className="history-panel remote-panel"
        aria-label="Pull seguro"
      >
        <div className="panel-heading">
          <div>
            <h1>Pull seguro</h1>
            <p>Fetch y merge son pasos separados</p>
          </div>
          <button
            className="button"
            disabled={busy || loading}
            onClick={() => {
              setError("");
              setWarningBanner("");
              void reload();
            }}
          >
            Actualizar Pull
          </button>
        </div>
        <div className="remote-body">
          {error && (
            <DialogBanner
              variant="error"
              onDismiss={() => setError("")}
              dismissLabel="Cerrar error"
            >
              {error}
            </DialogBanner>
          )}
          {warningBanner && (
            <DialogBanner
              variant="warning"
              role="alert"
              actions={
                <>
                  {onChanges && (
                    <button
                      type="button"
                      className="button"
                      disabled={busy || loading}
                      onClick={onChanges}
                    >
                      Ir a Cambios
                    </button>
                  )}
                  {onStash && (
                    <button
                      type="button"
                      className="button"
                      disabled={busy || loading}
                      onClick={onStash}
                    >
                      Abrir Stash…
                    </button>
                  )}
                  <button
                    type="button"
                    className="button"
                    disabled={busy || loading}
                    onClick={onBranches}
                  >
                    Ir a Ramas
                  </button>
                </>
              }
            >
              {warningBanner}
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
          {busy && activeActionLabel && (
            <div className="banner notice inline-busy-banner" role="status">
              <ReloadIcon className="spin-icon" aria-hidden="true" />
              <span>{activeActionLabel}</span>
            </div>
          )}
          {loading && <p role="status">Leyendo el seguimiento local…</p>}
          {state && !state.trusted && (
            <section className="trust-panel">
              <h2>Autorizar este repositorio</h2>
              <p>
                Git puede ejecutar filtros y hooks configurados. Autoriza sólo
                repositorios y configuración de confianza. Se recordará en este
                equipo y podrás revocarlo desde Cambios; la autorización se
                comparte con Remotos y Ramas.
              </p>
              <button
                className="button primary"
                disabled={busy || loading}
                onClick={() => void perform("authorize")}
              >
                Autorizar operaciones
              </button>
            </section>
          )}
          {state?.trusted && (
            <section className="remote-form">
              <h2>Destino y upstream</h2>
              <p>
                Rama local: <strong>{state.branch ?? "HEAD separado"}</strong>
              </p>
              <p>
                Remoto: <strong>{state.remote ?? "Sin configurar"}</strong>
              </p>
              <p>
                Rama remota:{" "}
                <strong>{state.remoteBranch ?? "Sin configurar"}</strong>
              </p>
              <p>{state.url}</p>
              {state.restriction && (
                <DialogBanner variant="warning" role="alert">
                  {state.restriction}
                </DialogBanner>
              )}
              {!state.restriction && hasPendingChanges && (
                <div
                  className="banner warning pull-pending-banner"
                  role="status"
                >
                  <div>
                    <strong>
                      {formatPendingSummary(
                        pendingChanges,
                        trackedChanges,
                        untrackedChanges,
                      ) || state.integrationRestriction}
                    </strong>{" "}
                    <span>
                      Puedes ejecutar{" "}
                      <strong>Confirmar Fetch y revisar Pull</strong> sin perder
                      tus cambios locales. Después podrás usar Stash guiado o ir
                      a Cambios antes de integrar.
                    </span>
                  </div>
                  {(onChanges || onStash) && (
                    <div className="pull-quick-actions">
                      {onChanges && (
                        <button
                          type="button"
                          className="button"
                          disabled={busy || loading}
                          onClick={onChanges}
                        >
                          Ir a Cambios
                        </button>
                      )}
                      {onStash && (
                        <button
                          type="button"
                          className="button"
                          disabled={busy || loading}
                          onClick={onStash}
                        >
                          Abrir Stash…
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
              <p>
                Confirmar Fetch contacta este remoto y actualiza sólo la
                referencia vinculada. No cambia tus archivos, el índice, la rama
                activa ni FETCH_HEAD. No hace merge automáticamente.
              </p>
              <label className="push-checkbox">
                <input
                  type="checkbox"
                  checked={includeTagsOnFetch}
                  disabled={busy || loading}
                  onChange={(event) =>
                    setIncludeTagsOnFetch(event.target.checked)
                  }
                />{" "}
                Descargar también etiquetas remotas nuevas (sin sobrescribir
                locales)
              </label>
              <button
                className="button primary"
                disabled={!canFetch}
                onClick={() => void perform("preview")}
              >
                Confirmar Fetch y revisar Pull
              </button>
              <p>
                La integración utiliza merge explícito, nunca rebase ni una
                estrategia elegida silenciosamente desde la configuración de
                Pull.
              </p>
              <div className="pull-quick-actions">
                <button
                  className="button"
                  disabled={busy || loading}
                  onClick={onBranches}
                >
                  Gestionar merge en Ramas
                </button>
                {onChanges && (
                  <button
                    type="button"
                    className="button"
                    disabled={busy || loading}
                    onClick={onChanges}
                  >
                    Ir a Cambios
                  </button>
                )}
                {onStash && (
                  <button
                    type="button"
                    className="button"
                    disabled={busy || loading}
                    onClick={onStash}
                  >
                    Abrir Stash…
                  </button>
                )}
              </div>
            </section>
          )}
        </div>
      </section>
      <aside
        className="inspector remote-panel"
        hidden={!active}
        aria-label="Revisión de Pull"
      >
        <div className="panel-heading">
          <div>
            <h2>Revisar antes de integrar</h2>
            <p>Sin stash ni descarte implícito</p>
          </div>
        </div>
        <div className="remote-body">
          {!review ? (
            <p>
              Confirma Fetch para obtener una revisión actualizada. Abrir Pull
              no contacta al servidor.
            </p>
          ) : (
            <section className="remote-form">
              <p>
                Origen:{" "}
                <strong>
                  {review.remote}/{review.remoteBranch}
                </strong>{" "}
                · Destino: <strong>{review.merge.destination}</strong>
              </p>
              <p>
                <code>{review.merge.sourceHash.slice(0, 8)}</code> →{" "}
                <code>{review.merge.destinationHash.slice(0, 8)}</code>
              </p>
              <p>
                Fetch confirmado:{" "}
                {new Date(review.fetchedAt * 1000).toLocaleString()}. El
                servidor puede cambiar después; se integra únicamente este
                commit revisado, sin otra conexión al confirmar.
              </p>
              <p>
                {review.merge.relation === "upToDate"
                  ? "La rama local ya contiene estos commits."
                  : review.merge.relation === "fastForward"
                    ? "Avance directo (fast-forward) disponible."
                    : "Ramas divergentes: merge de dos padres, con posible resolución de conflictos."}
              </p>
              <p>
                {review.merge.incoming} commits entrantes · {review.merge.local}{" "}
                exclusivos de tu rama.
              </p>
              <ul aria-label="Commits entrantes de Pull">
                {review.merge.commits.map((commit) => (
                  <li key={commit.hash}>
                    <code>{commit.hash.slice(0, 8)}</code> {commit.subject}
                  </li>
                ))}
              </ul>
              {review.merge.truncated && (
                <p>Se muestran los primeros 100 commits entrantes.</p>
              )}
              {review.merge.relation === "upToDate" && hasPendingChanges && (
                <p className="pull-uptodate-note">
                  Tu rama ya está al día con el remoto; no hace falta guardar
                  cambios ni ejecutar merge.
                </p>
              )}
              {hasPendingChanges &&
                review.merge.relation !== "upToDate" &&
                !review.merge.shallow && (
                  <section
                    className="trust-panel pull-guided-stash-card"
                    aria-label="Integrar con Stash guiado"
                  >
                    <h3>Integrar con Stash guiado</h3>
                    <p>
                      Flujo explícito para integrar sin perder tu trabajo en
                      curso:
                    </p>
                    <ol className="pull-guided-steps">
                      <li>
                        Guarda tus cambios actuales en Stash con respaldo.
                      </li>
                      <li>
                        Integra los commits revisados con merge explícito.
                      </li>
                      <li>
                        Restaura tus cambios automáticamente si el merge
                        concluye sin conflictos pendientes.
                      </li>
                    </ol>
                    <label className="push-checkbox">
                      <input
                        type="checkbox"
                        checked={includeUntrackedInStash}
                        disabled={busy || loading}
                        onChange={(event) =>
                          setIncludeUntrackedInStash(event.target.checked)
                        }
                      />{" "}
                      Incluir archivos sin seguimiento
                    </label>
                    {!includeUntrackedInStash && untrackedChanges > 0 && (
                      <p className="pull-guided-warning" role="status">
                        Hay {untrackedChanges}{" "}
                        {untrackedChanges === 1
                          ? "archivo sin seguimiento"
                          : "archivos sin seguimiento"}{" "}
                        que bloquearán el merge si no los incluyes en Stash o
                        los revisas en Cambios.
                      </p>
                    )}
                    <div className="pull-quick-actions">
                      <button
                        type="button"
                        className="button primary"
                        disabled={!canGuidedStashPull}
                        onClick={() => void perform("stashIntegrate")}
                      >
                        Guardar en Stash, integrar Pull y restaurar
                      </button>
                      {onChanges && (
                        <button
                          type="button"
                          className="button"
                          disabled={busy || loading}
                          onClick={onChanges}
                        >
                          Ir a Cambios
                        </button>
                      )}
                      {onStash && (
                        <button
                          type="button"
                          className="button"
                          disabled={busy || loading}
                          onClick={onStash}
                        >
                          Abrir Stash…
                        </button>
                      )}
                    </div>
                  </section>
                )}
              <p>
                Fast-forward avanza directamente. Si hay divergencia, se detiene
                antes del commit: revisa, resuelve y continúa o aborta desde
                Ramas, incluso después de reiniciar.
              </p>
              <button
                className="button primary"
                disabled={
                  !canDirectIntegrate ||
                  review.merge.shallow ||
                  review.merge.relation === "upToDate"
                }
                onClick={() => void perform("integrate")}
              >
                Confirmar integración con merge
              </button>
            </section>
          )}
        </div>
      </aside>
    </>
  );
}
