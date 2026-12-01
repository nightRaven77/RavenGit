import { useEffect, useState } from "react";
import { CommitIcon, ReloadIcon } from "@radix-ui/react-icons";
import { formatElapsed } from "./operations";
import type { Snapshot } from "./types";

export interface StatusActiveOperation {
  title: string;
  detail?: string;
  startedAt: number;
}

export interface StatusBarProps {
  repo: Snapshot | null;
  busy: boolean;
  loadingMore: boolean;
  writing: boolean;
  activeOperation?: StatusActiveOperation | null;
  preferencesRepo: string | null;
  preferenceSave: "pending" | "saved" | "failed";
  simpleMode?: boolean;
  onToggleSimpleMode?: () => void;
  onAuthorizeRepo: (repoId: string) => void;
  onRetrySavePreferences: () => void;
}

export default function StatusBar({
  repo,
  busy,
  loadingMore,
  writing,
  activeOperation = null,
  preferencesRepo,
  preferenceSave,
  simpleMode = false,
  onToggleSimpleMode,
  onAuthorizeRepo,
  onRetrySavePreferences,
}: StatusBarProps) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  useEffect(() => {
    if (!activeOperation) {
      setElapsedSeconds(0);
      return;
    }
    const update = () =>
      setElapsedSeconds(
        Math.max(
          0,
          Math.floor((Date.now() - activeOperation.startedAt) / 1000),
        ),
      );
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [activeOperation?.startedAt, activeOperation?.title]);

  const isRunning = busy || loadingMore || writing || !!activeOperation;
  const runningLabel =
    activeOperation?.title ??
    (writing
      ? "Operación Git en curso…"
      : loadingMore
        ? "Cargando historial…"
        : "Leyendo repositorio…");

  return (
    <footer className="statusbar">
      <span>
        <span className={`status-dot${isRunning ? " busy" : ""}`} />
        {busy || loadingMore
          ? "Leyendo repositorio…"
          : repo
            ? "Repositorio local conectado"
            : "Listo para abrir un repositorio"}
        {repo && repo.trusted === false && (
          <button
            type="button"
            className="status-trust-btn"
            disabled={writing || busy}
            onClick={() => onAuthorizeRepo(repo.id)}
          >
            Solo lectura · Autorizar…
          </button>
        )}
      </span>
      <span>
        {isRunning ? (
          <span
            className="status-active-pill"
            role="status"
            aria-live="polite"
            title={activeOperation?.detail || runningLabel}
          >
            <ReloadIcon className="spin-icon" aria-hidden="true" />
            <span>{runningLabel}</span>
            {activeOperation && elapsedSeconds >= 2 && (
              <span className="status-elapsed">
                {formatElapsed(elapsedSeconds)}
              </span>
            )}
          </span>
        ) : simpleMode && onToggleSimpleMode ? (
          <button
            type="button"
            className="status-mode-pill"
            onClick={onToggleSimpleMode}
          >
            Modo Simple · Cambiar a Completo
          </button>
        ) : (
          "Cambios · Historial · Sincronizar"
        )}
      </span>
      <span>
        {repo && preferencesRepo === repo.id ? (
          <>
            {preferenceSave === "pending" ? (
              "Guardando preferencias…"
            ) : preferenceSave === "saved" ? (
              "Preferencias guardadas"
            ) : (
              <button onClick={onRetrySavePreferences}>
                Reintentar guardar preferencias
              </button>
            )}
          </>
        ) : (
          <>
            <CommitIcon className="tone-green" aria-hidden="true" /> Git local ·
            Sin publicación automática
          </>
        )}
      </span>
    </footer>
  );
}
