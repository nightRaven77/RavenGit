import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import DialogBanner from "./DialogBanner";
import type {
  GitignoreOutcome,
  GitignorePreview,
  GitignoreTarget,
} from "./types";
import { emitOperation, nextOperationId } from "./operations";

interface PatternPreset {
  id: string;
  label: string;
  pattern: string;
}

function buildPresets(path: string, isDir = false): PatternPreset[] {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  if (isDir) {
    const dirPattern = `${normalized}/`;
    const baseName = normalized.split("/").pop() ?? normalized;
    return [
      { id: "dir", label: `Carpeta (${dirPattern})`, pattern: dirPattern },
      {
        id: "any-dir",
        label: `Cualquier carpeta ${baseName}/`,
        pattern: `${baseName}/`,
      },
      { id: "custom", label: "Personalizado", pattern: dirPattern },
    ];
  }
  const presets: PatternPreset[] = [
    { id: "exact", label: `Archivo (${normalized})`, pattern: normalized },
  ];
  const fileName = normalized.split("/").pop() ?? normalized;
  const dotIdx = fileName.lastIndexOf(".");
  if (dotIdx > 0 && dotIdx < fileName.length - 1) {
    const ext = fileName.slice(dotIdx);
    presets.push({
      id: "ext",
      label: `Extensión (*${ext})`,
      pattern: `*${ext}`,
    });
  }
  const slashIdx = normalized.lastIndexOf("/");
  if (slashIdx > 0) {
    const dir = normalized.slice(0, slashIdx);
    presets.push({
      id: "folder",
      label: `Carpeta (${dir}/)`,
      pattern: `${dir}/`,
    });
  }
  presets.push({ id: "custom", label: "Personalizado", pattern: normalized });
  return presets;
}

const errorText = (reason: unknown) =>
  typeof reason === "object" && reason && "message" in reason
    ? String(reason.message)
    : "No se pudo actualizar la regla de exclusión.";

export default function GitignoreDialog({
  repoId,
  path,
  isDir = false,
  onClose,
  onLock,
  onApplied,
  onUseAssumeUnchanged,
}: {
  repoId: string;
  path: string;
  isDir?: boolean;
  onClose: () => void;
  onLock: (busy: boolean) => void;
  onApplied: (outcome: GitignoreOutcome) => Promise<void>;
  onUseAssumeUnchanged?: (path: string) => Promise<void>;
}) {
  const presets = useMemo(() => buildPresets(path, isDir), [path, isDir]);
  const dialog = useRef<HTMLDialogElement>(null);
  const flight = useRef(false);
  const reqRef = useRef(0);
  const [presetId, setPresetId] = useState(presets[0].id);
  const [pattern, setPattern] = useState(presets[0].pattern);
  const [target, setTarget] = useState<GitignoreTarget>("repoGitignore");
  const [untrack, setUntrack] = useState(false);
  const [preview, setPreview] = useState<GitignorePreview | null>(null);
  const [loading, setLoading] = useState(true);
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
    if (!pattern.trim()) {
      setPreview(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    void invoke<GitignorePreview>("preview_gitignore_add", {
      id: repoId,
      path,
      pattern,
      target,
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
  }, [repoId, path, pattern, target]);

  function close() {
    if (flight.current) return;
    dialog.current?.close?.();
    onClose();
  }

  async function handleSubmit() {
    if (flight.current || busy || !pattern.trim()) return;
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
      title: "Actualizando exclusiones",
      destination:
        target === "repoGitignore" ? ".gitignore" : ".git/info/exclude",
      message: `Añadiendo patrón «${pattern.trim()}»…`,
    });
    try {
      const outcome = await invoke<GitignoreOutcome>("apply_gitignore_add", {
        id: repoId,
        path,
        pattern,
        target,
        untrackIfTracked: untrack,
      });
      emitOperation({
        id: opId,
        repoId,
        operation: "stage",
        status: "confirmed",
        title: "Exclusión guardada",
        destination: outcome.targetPath,
        message: outcome.message,
      });
      await onApplied(outcome);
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
        title: "No se pudo guardar exclusión",
        message: msg,
      });
    } finally {
      flight.current = false;
      setBusy(false);
      onLock(false);
    }
  }

  async function switchToAssumeUnchanged() {
    if (!onUseAssumeUnchanged || flight.current || busy) return;
    flight.current = true;
    setBusy(true);
    onLock(true);
    setError("");
    try {
      await onUseAssumeUnchanged(path);
      flight.current = false;
      close();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      flight.current = false;
      setBusy(false);
      onLock(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="operation-dialog dialog-md"
      aria-labelledby="gitignore-dialog-title"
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
          <span className="dialog-eyebrow">EXCLUSIONES DE GIT</span>
          <h2 id="gitignore-dialog-title">Añadir al .gitignore</h2>
          <p className="dialog-subtitle">
            Ruta seleccionada: <code>{path}</code>
          </p>
        </div>
        <button
          type="button"
          className="modal-close"
          aria-label="Cerrar diálogo de gitignore"
          disabled={busy}
          onClick={close}
        >
          ×
        </button>
      </header>

      <div className="dialog-body">
        <div
          className="dialog-segmented"
          role="group"
          aria-label="Tipo de regla"
        >
          {presets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="button"
              aria-pressed={presetId === preset.id}
              disabled={busy}
              onClick={() => {
                setPresetId(preset.id);
                if (preset.id !== "custom") setPattern(preset.pattern);
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <label>
          Patrón a añadir
          <input
            type="text"
            value={pattern}
            maxLength={1024}
            disabled={busy}
            onChange={(e) => {
              setPresetId("custom");
              setPattern(e.target.value);
            }}
          />
        </label>

        <label>
          Archivo destino
          <select
            value={target}
            disabled={busy}
            onChange={(e) => setTarget(e.target.value as GitignoreTarget)}
          >
            <option value="repoGitignore">
              .gitignore (compartido en el repositorio)
            </option>
            <option value="localExclude">
              .git/info/exclude (solo en este equipo)
            </option>
          </select>
        </label>

        {error && (
          <DialogBanner
            variant="error"
            onDismiss={() => setError("")}
            dismissLabel="Cerrar error"
          >
            {error}
          </DialogBanner>
        )}

        {loading && <p role="status">Comprobando regla…</p>}

        {preview && !loading && (
          <>
            {preview.alreadyPresent && (
              <DialogBanner variant="warning">
                El patrón <code>{preview.pattern}</code> ya existe en{" "}
                <code>{preview.targetPath}</code>.
              </DialogBanner>
            )}

            {preview.tracked && !isDir && (
              <DialogBanner variant="warning">
                <div>
                  <strong>Archivo actualmente rastreado por Git.</strong>
                  <p>
                    <code>.gitignore</code> no ocultará cambios futuros mientras
                    siga en el índice.
                  </p>
                  <label
                    className="dialog-checkbox-card"
                    style={{ marginTop: 8 }}
                  >
                    <input
                      type="checkbox"
                      checked={untrack}
                      disabled={busy}
                      onChange={(e) => setUntrack(e.target.checked)}
                    />
                    <span>
                      Quitar del seguimiento (<code>git rm --cached</code>)
                      conservando el archivo en disco
                    </span>
                  </label>
                  {onUseAssumeUnchanged && (
                    <button
                      type="button"
                      className="button"
                      style={{ marginTop: 8 }}
                      disabled={busy}
                      onClick={() => void switchToAssumeUnchanged()}
                    >
                      Ignorar localmente con --assume-unchanged en su lugar
                    </button>
                  )}
                </div>
              </DialogBanner>
            )}

            <div className="gitignore-preview-box">
              <small>
                Vista previa en <code>{preview.targetPath}</code>
                {preview.willCreateFile ? " (se creará el archivo)" : ""}:
              </small>
              <pre className="diff-view">
                {preview.previewLines.join("\n") || `+ ${preview.pattern}`}
              </pre>
            </div>
          </>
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
          disabled={
            busy ||
            loading ||
            !pattern.trim() ||
            (!!preview?.alreadyPresent && (!preview.tracked || !untrack))
          }
          onClick={() => void handleSubmit()}
        >
          {busy ? "Guardando…" : "Añadir regla"}
        </button>
      </footer>
    </dialog>
  );
}
