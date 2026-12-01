import { useEffect, useMemo, useRef, useState } from "react";
import { DiffContent, DiffModeControl, type DiffMode } from "./DiffViewer";
import ImageDiffViewer, { isImageAssetPath } from "./ImageDiffViewer";
import { splitDiff } from "./splitDiff";
import { invoke } from "@tauri-apps/api/core";
import AmendDialog from "./AmendDialog";
import ConflictDialog from "./ConflictDialog";
import ContextMenu, { type ContextMenuItem } from "./ContextMenu";
import { buildFileTree, type FileTreeNode } from "./fileTree";
import GitignoreDialog from "./GitignoreDialog";
import MovePathDialog from "./MovePathDialog";
import RestoreDialog from "./RestoreDialog";
import { AutoHideBanner } from "./OperationNotice";
import { loadCachedAppearance, notificationDurationMs } from "./themes";
import {
  ArchiveIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Cross2Icon,
  ExclamationTriangleIcon,
  FileTextIcon,
  LockClosedIcon,
  MagnifyingGlassIcon,
  MinusIcon,
  PlusIcon,
  ReloadIcon,
  ResetIcon,
} from "@radix-ui/react-icons";
import type {
  AssumeUnchangedOutcome,
  AssumeUnchangedState,
  ChangeArea,
  ChangeEntry,
  ChangesState,
  FileDiff,
  ImageDiff,
  MutationResult,
} from "./types";
import {
  emitOperation,
  nextOperationId,
  type OperationReport,
} from "./operations";
interface Props {
  refreshKey?: number;
  active: boolean;
  repoId: string;
  autoHideMs?: number | null;
  onLock: (locked: boolean) => void;
  onCommitted: () => Promise<boolean>;
  onBranches?: () => void;
  onOpenStash?: () => void;
  onTrustChange?: (trusted: boolean) => void;
  onFileHistory?: (path: string) => void;
  onFileBlame?: (path: string) => void;
}
interface Selection {
  path: string;
  area: ChangeArea;
}
function message(error: unknown): string {
  return typeof error === "object" && error && "message" in error
    ? String(error.message)
    : "No se pudo completar la operación. Actualiza y comprueba el estado.";
}
function entriesIn(entries: ChangeEntry[], area: ChangeArea) {
  return entries.filter((e) =>
    area === "staged"
      ? !e.untracked && e.indexStatus !== " "
      : e.untracked || e.worktreeStatus !== " ",
  );
}
const CHANGES_VIEW_MODE_KEY = "ravengit:changes-view-mode";
function loadChangesViewMode(): "list" | "tree" {
  try {
    return typeof window !== "undefined" &&
      window.localStorage?.getItem(CHANGES_VIEW_MODE_KEY) === "tree"
      ? "tree"
      : "list";
  } catch {
    return "list";
  }
}
function saveChangesViewMode(mode: "list" | "tree") {
  try {
    if (typeof window !== "undefined") {
      window.localStorage?.setItem(CHANGES_VIEW_MODE_KEY, mode);
    }
  } catch {
    // Ignora almacenamiento restringido en entornos de prueba.
  }
}
type ChangesContextMenu =
  | {
      kind: "file";
      x: number;
      y: number;
      entry: ChangeEntry;
      area: ChangeArea;
    }
  | {
      kind: "folder";
      x: number;
      y: number;
      path: string;
    };
export default function ChangesPanel({
  active,
  repoId,
  refreshKey = 0,
  autoHideMs,
  onLock,
  onCommitted,
  onBranches,
  onOpenStash,
  onTrustChange,
  onFileHistory,
  onFileBlame,
}: Props) {
  const [state, setState] = useState<ChangesState | null>(null);
  const [filterQuery, setFilterQuery] = useState("");
  const [viewMode, setViewMode] = useState<"list" | "tree">(() =>
    loadChangesViewMode(),
  );
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(
    () => new Set(),
  );
  const [contextMenu, setContextMenu] = useState<ChangesContextMenu | null>(
    null,
  );
  const [amendOpen, setAmendOpen] = useState(false);
  const [conflictPath, setConflictPath] = useState<string | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<{
    path: string;
    paths?: string[];
    isRedo: boolean;
  } | null>(null);
  const [gitignoreTarget, setGitignoreTarget] = useState<{
    path: string;
    isDir?: boolean;
  } | null>(null);
  const [moveTarget, setMoveTarget] = useState<{ source: string } | null>(null);
  const [assumeUnchanged, setAssumeUnchanged] = useState<string[]>([]);
  const [assumeLoaded, setAssumeLoaded] = useState(false);
  const [lastRestored, setLastRestored] = useState<string | null>(null);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(
    () => new Set(),
  );
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [imageDiff, setImageDiff] = useState<ImageDiff | null>(null);
  const [preferTextForImage, setPreferTextForImage] = useState(false);
  const imageDiffRequest = useRef(0);
  const [diffMode, setDiffMode] = useState<DiffMode>("unified");
  const [wrapLines, setWrapLines] = useState(true);
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [contextLines, setContextLines] = useState(3);
  const [lineSelection, setLineSelection] = useState<{
    hunkIndex: number;
    lines: number[];
    anchor: number | null;
  } | null>(null);
  const [confirmDiscardLines, setConfirmDiscardLines] = useState<{
    hunkIndex: number;
    lines: number[];
  } | null>(null);
  const splitAvailable = useMemo(
    () => !!diff && splitDiff(diff.text) !== null,
    [diff],
  );
  const effectiveDiffMode = splitAvailable ? diffMode : "unified";
  const [loading, setLoading] = useState(true),
    [diffLoading, setDiffLoading] = useState(false),
    [writing, setWriting] = useState(false);
  const [error, setError] = useState(""),
    [diffError, setDiffError] = useState(""),
    [notice, setNotice] = useState("");
  const [summary, setSummary] = useState(""),
    [description, setDescription] = useState("");
  const inflight = useRef(false),
    request = useRef(0),
    diffRequest = useRef(0),
    selectAll = useRef<HTMLInputElement>(null);
  const bulkOrigin = useRef<Element | null>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const failure = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (writing || !bulkOrigin.current) return;
    const origin = bulkOrigin.current;
    bulkOrigin.current = null;
    if (
      active &&
      (document.activeElement === origin ||
        document.activeElement === document.body)
    )
      (error ? failure.current : feedback.current)?.focus();
  }, [writing, active, error, notice]);
  const trimmedFilter = filterQuery.trim().toLowerCase();
  const allStaged = entriesIn(state?.entries ?? [], "staged");
  const allUnstaged = entriesIn(state?.entries ?? [], "unstaged");
  const staged = trimmedFilter
    ? allStaged.filter((entry) =>
        entry.path.toLowerCase().includes(trimmedFilter),
      )
    : allStaged;
  const unstaged = trimmedFilter
    ? allUnstaged.filter((entry) =>
        entry.path.toLowerCase().includes(trimmedFilter),
      )
    : allUnstaged;
  const eligibleUnstaged = unstaged.filter(
    (entry) => !entry.conflict && !entry.submodule,
  );
  const eligibleStaged = staged.filter(
    (entry) => !entry.conflict && !entry.submodule,
  );
  const selectedCount = eligibleUnstaged.filter((entry) =>
    selectedPaths.has(entry.path),
  ).length;
  const blocked =
    !!state?.operation || !!state?.entries.some((e) => e.conflict);
  const canWrite = !!state?.trusted && !writing && !loading && !blocked;
  function accept(next: ChangesState | null) {
    if (next && !next.trusted) next = { ...next, entries: [] };
    setState(next);
    const available = new Set(
      entriesIn(next?.entries ?? [], "unstaged")
        .filter((entry) => !entry.conflict && !entry.submodule)
        .map((entry) => entry.path),
    );
    setSelectedPaths(
      (current) => new Set([...current].filter((path) => available.has(path))),
    );
    setSelected((current) => {
      if (
        current &&
        next &&
        entriesIn(next.entries, current.area).some(
          (e) => e.path === current.path,
        )
      )
        return current;
      const unstaged = entriesIn(next?.entries ?? [], "unstaged")[0];
      if (unstaged) return { path: unstaged.path, area: "unstaged" };
      const staged = entriesIn(next?.entries ?? [], "staged")[0];
      return staged ? { path: staged.path, area: "staged" } : null;
    });
  }
  async function loadAssumeUnchanged() {
    try {
      const next = await invoke<AssumeUnchangedState>("read_assume_unchanged", {
        id: repoId,
      });
      setAssumeUnchanged(next.trusted ? next.paths : []);
      setAssumeLoaded(true);
    } catch {
      // Silencioso en mocks parciales.
    }
  }
  async function reload() {
    const token = ++request.current;
    setLoading(true);
    setError("");
    try {
      const next = await invoke<ChangesState>("read_changes", { id: repoId });
      if (token === request.current) {
        accept(next);
        const inTauri =
          typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
        if (next.trusted && inTauri) {
          void loadAssumeUnchanged();
        }
      }
    } catch (e) {
      if (token === request.current) {
        setError(message(e));
        setState(null);
      }
    } finally {
      if (token === request.current) setLoading(false);
    }
  }
  useEffect(() => {
    setSelectedPaths(new Set());
    setAssumeUnchanged([]);
    setAssumeLoaded(false);
    setFilterQuery("");
    setCollapsedFolders(new Set());
    setContextMenu(null);
  }, [repoId]);
  useEffect(() => {
    if (selectAll.current)
      selectAll.current.indeterminate =
        selectedCount > 0 && selectedCount < eligibleUnstaged.length;
  }, [selectedCount, eligibleUnstaged.length]);
  useEffect(() => {
    setConflictPath(null);
    if (active) void reload();
    else setState(null);
    return () => {
      request.current++;
      diffRequest.current++;
    };
  }, [repoId, active, refreshKey]);
  useEffect(() => {
    setLineSelection(null);
    setConfirmDiscardLines(null);
  }, [
    repoId,
    selected?.path,
    selected?.area,
    state?.token,
    ignoreWhitespace,
    contextLines,
    effectiveDiffMode,
  ]);
  useEffect(() => {
    const token = ++diffRequest.current;
    setDiff(null);
    setDiffError("");
    if (!active || loading || !state?.trusted || !selected) {
      setDiffLoading(false);
      return;
    }
    setDiffLoading(true);
    const payload: Record<string, unknown> = {
      id: repoId,
      token: state.token,
      path: selected.path,
      area: selected.area,
    };
    if (ignoreWhitespace) payload.ignoreWhitespace = true;
    if (contextLines !== 3) payload.contextLines = contextLines;
    invoke<FileDiff>("read_file_diff", payload)
      .then((next) => {
        if (token === diffRequest.current) setDiff(next);
      })
      .catch((e) => {
        if (token === diffRequest.current) setDiffError(message(e));
      })
      .finally(() => {
        if (token === diffRequest.current) setDiffLoading(false);
      });
    return () => {
      diffRequest.current++;
    };
  }, [
    repoId,
    active,
    loading,
    state?.token,
    selected?.path,
    selected?.area,
    ignoreWhitespace,
    contextLines,
  ]);
  useEffect(() => {
    const token = ++imageDiffRequest.current;
    setImageDiff(null);
    setPreferTextForImage(false);
    if (
      !active ||
      loading ||
      !state?.trusted ||
      !selected ||
      !isImageAssetPath(selected.path)
    ) {
      return;
    }
    invoke<ImageDiff>("read_image_diff", {
      id: repoId,
      source: {
        kind: "worktree",
        path: selected.path,
        area: selected.area,
      },
    })
      .then((next) => {
        if (token === imageDiffRequest.current) setImageDiff(next);
      })
      .catch(() => {
        if (token === imageDiffRequest.current) setImageDiff(null);
      });
    return () => {
      imageDiffRequest.current++;
    };
  }, [
    repoId,
    active,
    loading,
    state?.token,
    state?.trusted,
    selected?.path,
    selected?.area,
  ]);
  async function execute(
    action: () => Promise<void>,
    failure?: Omit<OperationReport, "status" | "message">,
  ) {
    if (inflight.current) return;
    inflight.current = true;
    setWriting(true);
    onLock(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      const text = message(e);
      await reload();
      setError(text);
      if (failure)
        emitOperation({ ...failure, status: "error", message: text });
    } finally {
      inflight.current = false;
      setWriting(false);
      onLock(false);
    }
  }
  async function authorize() {
    const id = nextOperationId();
    await execute(
      async () => {
        accept(
          await invoke<ChangesState>("authorize_repository", { id: repoId }),
        );
        onTrustChange?.(true);
        emitOperation({
          id,
          repoId,
          operation: "trust",
          status: "confirmed",
          title: "Repositorio autorizado",
          destination: "Confianza local",
          message:
            "Las operaciones locales quedaron habilitadas para esta ruta.",
        });
      },
      {
        id,
        repoId,
        operation: "trust",
        title: "Autorización no completada",
        destination: "Confianza local",
      },
    );
  }
  async function revokeAuthorization() {
    const id = nextOperationId();
    await execute(
      async () => {
        accept(
          await invoke<ChangesState>("revoke_repository_authorization", {
            id: repoId,
          }),
        );
        onTrustChange?.(false);
        emitOperation({
          id,
          repoId,
          operation: "trust",
          status: "confirmed",
          title: "Autorización revocada",
          destination: "Confianza local",
          message:
            "Las operaciones de escritura quedaron bloqueadas para esta ruta.",
        });
      },
      {
        id,
        repoId,
        operation: "trust",
        title: "Revocación no completada",
        destination: "Confianza local",
      },
    );
  }
  function handleLineClick(
    hunkIndex: number,
    bodyLineIndex: number,
    shiftKey: boolean,
  ) {
    const hunk = diff?.hunks.find((item) => item.index === hunkIndex);
    if (!hunk) return;
    setConfirmDiscardLines(null);
    const body = hunk.text.split("\n").slice(1);
    const isModifiedLine = (idx: number) =>
      body[idx]?.startsWith("+") || body[idx]?.startsWith("-");
    if (!isModifiedLine(bodyLineIndex)) return;

    setLineSelection((current) => {
      if (current && current.hunkIndex === hunkIndex) {
        const nextSet = new Set(current.lines);
        if (shiftKey && current.anchor !== null) {
          const lo = Math.min(current.anchor, bodyLineIndex);
          const hi = Math.max(current.anchor, bodyLineIndex);
          for (let i = lo; i <= hi; i++) {
            if (isModifiedLine(i)) nextSet.add(i);
          }
          return {
            hunkIndex,
            lines: [...nextSet].sort((a, b) => a - b),
            anchor: bodyLineIndex,
          };
        }
        if (nextSet.has(bodyLineIndex)) nextSet.delete(bodyLineIndex);
        else nextSet.add(bodyLineIndex);
        return nextSet.size > 0
          ? {
              hunkIndex,
              lines: [...nextSet].sort((a, b) => a - b),
              anchor: bodyLineIndex,
            }
          : null;
      }
      return { hunkIndex, lines: [bodyLineIndex], anchor: bodyLineIndex };
    });
  }
  async function apply(
    hunkIndex: number | null,
    lines?: number[],
    targetSelection?: Selection,
  ) {
    const selection = targetSelection ?? selected;
    if (!state || !selection || !canWrite) return;
    const token = state.token;
    const id = nextOperationId();
    const operation = selection.area === "unstaged" ? "stage" : "unstage";
    const title =
      selection.area === "unstaged"
        ? "Preparando cambios"
        : "Quitando de preparados";
    const destination =
      hunkIndex === null
        ? "Archivo"
        : lines && lines.length > 0
          ? `${lines.length} ${lines.length === 1 ? "línea" : "líneas"}`
          : "Bloque";
    emitOperation({
      id,
      repoId,
      operation,
      status: "progress",
      title,
      destination,
      message: "Aplicando la revisión al índice…",
    });
    await execute(
      async () => {
        const payload: Record<string, unknown> = {
          id: repoId,
          token,
          path: selection.path,
          area: selection.area,
          hunkIndex,
          previewToken: hunkIndex === null ? null : diff?.previewToken,
        };
        if (lines && lines.length > 0) payload.lineIndices = lines;
        if (contextLines !== 3 && hunkIndex !== null)
          payload.contextLines = contextLines;
        const result = await invoke<MutationResult>("change_file", payload);
        accept(result.changes);
        setLineSelection(null);
        setConfirmDiscardLines(null);
        const text =
          result.warning ??
          (selection.area === "unstaged"
            ? "Cambios preparados. Tu archivo de trabajo se conserva."
            : "Cambios retirados de preparados. Tu archivo de trabajo se conserva.");
        setNotice(text);
        emitOperation({
          id,
          repoId,
          operation,
          status: result.warning ? "warning" : "confirmed",
          title:
            selection.area === "unstaged"
              ? "Cambios preparados"
              : "Cambios retirados de preparados",
          destination,
          message: text,
          warning: result.warning ?? undefined,
        });
      },
      {
        id,
        repoId,
        operation,
        title: "No se modificó el índice",
        destination,
      },
    );
  }
  async function discardSelectedLines(hunkIndex: number, lines: number[]) {
    if (!state || !selected || !diff || !canWrite || !lines.length) return;
    const token = state.token,
      selection = selected;
    const id = nextOperationId();
    const destination = `${lines.length} ${lines.length === 1 ? "línea" : "líneas"}`;
    emitOperation({
      id,
      repoId,
      operation: "unstage",
      status: "progress",
      title: "Descartando líneas seleccionadas",
      destination,
      message: "Guardando respaldo y revirtiendo líneas del árbol de trabajo…",
    });
    await execute(
      async () => {
        const payload: Record<string, unknown> = {
          id: repoId,
          token,
          path: selection.path,
          hunkIndex,
          previewToken: diff.previewToken,
          lineIndices: lines,
        };
        if (contextLines !== 3) payload.contextLines = contextLines;
        const result = await invoke<MutationResult>(
          "discard_file_lines",
          payload,
        );
        accept(result.changes);
        setLastRestored(selection.path);
        setLineSelection(null);
        setConfirmDiscardLines(null);
        const text =
          result.warning ??
          `Se descartaron ${destination} con copia de seguridad previa.`;
        setNotice(text);
        emitOperation({
          id,
          repoId,
          operation: "unstage",
          status: result.warning ? "warning" : "confirmed",
          title: "Líneas descartadas con respaldo",
          destination,
          message: text,
          warning: result.warning ?? undefined,
        });
      },
      {
        id,
        repoId,
        operation: "unstage",
        title: "No se descartaron líneas",
        destination,
      },
    );
  }
  async function prepareFiles(paths: string[]) {
    if (!state || !canWrite) return;
    const requested = new Set(paths);
    const reviewed = eligibleUnstaged
      .filter((entry) => requested.has(entry.path))
      .map((entry) => entry.path);
    if (!reviewed.length || reviewed.length !== requested.size) return;
    bulkOrigin.current = document.activeElement;
    const token = state.token;
    const id = nextOperationId();
    emitOperation({
      id,
      repoId,
      operation: "stage",
      status: "progress",
      title: "Preparando selección",
      destination: `${reviewed.length} archivos`,
      message: "Actualizando el índice en una sola operación…",
    });
    await execute(
      async () => {
        const result = await invoke<MutationResult>("change_files", {
          id: repoId,
          token,
          paths: reviewed,
        });
        accept(result.changes);
        const text =
          result.warning ??
          `${reviewed.length} ${reviewed.length === 1 ? "archivo preparado" : "archivos preparados"}. Tu árbol de trabajo se conserva.`;
        setNotice(text);
        emitOperation({
          id,
          repoId,
          operation: "stage",
          status: result.warning ? "warning" : "confirmed",
          title: "Selección preparada",
          destination: `${reviewed.length} archivos`,
          message: text,
          warning: result.warning ?? undefined,
        });
      },
      {
        id,
        repoId,
        operation: "stage",
        title: "No se preparó la selección",
        destination: `${reviewed.length} archivos`,
      },
    );
  }
  async function unstageAll() {
    if (!state || !canWrite || !eligibleStaged.length) return;
    const paths = eligibleStaged.map((entry) => entry.path);
    bulkOrigin.current = document.activeElement;
    const token = state.token;
    const id = nextOperationId();
    emitOperation({
      id,
      repoId,
      operation: "unstage",
      status: "progress",
      title: "Quitando preparados",
      destination: `${paths.length} ${paths.length === 1 ? "archivo" : "archivos"}`,
      message: "Actualizando el índice en una sola operación…",
    });
    await execute(
      async () => {
        const result = await invoke<MutationResult>("unstage_files", {
          id: repoId,
          token,
          paths,
        });
        accept(result.changes);
        const text =
          result.warning ??
          `${paths.length} ${paths.length === 1 ? "archivo quitado de preparados" : "archivos quitados de preparados"}.`;
        setNotice(text);
        emitOperation({
          id,
          repoId,
          operation: "unstage",
          status: result.warning ? "warning" : "confirmed",
          title: "Preparados quitados",
          destination: `${paths.length} ${paths.length === 1 ? "archivo" : "archivos"}`,
          message: text,
          warning: result.warning ?? undefined,
        });
      },
      {
        id,
        repoId,
        operation: "unstage",
        title: "No se quitaron los preparados",
        destination: `${paths.length} ${paths.length === 1 ? "archivo" : "archivos"}`,
      },
    );
  }
  async function toggleAssumeUnchanged(path: string, ignored: boolean) {
    if (!state || !canWrite) return;
    const id = nextOperationId();
    emitOperation({
      id,
      repoId,
      operation: ignored ? "unstage" : "stage",
      status: "progress",
      title: ignored
        ? "Ignorando archivo localmente"
        : "Restaurando seguimiento",
      destination: path,
      message: ignored
        ? "Aplicando --assume-unchanged en el índice…"
        : "Quitando --assume-unchanged del índice…",
    });
    await execute(
      async () => {
        const outcome = await invoke<AssumeUnchangedOutcome>(
          "set_assume_unchanged",
          {
            id: repoId,
            path,
            ignored,
          },
        );
        accept(outcome.changes);
        setAssumeUnchanged(outcome.state.paths);
        setAssumeLoaded(true);
        setNotice(outcome.message);
        emitOperation({
          id,
          repoId,
          operation: ignored ? "unstage" : "stage",
          status: "confirmed",
          title: ignored
            ? "Archivo ignorado localmente"
            : "Seguimiento restaurado",
          destination: path,
          message: outcome.message,
        });
      },
      {
        id,
        repoId,
        operation: ignored ? "unstage" : "stage",
        title: "No se actualizó el índice",
        destination: path,
      },
    );
  }
  async function clearAllAssumeUnchanged() {
    if (!state || !canWrite) return;
    const id = nextOperationId();
    await execute(
      async () => {
        const outcome = await invoke<AssumeUnchangedOutcome>(
          "clear_assume_unchanged",
          { id: repoId },
        );
        accept(outcome.changes);
        setAssumeUnchanged(outcome.state.paths);
        setAssumeLoaded(true);
        setNotice(outcome.message);
        emitOperation({
          id,
          repoId,
          operation: "stage",
          status: "confirmed",
          title: "Seguimiento restaurado",
          destination: "Índice local",
          message: outcome.message,
        });
      },
      {
        id,
        repoId,
        operation: "stage",
        title: "No se restauraron los archivos ignorados",
        destination: "Índice local",
      },
    );
  }
  async function openFileExternal(path: string, kind: "editor" | "explorer") {
    setError("");
    try {
      const outcome = await invoke<{ message: string }>(
        "open_file_in_external",
        {
          id: repoId,
          path,
          kind,
        },
      );
      setNotice(outcome.message);
    } catch (e) {
      setError(message(e));
    }
  }
  async function copyRelativePath(path: string) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(path);
        setNotice(`Ruta copiada: ${path}`);
      } else {
        setNotice(`Ruta: ${path}`);
      }
    } catch {
      setNotice(`Ruta: ${path}`);
    }
  }
  function renderFileRow(
    e: ChangeEntry,
    area: ChangeArea,
    depth = 0,
    label?: string,
  ) {
    const current = selected?.path === e.path && selected.area === area;
    const eligible = !e.conflict && !e.submodule;
    const statusCode = e.conflict
      ? "!"
      : e.untracked
        ? "?"
        : area === "staged"
          ? e.indexStatus
          : e.worktreeStatus;
    const statusClass = e.conflict
      ? "conflict"
      : e.untracked
        ? "untracked"
        : statusCode === "A"
          ? "added"
          : statusCode === "D"
            ? "deleted"
            : statusCode === "R" || statusCode === "C"
              ? "renamed"
              : "modified";
    return (
      <div
        className={`change-file-row ${current ? "selected" : ""}`}
        key={`${area}:${e.path}`}
        style={depth > 0 ? { paddingLeft: `${depth * 14}px` } : undefined}
        onContextMenu={(event) => {
          event.preventDefault();
          setContextMenu({
            kind: "file",
            x: event.clientX,
            y: event.clientY,
            entry: e,
            area,
          });
        }}
      >
        {area === "unstaged" && (
          <input
            type="checkbox"
            aria-label={`Seleccionar ${e.path}`}
            checked={selectedPaths.has(e.path)}
            disabled={!canWrite || !eligible}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              setSelectedPaths((paths) => {
                const next = new Set(paths);
                if (checked) next.add(e.path);
                else next.delete(e.path);
                return next;
              });
            }}
          />
        )}
        <button
          disabled={writing}
          className="change-file"
          aria-pressed={current}
          onClick={() => setSelected({ path: e.path, area })}
          title={e.path}
        >
          <span className={`file-status ${statusClass}`}>{statusCode}</span>
          <span className="change-path">{label ?? e.path}</span>
          {e.submodule && <small>submódulo</small>}
        </button>
        {eligible && !blocked && (
          <div className="change-row-actions">
            {area === "unstaged" ? (
              <>
                <button
                  type="button"
                  tabIndex={-1}
                  className="change-row-action"
                  aria-label="Preparar rápido"
                  title="Preparar archivo"
                  disabled={!canWrite}
                  onClick={() =>
                    void apply(null, undefined, {
                      path: e.path,
                      area: "unstaged",
                    })
                  }
                >
                  <PlusIcon className="tone-green" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  className="change-row-action danger"
                  aria-label="Deshacer rápido"
                  title="Deshacer cambios…"
                  disabled={!canWrite}
                  onClick={() =>
                    setRestoreTarget({ path: e.path, isRedo: false })
                  }
                >
                  <ResetIcon className="tone-safety" aria-hidden="true" />
                </button>
              </>
            ) : (
              <button
                type="button"
                tabIndex={-1}
                className="change-row-action"
                aria-label="Quitar de preparados rápido"
                title="Quitar de preparados"
                disabled={!canWrite}
                onClick={() =>
                  void apply(null, undefined, { path: e.path, area: "staged" })
                }
              >
                <MinusIcon className="tone-amber" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
  function renderTreeNodes(
    nodes: FileTreeNode<ChangeEntry>[],
    area: ChangeArea,
    depth = 0,
  ) {
    return nodes.map((node) => {
      if (node.kind === "file") {
        return renderFileRow(node.entry, area, depth, node.name);
      }
      const key = `${area}:${node.path}`;
      const collapsed = collapsedFolders.has(key);
      return (
        <div key={key} className="change-tree-branch">
          <button
            type="button"
            className="change-tree-folder"
            aria-expanded={!collapsed}
            style={
              depth > 0 ? { paddingLeft: `${12 + depth * 14}px` } : undefined
            }
            onClick={() =>
              setCollapsedFolders((current) => {
                const next = new Set(current);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                return next;
              })
            }
            onContextMenu={(event) => {
              event.preventDefault();
              setContextMenu({
                kind: "folder",
                x: event.clientX,
                y: event.clientY,
                path: node.path,
              });
            }}
            title={node.path}
          >
            {collapsed ? <ChevronRightIcon /> : <ChevronDownIcon />}
            <span className="change-tree-folder-name">{node.name}</span>
          </button>
          {!collapsed && renderTreeNodes(node.children, area, depth + 1)}
        </div>
      );
    });
  }
  function contextMenuItems(menu: ChangesContextMenu): ContextMenuItem[] {
    if (menu.kind === "folder") {
      return [
        {
          id: "folder-move",
          label: "Mover carpeta…",
          disabled: !canWrite || blocked,
          onSelect: () => setMoveTarget({ source: menu.path }),
        },
        {
          id: "folder-gitignore",
          label: "Añadir carpeta al .gitignore…",
          disabled: !canWrite,
          onSelect: () => setGitignoreTarget({ path: menu.path, isDir: true }),
        },
      ];
    }
    const { entry: item, area } = menu;
    const eligible = !item.conflict && !item.submodule;
    const items: ContextMenuItem[] = [
      {
        id: "stage-toggle",
        label:
          area === "unstaged" ? "Preparar archivo" : "Quitar de preparados",
        disabled: !canWrite || !eligible,
        onSelect: () => void apply(null, undefined, { path: item.path, area }),
      },
    ];
    if (area === "unstaged" && eligible) {
      items.push({
        id: "restore",
        label: "Deshacer cambios…",
        danger: true,
        disabled: !canWrite,
        onSelect: () => setRestoreTarget({ path: item.path, isRedo: false }),
      });
    }
    items.push({
      id: "gitignore",
      label: "Añadir a .gitignore…",
      disabled: !canWrite,
      onSelect: () => setGitignoreTarget({ path: item.path }),
    });
    if (!item.untracked && eligible) {
      items.push({
        id: "assume-unchanged",
        label: "Ignorar localmente (assume-unchanged)",
        disabled: !canWrite,
        onSelect: () => void toggleAssumeUnchanged(item.path, true),
      });
    }
    if (eligible) {
      items.push({
        id: "move-path",
        label: "Mover o renombrar…",
        disabled: !canWrite,
        onSelect: () => setMoveTarget({ source: item.path }),
      });
    }
    items.push(
      {
        id: "open-editor",
        label: "Abrir en editor",
        separatorBefore: true,
        onSelect: () => void openFileExternal(item.path, "editor"),
      },
      {
        id: "show-explorer",
        label: "Mostrar en explorador",
        onSelect: () => void openFileExternal(item.path, "explorer"),
      },
      {
        id: "copy-path",
        label: "Copiar ruta relativa",
        onSelect: () => void copyRelativePath(item.path),
      },
    );
    if (onFileHistory || (onFileBlame && !item.untracked)) {
      if (onFileHistory) {
        items.push({
          id: "file-history",
          label: "Ver historial",
          separatorBefore: true,
          onSelect: () => onFileHistory(item.path),
        });
      }
      if (onFileBlame && !item.untracked) {
        items.push({
          id: "file-blame",
          label: "Ver Blame",
          separatorBefore: !onFileHistory,
          onSelect: () => onFileBlame(item.path),
        });
      }
    }
    return items;
  }
  async function createCommit() {
    if (
      !state ||
      !canWrite ||
      !state.author ||
      !state.branch ||
      !staged.length ||
      !summary.trim()
    )
      return;
    const token = state.token;
    const branch = state.branch;
    const commitMessage =
      summary.trim() + (description.trim() ? `\n\n${description.trim()}` : "");
    const id = nextOperationId();
    emitOperation({
      id,
      repoId,
      operation: "commit",
      status: "progress",
      title: "Creando commit",
      destination: branch,
      message: "Ejecutando hooks y guardando el contenido preparado…",
    });
    await execute(
      async () => {
        const result = await invoke<MutationResult>("create_commit", {
          id: repoId,
          token,
          message: commitMessage,
        });
        accept(result.changes);
        if (result.commitHash) {
          setSummary("");
          setDescription("");
          let warning = result.warning ?? "";
          setNotice(
            `Commit creado: ${result.commitHash.slice(0, 8)}.${warning ? " " + warning : ""}`,
          );
          if ((await onCommitted()) === false) {
            warning = [
              warning,
              "El historial no pudo actualizarse; actualiza la vista sin repetir el commit.",
            ]
              .filter(Boolean)
              .join(" ");
            setNotice(
              (previous) =>
                `${previous} El historial no pudo actualizarse; revisa el aviso global.`,
            );
          }
          emitOperation({
            id,
            repoId,
            operation: "commit",
            status: warning ? "warning" : "confirmed",
            title: "Commit creado",
            destination: branch,
            message: `Commit ${result.commitHash.slice(0, 8)} confirmado localmente.`,
            warning: warning || undefined,
          });
        } else {
          const text =
            result.warning ?? "Actualiza el estado antes de continuar.";
          setNotice(text);
          emitOperation({
            id,
            repoId,
            operation: "commit",
            status: "uncertain",
            title: "Commit sin confirmar",
            destination: branch,
            message: text,
            warning: "Comprueba HEAD antes de repetir.",
          });
        }
      },
      {
        id,
        repoId,
        operation: "commit",
        title: "Commit no creado",
        destination: branch,
      },
    );
  }
  const selectedEntry = state?.entries.find((e) => e.path === selected?.path);
  return (
    <>
      {amendOpen && active && (
        <AmendDialog
          key={repoId}
          repoId={repoId}
          onClose={() => setAmendOpen(false)}
          onLock={(busy) => {
            inflight.current = busy;
            setWriting(busy);
            onLock(busy);
          }}
          onAmended={async (result) => {
            accept(result.changes);
            setNotice(
              `Último commit reemplazado: ${result.commitHash?.slice(0, 8) ?? "comprueba HEAD"}.`,
            );
            if ((await onCommitted()) === false)
              setNotice(
                (previous) =>
                  `${previous} No se pudo actualizar el historial; no repitas amend.`,
              );
          }}
        />
      )}
      {active && conflictPath && state?.trusted && (
        <ConflictDialog
          key={repoId + conflictPath}
          repoId={repoId}
          token={state.token}
          path={conflictPath}
          onClose={() => {
            setConflictPath(null);
            void reload();
          }}
          onLock={(busy) => {
            inflight.current = busy;
            setWriting(busy);
            onLock(busy);
          }}
        />
      )}
      <section
        id="changes-content"
        tabIndex={-1}
        hidden={!active}
        className="history-panel changes-panel"
        aria-label="Cambios locales"
      >
        <div className="panel-heading">
          <div>
            <div className="eyebrow">REPOSITORIO / CAMBIOS</div>
            <h1>Cambios</h1>
          </div>
          <div className="panel-heading-actions">
            {onOpenStash && state?.trusted && state.entries.length > 0 && (
              <button
                type="button"
                className="button"
                onClick={onOpenStash}
                disabled={writing || loading}
              >
                <ArchiveIcon className="tone-amber" aria-hidden="true" />
                Stash…
              </button>
            )}
            <button
              className="button"
              onClick={reload}
              disabled={writing || loading}
            >
              <ReloadIcon className="tone-git" aria-hidden="true" />
              Actualizar cambios
            </button>
          </div>
        </div>
        {error && (
          <div
            className="banner error"
            role="alert"
            ref={failure}
            tabIndex={-1}
          >
            <ExclamationTriangleIcon />
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <AutoHideBanner
            message={notice}
            autoHideMs={(() => {
              const configured =
                autoHideMs !== undefined
                  ? autoHideMs
                  : notificationDurationMs(
                      loadCachedAppearance().notificationDuration,
                    );
              if (!configured) return null;
              return lastRestored ? Math.max(configured, 8000) : configured;
            })()}
            onClose={() => {
              setNotice("");
              setLastRestored(null);
            }}
            bannerRef={feedback}
            tabIndex={-1}
          >
            {lastRestored && (
              <button
                type="button"
                className="button"
                style={{ marginLeft: "0.75rem" }}
                onClick={() =>
                  setRestoreTarget({ path: lastRestored, isRedo: true })
                }
              >
                Rehacer cambios
              </button>
            )}
          </AutoHideBanner>
        )}
        {blocked && (
          <div className="banner warning">
            Operación Git o conflictos en curso
            {state?.operation ? `: ${state.operation}` : ""}. Se permite
            inspección;{" "}
            {state?.operation === "MERGE_HEAD"
              ? "gestiona las resoluciones, la continuación o el aborto del merge desde Ramas."
              : state?.operation === "rebase-merge"
                ? "gestiona las resoluciones, la continuación o el aborto del rebase desde Ramas."
                : "termina esa operación desde Git antes de preparar o crear commits."}
            {onBranches &&
              (state?.operation === "MERGE_HEAD" ||
                state?.operation === "rebase-merge") && (
                <button
                  className="button"
                  onClick={onBranches}
                  disabled={writing}
                >
                  Ir a Ramas
                </button>
              )}
          </div>
        )}
        {state && !state.trusted && (
          <section
            className="trust-panel"
            aria-label="Habilitar operaciones locales"
          >
            <LockClosedIcon />
            <div>
              <h2>Habilitar operaciones en este repositorio</h2>
              <p>
                Inspeccionar cambios puede ejecutar filtros configurados en Git.
                Preparar cambia el index; crear un commit modifica el historial
                local. Git puede ejecutar los filtros, hooks y herramientas de
                firma configurados en este repositorio.
              </p>
              <button
                className="button"
                onClick={authorize}
                disabled={writing || loading}
              >
                Habilitar operaciones locales
              </button>
              <small>
                Se recordará para este repositorio en este equipo. Puedes
                revocar la autorización desde Cambios. No configura remotos ni
                publica cambios.
              </small>
            </div>
          </section>
        )}
        {state?.trusted && (
          <details className="authorization-details">
            <summary>Repositorio autorizado · Gestionar autorización</summary>
            <p>La autorización se recuerda sólo en este equipo.</p>
            <button
              className="button"
              onClick={revokeAuthorization}
              disabled={writing || loading}
            >
              Revocar autorización
            </button>
          </details>
        )}
        {state?.trusted && state.entries.length > 0 && (
          <div className="change-filter-bar">
            <div className="change-filter-input-wrap">
              <MagnifyingGlassIcon aria-hidden="true" />
              <input
                type="search"
                className="change-filter-input"
                aria-label="Filtrar archivos modificados"
                placeholder="Filtrar archivos…"
                value={filterQuery}
                onChange={(event) => setFilterQuery(event.currentTarget.value)}
              />
              {filterQuery && (
                <button
                  type="button"
                  className="change-filter-clear"
                  aria-label="Limpiar filtro"
                  onClick={() => setFilterQuery("")}
                >
                  <Cross2Icon />
                </button>
              )}
            </div>
            <div
              className="change-view-toggle"
              role="group"
              aria-label="Modo de vista"
            >
              <button
                type="button"
                aria-pressed={viewMode === "list"}
                onClick={() => {
                  setViewMode("list");
                  saveChangesViewMode("list");
                }}
              >
                Lista
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "tree"}
                onClick={() => {
                  setViewMode("tree");
                  saveChangesViewMode("tree");
                }}
              >
                Árbol
              </button>
            </div>
          </div>
        )}
        <div className="change-lists" aria-busy={loading}>
          {loading && !state ? (
            <div className="skeleton-list" aria-label="Leyendo cambios">
              <div className="skeleton-row" />
              <div className="skeleton-row" />
            </div>
          ) : !state?.trusted ? (
            <p className="change-empty">
              La inspección de archivos está pendiente de autorización. No se ha
              comprobado si el árbol está limpio.
            </p>
          ) : (
            [
              {
                area: "unstaged" as const,
                title: "Sin preparar",
                entries: unstaged,
              },
              { area: "staged" as const, title: "Preparados", entries: staged },
            ].map((group) => (
              <section
                className="change-group"
                key={group.area}
                aria-label={group.title}
              >
                <h2>
                  {group.area === "staged" ? (
                    <CheckIcon className="tone-green" aria-hidden="true" />
                  ) : (
                    <FileTextIcon className="tone-amber" aria-hidden="true" />
                  )}
                  {group.title}
                  <span>{group.entries.length}</span>
                </h2>
                {group.area === "unstaged" && group.entries.length > 0 && (
                  <div
                    className="change-bulk-actions"
                    role="group"
                    aria-label="Preparación múltiple"
                  >
                    <label>
                      <input
                        ref={selectAll}
                        type="checkbox"
                        aria-label="Seleccionar todos los cambios sin preparar"
                        checked={
                          eligibleUnstaged.length > 0 &&
                          selectedCount === eligibleUnstaged.length
                        }
                        disabled={!canWrite || !eligibleUnstaged.length}
                        onChange={(event) =>
                          setSelectedPaths(
                            event.currentTarget.checked
                              ? new Set(
                                  eligibleUnstaged.map((entry) => entry.path),
                                )
                              : new Set(),
                          )
                        }
                      />
                      <span>Seleccionar todos</span>
                    </label>
                    <span
                      className="change-selection-count"
                      aria-live="polite"
                      aria-atomic="true"
                    >
                      {selectedCount} seleccionados
                    </span>
                    <div>
                      <button
                        type="button"
                        className="button"
                        disabled={!canWrite || selectedCount === 0}
                        onClick={() =>
                          void prepareFiles(
                            eligibleUnstaged
                              .filter((entry) => selectedPaths.has(entry.path))
                              .map((entry) => entry.path),
                          )
                        }
                      >
                        <PlusIcon className="tone-git" aria-hidden="true" />
                        Preparar seleccionados
                      </button>
                      <button
                        type="button"
                        className="button"
                        disabled={!canWrite || selectedCount === 0}
                        onClick={() =>
                          setRestoreTarget({
                            path: "",
                            paths: eligibleUnstaged
                              .filter((entry) => selectedPaths.has(entry.path))
                              .map((entry) => entry.path),
                            isRedo: false,
                          })
                        }
                      >
                        Deshacer seleccionados…
                      </button>
                      <button
                        type="button"
                        className="button"
                        disabled={!canWrite || !eligibleUnstaged.length}
                        onClick={() =>
                          void prepareFiles(
                            eligibleUnstaged.map((entry) => entry.path),
                          )
                        }
                      >
                        <CheckIcon className="tone-green" aria-hidden="true" />
                        Preparar todos
                      </button>
                    </div>
                  </div>
                )}
                {group.area === "staged" &&
                  eligibleStaged.length > 0 &&
                  !blocked && (
                    <div
                      className="change-bulk-actions"
                      role="group"
                      aria-label="Acciones de preparados"
                    >
                      <span className="change-selection-count">
                        {eligibleStaged.length}{" "}
                        {eligibleStaged.length === 1 ? "listo" : "listos"}
                      </span>
                      <div>
                        <button
                          type="button"
                          className="button"
                          disabled={!canWrite}
                          onClick={() => void unstageAll()}
                        >
                          <MinusIcon
                            className="tone-safety"
                            aria-hidden="true"
                          />
                          Quitar todos
                        </button>
                      </div>
                    </div>
                  )}
                {group.entries.length ? (
                  viewMode === "tree" ? (
                    renderTreeNodes(buildFileTree(group.entries), group.area)
                  ) : (
                    group.entries.map((e) => renderFileRow(e, group.area))
                  )
                ) : (
                  <p className="change-empty">
                    {trimmedFilter &&
                    (group.area === "staged"
                      ? allStaged.length > 0
                      : allUnstaged.length > 0)
                      ? "Sin coincidencias para el filtro."
                      : group.area === "staged"
                        ? "Prepara archivos o bloques para incluirlos en el commit."
                        : state?.entries.length
                          ? "No hay cambios sin preparar."
                          : "Árbol de trabajo limpio."}
                  </p>
                )}
              </section>
            ))
          )}
          {state?.trusted && (
            <details
              className="change-group assume-unchanged-section"
              onToggle={(event) => {
                if (event.currentTarget.open && !assumeLoaded) {
                  void loadAssumeUnchanged();
                }
              }}
            >
              <summary>
                <span>
                  Ignorados localmente (assume-unchanged)
                  {assumeUnchanged.length > 0
                    ? ` · ${assumeUnchanged.length}`
                    : ""}
                </span>
              </summary>
              <div className="assume-unchanged-body">
                <p className="assume-unchanged-note">
                  Usa <code>git update-index --assume-unchanged</code> para
                  ocultar cambios locales en archivos ya rastreados sin editar{" "}
                  <code>.gitignore</code>.
                </p>
                {assumeUnchanged.length === 0 ? (
                  <p className="change-empty">
                    No hay archivos ignorados localmente.
                  </p>
                ) : (
                  <>
                    <div className="assume-unchanged-actions">
                      <button
                        type="button"
                        className="button"
                        disabled={!canWrite}
                        onClick={() => void clearAllAssumeUnchanged()}
                      >
                        Restaurar todos
                      </button>
                    </div>
                    <ul className="assume-unchanged-list">
                      {assumeUnchanged.map((ignoredPath) => (
                        <li key={ignoredPath}>
                          <code title={ignoredPath}>{ignoredPath}</code>
                          <button
                            type="button"
                            className="button"
                            disabled={!canWrite}
                            onClick={() =>
                              void toggleAssumeUnchanged(ignoredPath, false)
                            }
                          >
                            Volver a rastrear
                          </button>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            </details>
          )}
        </div>
        <form
          className="commit-form"
          onSubmit={(e) => {
            e.preventDefault();
            void createCommit();
          }}
        >
          <div className="commit-form-title">
            <CommitLabel count={state?.trusted ? staged.length : null} />
            <span>
              {!state?.trusted
                ? "Rama pendiente de inspección"
                : (state.branch ?? "Sin rama activa")}
            </span>
          </div>
          <div className="commit-field-head">
            <label htmlFor="commit-summary">Resumen del commit</label>
            <span
              className={`commit-char-count${
                summary.length > 72
                  ? " danger"
                  : summary.length > 50
                    ? " warning"
                    : ""
              }`}
              aria-live="polite"
            >
              {summary.length} / 72
            </span>
          </div>
          <input
            id="commit-summary"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            onKeyDown={(e) => {
              if (
                (e.metaKey || e.ctrlKey) &&
                e.key === "Enter" &&
                canWrite &&
                state?.author &&
                state.branch &&
                staged.length > 0 &&
                summary.trim().length > 0
              ) {
                e.preventDefault();
                void createCommit();
              }
            }}
            placeholder="Describe el cambio que vas a guardar"
            maxLength={500}
            disabled={writing}
          />
          <label htmlFor="commit-description">
            Descripción <span>(opcional)</span>
          </label>
          <textarea
            id="commit-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            onKeyDown={(e) => {
              if (
                (e.metaKey || e.ctrlKey) &&
                e.key === "Enter" &&
                canWrite &&
                state?.author &&
                state.branch &&
                staged.length > 0 &&
                summary.trim().length > 0
              ) {
                e.preventDefault();
                void createCommit();
              }
            }}
            placeholder="Contexto y motivo del cambio"
            maxLength={60000}
            rows={3}
            disabled={writing}
          />
          <div className="commit-author">
            <span>Autor configurado en Git</span>
            <strong>
              {!state?.trusted
                ? "Pendiente de inspección autorizada"
                : (state.author ?? "Falta configurar user.name / user.email")}
            </strong>
          </div>
          <p className="commit-scope">
            Sólo se incluirán los archivos y bloques de «Preparados». Los hooks
            de Git pueden validar o modificar el contenido.
          </p>
          <div className="commit-form-actions">
            <button
              type="button"
              className="button"
              disabled={
                !canWrite || !state?.head || !state.branch || !state.author
              }
              onClick={() => setAmendOpen(true)}
            >
              Reemplazar último commit…
            </button>
            <button
              type="submit"
              className="button primary"
              title="Crear commit (Ctrl+Enter / Cmd+Enter)"
              disabled={
                !canWrite ||
                !state?.author ||
                !state.branch ||
                !staged.length ||
                !summary.trim()
              }
            >
              <CheckIcon />
              {writing ? "Procesando…" : "Crear commit"}
            </button>
          </div>
        </form>
      </section>
      <aside
        hidden={!active}
        className="inspector change-inspector"
        aria-label="Diff de cambios locales"
      >
        <div className="inspector-heading">
          <FileTextIcon />
          <h2>
            {selected?.area === "staged"
              ? "Preparados · HEAD → index"
              : "Sin preparar · index → archivo"}
          </h2>
        </div>
        {selected ? (
          <>
            <div className="change-diff-header">
              <code>{selected.path}</code>
              <div className="change-diff-actions">
                {selectedEntry?.conflict && (
                  <button
                    className="button"
                    disabled={writing || loading || !state?.trusted}
                    onClick={() => setConflictPath(selected.path)}
                  >
                    Consultar conflicto…
                  </button>
                )}
                <button
                  className="button"
                  disabled={
                    !canWrite ||
                    !!selectedEntry?.conflict ||
                    !!selectedEntry?.submodule
                  }
                  onClick={() => apply(null)}
                >
                  {selected.area === "staged" ? <MinusIcon /> : <PlusIcon />}
                  {selected.area === "staged"
                    ? "Quitar archivo de preparados"
                    : "Preparar archivo"}
                </button>
                {selected.area === "unstaged" &&
                  !selectedEntry?.conflict &&
                  !selectedEntry?.submodule && (
                    <>
                      <button
                        className="button"
                        disabled={!canWrite}
                        onClick={() =>
                          setRestoreTarget({
                            path: selected.path,
                            isRedo: false,
                          })
                        }
                      >
                        Deshacer cambios…
                      </button>
                      {!selectedEntry?.untracked && (
                        <button
                          className="button"
                          disabled={!canWrite}
                          onClick={() =>
                            setRestoreTarget({
                              path: selected.path,
                              isRedo: true,
                            })
                          }
                        >
                          Rehacer…
                        </button>
                      )}
                    </>
                  )}
                {!selectedEntry?.submodule && (
                  <button
                    type="button"
                    className="button"
                    disabled={!canWrite}
                    onClick={() => setGitignoreTarget({ path: selected.path })}
                  >
                    .gitignore…
                  </button>
                )}
                {!selectedEntry?.untracked &&
                  !selectedEntry?.conflict &&
                  !selectedEntry?.submodule && (
                    <button
                      type="button"
                      className="button"
                      disabled={!canWrite}
                      onClick={() =>
                        void toggleAssumeUnchanged(selected.path, true)
                      }
                    >
                      Ignorar localmente
                    </button>
                  )}
                {!selectedEntry?.conflict && !selectedEntry?.submodule && (
                  <button
                    type="button"
                    className="button"
                    disabled={!canWrite}
                    onClick={() => setMoveTarget({ source: selected.path })}
                  >
                    Mover…
                  </button>
                )}
                {!selectedEntry?.untracked && !selectedEntry?.submodule && (
                  <>
                    {onFileHistory && (
                      <button
                        type="button"
                        className="button"
                        disabled={writing}
                        aria-label="Historial del archivo"
                        title={`Ver historial de ${selected.path}`}
                        onClick={() => onFileHistory(selected.path)}
                      >
                        Historial
                      </button>
                    )}
                    {onFileBlame && (
                      <button
                        type="button"
                        className="button"
                        disabled={writing}
                        aria-label="Blame del archivo"
                        title={`Ver blame de ${selected.path}`}
                        onClick={() => onFileBlame(selected.path)}
                      >
                        Blame
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
            <div className="diff-body" aria-busy={diffLoading}>
              {diffLoading ? (
                <div
                  className="skeleton-list"
                  aria-label="Leyendo diff de cambios"
                >
                  <div className="skeleton-row" />
                  <div className="skeleton-row" />
                </div>
              ) : diffError ? (
                <div className="banner error" role="alert">
                  {diffError}
                </div>
              ) : selected &&
                isImageAssetPath(selected.path) &&
                imageDiff &&
                !preferTextForImage ? (
                <ImageDiffViewer
                  diff={imageDiff}
                  onToggleText={
                    imageDiff.mime === "image/svg+xml"
                      ? () => setPreferTextForImage(true)
                      : undefined
                  }
                  toggleTextLabel="Ver diff de texto"
                />
              ) : diff ? (
                <>
                  {selected && isImageAssetPath(selected.path) && imageDiff && (
                    <div className="image-diff-switch-row">
                      <button
                        type="button"
                        className="button"
                        onClick={() => setPreferTextForImage(false)}
                      >
                        Ver diff visual
                      </button>
                    </div>
                  )}
                  <DiffModeControl
                    mode={effectiveDiffMode}
                    onChange={setDiffMode}
                    available={splitAvailable}
                    wrapLines={wrapLines}
                    onWrapLinesChange={setWrapLines}
                    ignoreWhitespace={ignoreWhitespace}
                    onIgnoreWhitespaceChange={
                      selectedEntry?.untracked ? undefined : setIgnoreWhitespace
                    }
                    contextLines={contextLines}
                    onContextLinesChange={
                      selectedEntry?.untracked ? undefined : setContextLines
                    }
                  />
                  {diff.partialReason && (
                    <p className="partial-note">{diff.partialReason}</p>
                  )}
                  {diff.partialAllowed ? (
                    diff.hunks.map((hunk) => {
                      const selectedInHunk =
                        lineSelection?.hunkIndex === hunk.index
                          ? lineSelection.lines
                          : [];
                      const selectedSet = selectedInHunk.length
                        ? new Set(selectedInHunk)
                        : undefined;
                      const confirmingDiscard =
                        confirmDiscardLines?.hunkIndex === hunk.index;
                      const lineNoun =
                        selectedInHunk.length === 1 ? "línea" : "líneas";
                      return (
                        <section
                          className="diff-hunk"
                          key={hunk.index}
                          aria-label={`Bloque ${hunk.index + 1}`}
                        >
                          <div className="hunk-action">
                            <span>
                              Bloque {hunk.index + 1}
                              {selectedInHunk.length > 0 &&
                                ` · ${selectedInHunk.length} ${lineNoun} selec.`}
                            </span>
                            <div className="hunk-buttons">
                              {selectedInHunk.length > 0 && (
                                <>
                                  <button
                                    type="button"
                                    className="button"
                                    disabled={!canWrite}
                                    onClick={() =>
                                      void apply(hunk.index, selectedInHunk)
                                    }
                                  >
                                    {selected.area === "staged"
                                      ? `Quitar ${selectedInHunk.length} ${lineNoun}`
                                      : `Preparar ${selectedInHunk.length} ${lineNoun}`}
                                  </button>
                                  {selected.area === "unstaged" &&
                                    !selectedEntry?.untracked && (
                                      <button
                                        type="button"
                                        className="button"
                                        disabled={!canWrite}
                                        onClick={() =>
                                          setConfirmDiscardLines({
                                            hunkIndex: hunk.index,
                                            lines: selectedInHunk,
                                          })
                                        }
                                      >
                                        Descartar {selectedInHunk.length}{" "}
                                        {lineNoun}…
                                      </button>
                                    )}
                                  <button
                                    type="button"
                                    className="button"
                                    disabled={writing}
                                    onClick={() => {
                                      setLineSelection(null);
                                      setConfirmDiscardLines(null);
                                    }}
                                  >
                                    Limpiar selección
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                className="button"
                                disabled={!canWrite}
                                onClick={() => void apply(hunk.index)}
                              >
                                {selected.area === "staged"
                                  ? "Quitar bloque de preparados"
                                  : "Preparar bloque"}
                              </button>
                            </div>
                          </div>
                          {confirmingDiscard && confirmDiscardLines && (
                            <div
                              className="banner warning hunk-discard-confirm"
                              role="region"
                              aria-label="Confirmar descarte de líneas"
                            >
                              <span>
                                Se guardará una copia de seguridad antes de
                                descartar {confirmDiscardLines.lines.length}{" "}
                                {confirmDiscardLines.lines.length === 1
                                  ? "línea"
                                  : "líneas"}{" "}
                                del árbol de trabajo.
                              </span>
                              <div className="hunk-buttons">
                                <button
                                  type="button"
                                  className="button primary"
                                  disabled={!canWrite}
                                  onClick={() =>
                                    void discardSelectedLines(
                                      hunk.index,
                                      confirmDiscardLines.lines,
                                    )
                                  }
                                >
                                  Confirmar descarte
                                </button>
                                <button
                                  type="button"
                                  className="button"
                                  disabled={writing}
                                  onClick={() => setConfirmDiscardLines(null)}
                                >
                                  Cancelar
                                </button>
                              </div>
                            </div>
                          )}
                          <DiffContent
                            text={hunk.text}
                            mode={effectiveDiffMode}
                            filePath={selected.path}
                            wrapLines={wrapLines}
                            selectable={effectiveDiffMode === "unified"}
                            selectedLines={selectedSet}
                            onLineClick={(bodyIdx, shiftKey) =>
                              handleLineClick(hunk.index, bodyIdx, shiftKey)
                            }
                          />
                        </section>
                      );
                    })
                  ) : (
                    <DiffContent
                      mode={effectiveDiffMode}
                      filePath={selected.path}
                      wrapLines={wrapLines}
                      text={diff.text || "Sin diferencias de contenido."}
                    />
                  )}
                </>
              ) : null}
            </div>
          </>
        ) : (
          <div className="inspector-empty">
            <CheckIcon width="24" height="24" />
            <h3>Tu siguiente cambio empieza aquí.</h3>
            <p>
              Selecciona un archivo para inspeccionar lo preparado y lo que
              sigue fuera del commit.
            </p>
          </div>
        )}
      </aside>
      {restoreTarget && (
        <RestoreDialog
          repoId={repoId}
          path={restoreTarget.path}
          paths={restoreTarget.paths}
          isRedo={restoreTarget.isRedo}
          onClose={() => setRestoreTarget(null)}
          onLock={onLock}
          onRestored={async (result) => {
            accept(result.changes);
            setNotice(
              restoreTarget.isRedo
                ? "Cambios rehechos exitosamente desde el respaldo."
                : "Archivo restaurado con éxito. Se guardó una copia de seguridad para rehacer.",
            );
            setLastRestored(restoreTarget.isRedo ? null : restoreTarget.path);
            await reload();
          }}
          onBatchRestored={async (outcome) => {
            accept(outcome.result.changes);
            setNotice(outcome.message);
            setLastRestored(null);
            await reload();
          }}
        />
      )}
      {gitignoreTarget && (
        <GitignoreDialog
          repoId={repoId}
          path={gitignoreTarget.path}
          isDir={gitignoreTarget.isDir}
          onClose={() => setGitignoreTarget(null)}
          onLock={onLock}
          onApplied={async (outcome) => {
            accept(outcome.changes);
            setNotice(outcome.message);
            await reload();
          }}
          onUseAssumeUnchanged={async (targetPath) => {
            await toggleAssumeUnchanged(targetPath, true);
          }}
        />
      )}
      {moveTarget && (
        <MovePathDialog
          repoId={repoId}
          initialSource={moveTarget.source}
          onClose={() => setMoveTarget(null)}
          onLock={onLock}
          onMoved={async (outcome) => {
            accept(outcome.changes);
            setNotice(outcome.message);
            await reload();
          }}
        />
      )}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          label={
            contextMenu.kind === "file"
              ? `Acciones de archivo ${contextMenu.entry.path}`
              : `Acciones de carpeta ${contextMenu.path}`
          }
          items={contextMenuItems(contextMenu)}
          onClose={() => setContextMenu(null)}
        />
      )}
    </>
  );
}
function CommitLabel({ count }: { count: number | null }) {
  return (
    <h2>
      Nuevo commit{" "}
      <small>
        {count === null
          ? "Inspección pendiente"
          : `${count} ${count === 1 ? "archivo preparado" : "archivos preparados"}`}
      </small>
    </h2>
  );
}
