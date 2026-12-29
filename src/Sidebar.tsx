import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircledIcon,
  CodeIcon,
  CommitIcon,
  CounterClockwiseClockIcon,
  CubeIcon,
  DownloadIcon,
  LockClosedIcon,
  OpenInNewWindowIcon,
  PlusCircledIcon,
  PlusIcon,
  ReloadIcon,
  ResetIcon,
  UploadIcon,
} from "@radix-ui/react-icons";
import {
  AnimBranchIcon,
  AnimChangesIcon,
  AnimHistoryIcon,
  AnimLibraryIcon,
  AnimRemoteIcon,
  AnimSearchIcon,
  AnimSyncIcon,
  AnimTagIcon,
  AnimToolsIcon,
  AnimWorktreeIcon,
} from "./AnimatedIcons";
import { refName, type RepoView } from "./appHelpers";
import type {
  GitRef,
  Snapshot,
  UndoState,
  WorktreeItem,
  WorktreeSummary,
} from "./types";

export interface SidebarProps {
  repo: Snapshot | null;
  tabs: readonly { snapshot: Snapshot }[];
  view: RepoView;
  lastSyncView: "remotes" | "pull" | "push";
  syncing: boolean;
  commitsCount: number;
  wip: WorktreeSummary | null;
  branches: GitRef[];
  remotes: GitRef[];
  tags: GitRef[];
  worktrees: WorktreeItem[];
  busy: boolean;
  loadingMore: boolean;
  writing: boolean;
  undoBusy: boolean;
  undoState: UndoState | null;
  simpleMode?: boolean;
  onToggleSimpleMode?: () => void;
  onOpenLibrary: () => void;
  onCreateRepo: (mode: "initialize" | "clone") => void;
  onSelectView: (view: RepoView) => void;
  onGoSync: (view: "remotes" | "pull" | "push") => void;
  onOpenRestore: () => void;
  onOpenTagTarget: (hash: string) => void;
  onOpenTagPublication: () => void;
  onOpenReplay: () => void;
  onOpenWorktrees: () => void;
  onOpenActivity?: () => void;
  onOpenAppearance?: () => void;
  onOpenSnapshots: () => void;
  onOpenLfsSubmodules: () => void;
  onOpenPullRequests?: () => void;
  onOpenSyncBase?: () => void;
  prCount?: number;
  onOpenUndo: (direction: "undo" | "redo") => void;
  onOpenEnvironment?: () => void;
  onOpenShortcuts?: () => void;
  onOpenQuickGuide?: () => void;
  onJumpToHash: (hash: string) => void;
  onOpenRefContextMenu: (refItem: GitRef, x: number, y: number) => void;
  onOpenRepositoryPath: (path: string) => void;
  onOpenWorktreeContextMenu: (wt: WorktreeItem, x: number, y: number) => void;
  switchingBranch?: string | null;
  onSwitchBranch?: (branchName: string) => void;
  onManageBranches?: () => void;
}

export default function Sidebar({
  repo,
  tabs,
  view,
  lastSyncView,
  syncing,
  commitsCount,
  wip,
  branches,
  remotes,
  tags,
  worktrees,
  busy,
  loadingMore,
  writing,
  undoBusy,
  undoState,
  simpleMode = false,
  onToggleSimpleMode,
  onOpenLibrary,
  onCreateRepo,
  onSelectView,
  onGoSync,
  onOpenRestore,
  onOpenTagTarget,
  onOpenTagPublication,
  onOpenReplay,
  onOpenWorktrees,
  onOpenSnapshots,
  onOpenLfsSubmodules,
  onOpenPullRequests,
  onOpenSyncBase,
  prCount = 0,
  onOpenUndo,
  onJumpToHash,
  onOpenRefContextMenu,
  onOpenRepositoryPath,
  onOpenWorktreeContextMenu,
  switchingBranch = null,
  onSwitchBranch,
  onManageBranches,
}: SidebarProps) {
  const [refFilter, setRefFilter] = useState("");
  const [repoMenuOpen, setRepoMenuOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [toolsPos, setToolsPos] = useState<{ top: number; left: number }>({
    top: 180,
    left: 214,
  });
  const repoMenuAnchorRef = useRef<HTMLDivElement | null>(null);
  const repoMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const toolsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const toolsPopoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setRefFilter("");
    setRepoMenuOpen(false);
    setToolsOpen(false);
  }, [repo?.id]);

  useEffect(() => {
    if (simpleMode || !repo) setToolsOpen(false);
  }, [simpleMode, repo]);

  useEffect(() => {
    if (!repoMenuOpen && !toolsOpen) return;
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        repoMenuOpen &&
        repoMenuAnchorRef.current &&
        !repoMenuAnchorRef.current.contains(target)
      ) {
        setRepoMenuOpen(false);
      }
      if (
        toolsOpen &&
        toolsPopoverRef.current &&
        !toolsPopoverRef.current.contains(target) &&
        !toolsTriggerRef.current?.contains(target)
      ) {
        setToolsOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (toolsOpen) {
        setToolsOpen(false);
        toolsTriggerRef.current?.focus();
      } else if (repoMenuOpen) {
        setRepoMenuOpen(false);
        repoMenuTriggerRef.current?.focus();
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [repoMenuOpen, toolsOpen]);

  const normalizedFilter = useMemo(
    () =>
      refFilter
        .trim()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLocaleLowerCase(),
    [refFilter],
  );
  const hasFilter = normalizedFilter.length > 0;
  const matchesText = (value: string) =>
    !hasFilter ||
    value
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLocaleLowerCase()
      .includes(normalizedFilter);

  const filteredBranches = useMemo(
    () => branches.filter((r) => matchesText(refName(r.name))),
    [branches, normalizedFilter],
  );
  const filteredRemotes = useMemo(
    () => remotes.filter((r) => matchesText(refName(r.name))),
    [remotes, normalizedFilter],
  );
  const filteredTags = useMemo(
    () => tags.filter((r) => matchesText(refName(r.name))),
    [tags, normalizedFilter],
  );
  const filteredWorktrees = useMemo(
    () =>
      worktrees.filter(
        (wt) =>
          matchesText(wt.name) ||
          (wt.branch ? matchesText(wt.branch) : false) ||
          matchesText(wt.path),
      ),
    [worktrees, normalizedFilter],
  );

  return (
    <aside className="sidebar">
      <div className="sidebar-repo-header">
        <div className="sidebar-repo-identity">
          <div className="workspace-name">
            <OpenInNewWindowIcon className="tone-green" aria-hidden="true" />
            <span className="truncate">
              {repo?.name ?? "Tu primer repositorio"}
            </span>
          </div>
          {repo && (
            <div className="repo-path" title={repo.path}>
              {repo.path}
            </div>
          )}
        </div>
        <div className="sidebar-repo-menu-anchor" ref={repoMenuAnchorRef}>
          <button
            ref={repoMenuTriggerRef}
            type="button"
            className={`sidebar-repo-menu-btn${repoMenuOpen ? " active" : ""}`}
            aria-label="Acciones de repositorio"
            aria-haspopup="menu"
            aria-expanded={repoMenuOpen}
            disabled={busy || loadingMore || writing}
            title="Biblioteca, nuevo repositorio o clonar"
            onClick={() => setRepoMenuOpen((open) => !open)}
          >
            <PlusIcon aria-hidden="true" />
          </button>
          {repoMenuOpen && (
            <div
              className="sidebar-repo-popover"
              role="menu"
              aria-label="Acciones de repositorio"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setRepoMenuOpen(false);
                  onOpenLibrary();
                }}
              >
                <span className="menu-item-icon tone-git" aria-hidden="true">
                  <AnimLibraryIcon width={14} height={14} />
                </span>
                <span>Biblioteca de repositorios…</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setRepoMenuOpen(false);
                  onCreateRepo("initialize");
                }}
              >
                <span className="menu-item-icon tone-green" aria-hidden="true">
                  <PlusCircledIcon />
                </span>
                <span>Nuevo repositorio…</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setRepoMenuOpen(false);
                  onCreateRepo("clone");
                }}
              >
                <span className="menu-item-icon tone-forge" aria-hidden="true">
                  <DownloadIcon />
                </span>
                <span>Clonar repositorio…</span>
              </button>
            </div>
          )}
        </div>
      </div>
      <nav className="repo-navigation" aria-label="Vistas del repositorio">
        <button
          disabled={!repo || writing}
          aria-current={view === "changes" ? "page" : undefined}
          className={view === "changes" ? "nav-active" : "nav-button"}
          onClick={() => onSelectView("changes")}
        >
          <span className="menu-item-icon tone-amber" aria-hidden="true">
            <AnimChangesIcon width={14} height={14} />
          </span>
          Cambios
          {wip?.trusted && wip.total > 0 && <span>{wip.total}</span>}
        </button>
        <button
          disabled={writing}
          aria-current={view === "history" ? "page" : undefined}
          className={view === "history" ? "nav-active" : "nav-button"}
          onClick={() => onSelectView("history")}
        >
          <span className="menu-item-icon tone-git" aria-hidden="true">
            <AnimHistoryIcon width={14} height={14} />
          </span>
          Historial<span>{commitsCount || "—"}</span>
        </button>
        <button
          disabled={!repo || writing}
          aria-current={syncing ? "page" : undefined}
          className={syncing ? "nav-active" : "nav-button"}
          onClick={() => onGoSync(lastSyncView)}
        >
          <span className="menu-item-icon tone-cyan" aria-hidden="true">
            <AnimSyncIcon width={14} height={14} />
          </span>
          Sincronizar
        </button>
      </nav>
      {simpleMode ? (
        <div className="sidebar-simple-actions">
          {repo && undoState?.canUndo && (
            <button
              className="nav-button"
              disabled={writing || undoBusy}
              onClick={() => onOpenUndo("undo")}
            >
              Deshacer operación…
            </button>
          )}
          {onToggleSimpleMode && (
            <button className="nav-button" onClick={onToggleSimpleMode}>
              Cambiar a Modo Completo
            </button>
          )}
        </div>
      ) : (
        <div className="workspace-tools-anchor">
          <button
            ref={toolsTriggerRef}
            type="button"
            className={`workspace-tools-trigger${toolsOpen ? " active" : ""}`}
            aria-haspopup="menu"
            aria-expanded={toolsOpen}
            aria-controls={toolsOpen ? "workspace-tools-popover" : undefined}
            disabled={!repo || writing}
            onClick={() => {
              if (!toolsOpen) {
                const rect = toolsTriggerRef.current?.getBoundingClientRect();
                if (rect) {
                  const left = Math.min(
                    rect.right + 8,
                    Math.max(12, window.innerWidth - 296),
                  );
                  const top = Math.max(
                    12,
                    Math.min(
                      rect.top - 12,
                      Math.max(12, window.innerHeight - 440),
                    ),
                  );
                  setToolsPos({ top, left });
                }
              }
              setToolsOpen((open) => !open);
            }}
          >
            <span className="menu-item-icon tone-git" aria-hidden="true">
              <AnimToolsIcon width={13} height={13} />
            </span>
            <span>Herramientas</span>
            <span className="workspace-tools-caret" aria-hidden="true">
              ▾
            </span>
          </button>
          {toolsOpen && (
            <div
              id="workspace-tools-popover"
              ref={toolsPopoverRef}
              className="workspace-tools-popover"
              role="menu"
              aria-label="Herramientas del repositorio"
              style={{ top: `${toolsPos.top}px`, left: `${toolsPos.left}px` }}
            >
              <div className="workspace-tools-header">
                <span className="menu-item-icon tone-git" aria-hidden="true">
                  <AnimToolsIcon width={13} height={13} />
                </span>
                <span>Herramientas Git</span>
                <kbd className="workspace-tools-shortcut">ESC</kbd>
              </div>

              <div className="workspace-tools-group">
                <div className="workspace-tools-group-title tone-git">
                  OPERACIONES GIT
                </div>
                <button
                  type="button"
                  role="menuitem"
                  className={`workspace-tools-item${view === "branches" ? " active" : ""}`}
                  disabled={!repo || writing}
                  onClick={() => {
                    setToolsOpen(false);
                    onSelectView("branches");
                  }}
                >
                  <span className="menu-item-main">
                    <span
                      className="menu-item-icon tone-git"
                      aria-hidden="true"
                    >
                      <AnimBranchIcon width={14} height={14} />
                    </span>
                    <span>Ramas</span>
                  </span>
                </button>
                {onOpenSyncBase && (
                  <button
                    type="button"
                    role="menuitem"
                    className="workspace-tools-item"
                    disabled={!repo || writing}
                    onClick={() => {
                      setToolsOpen(false);
                      onOpenSyncBase();
                    }}
                  >
                    <span className="menu-item-main">
                      <span
                        className="menu-item-icon tone-cyan"
                        aria-hidden="true"
                      >
                        <AnimSyncIcon width={14} height={14} />
                      </span>
                      <span>Sincronizar rama base…</span>
                    </span>
                    <kbd className="workspace-tools-shortcut">⇧⌘M</kbd>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="workspace-tools-item"
                  disabled={!repo?.head || writing}
                  onClick={() => {
                    setToolsOpen(false);
                    if (repo?.head) onOpenTagTarget(repo.head);
                  }}
                >
                  <span className="menu-item-main">
                    <span
                      className="menu-item-icon tone-amber"
                      aria-hidden="true"
                    >
                      <AnimTagIcon width={14} height={14} />
                    </span>
                    <span>Crear etiqueta…</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="workspace-tools-item"
                  disabled={!repo || writing}
                  onClick={() => {
                    setToolsOpen(false);
                    onOpenTagPublication();
                  }}
                >
                  <span className="menu-item-main">
                    <span
                      className="menu-item-icon tone-amber"
                      aria-hidden="true"
                    >
                      <UploadIcon />
                    </span>
                    <span>Publicar etiqueta…</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="workspace-tools-item"
                  disabled={!repo || writing}
                  onClick={() => {
                    setToolsOpen(false);
                    onOpenReplay();
                  }}
                >
                  <span className="menu-item-main">
                    <span
                      className="menu-item-icon tone-green"
                      aria-hidden="true"
                    >
                      <CommitIcon />
                    </span>
                    <span>Operaciones de commit</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="workspace-tools-item"
                  disabled={!repo || writing}
                  onClick={() => {
                    setToolsOpen(false);
                    onOpenWorktrees();
                  }}
                >
                  <span className="menu-item-main">
                    <span
                      className="menu-item-icon tone-violet"
                      aria-hidden="true"
                    >
                      <AnimWorktreeIcon width={14} height={14} />
                    </span>
                    <span>Worktrees…</span>
                  </span>
                </button>
              </div>

              <div className="workspace-tools-group">
                <div className="workspace-tools-group-title tone-safety">
                  SEGURIDAD Y RESCATE
                </div>
                <button
                  type="button"
                  role="menuitem"
                  className="workspace-tools-item"
                  disabled={!repo || writing || undoBusy || !undoState?.canUndo}
                  title={
                    undoState?.nextUndo
                      ? `${undoState.nextUndo.label} (⌘Z)`
                      : "Sin operaciones recientes para deshacer"
                  }
                  onClick={() => {
                    setToolsOpen(false);
                    onOpenUndo("undo");
                  }}
                >
                  <span className="menu-item-main">
                    <span
                      className="menu-item-icon tone-safety"
                      aria-hidden="true"
                    >
                      <ResetIcon />
                    </span>
                    <span>Deshacer operación…</span>
                  </span>
                  <kbd className="workspace-tools-shortcut">⌘Z</kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="workspace-tools-item"
                  disabled={!repo || writing || undoBusy || !undoState?.canRedo}
                  title={
                    undoState?.nextRedo
                      ? `${undoState.nextRedo.label} (⇧⌘Z)`
                      : "Sin operaciones para rehacer"
                  }
                  onClick={() => {
                    setToolsOpen(false);
                    onOpenUndo("redo");
                  }}
                >
                  <span className="menu-item-main">
                    <span
                      className="menu-item-icon tone-amber"
                      aria-hidden="true"
                    >
                      <ReloadIcon />
                    </span>
                    <span>Rehacer operación…</span>
                  </span>
                  <kbd className="workspace-tools-shortcut">⇧⌘Z</kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="workspace-tools-item"
                  disabled={!repo || writing}
                  onClick={() => {
                    setToolsOpen(false);
                    onOpenSnapshots();
                  }}
                >
                  <span className="menu-item-main">
                    <span
                      className="menu-item-icon tone-amber"
                      aria-hidden="true"
                    >
                      <CounterClockwiseClockIcon />
                    </span>
                    <span>Snapshots locales…</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="workspace-tools-item"
                  disabled={!repo || writing}
                  onClick={() => {
                    setToolsOpen(false);
                    onOpenRestore();
                  }}
                >
                  <span className="menu-item-main">
                    <span
                      className="menu-item-icon tone-cyan"
                      aria-hidden="true"
                    >
                      <CheckCircledIcon />
                    </span>
                    <span>Recuperar respaldo de conflicto…</span>
                  </span>
                </button>
              </div>

              <div className="workspace-tools-group">
                <div className="workspace-tools-group-title tone-forge">
                  AVANZADO Y FORGE
                </div>
                {onOpenPullRequests && (
                  <button
                    type="button"
                    role="menuitem"
                    className="workspace-tools-item"
                    disabled={!repo || writing}
                    onClick={() => {
                      setToolsOpen(false);
                      onOpenPullRequests();
                    }}
                  >
                    <span className="menu-item-main">
                      <span
                        className="menu-item-icon tone-forge"
                        aria-hidden="true"
                      >
                        <CodeIcon />
                      </span>
                      <span>Pull Requests e Issues…</span>
                    </span>
                    {prCount > 0 && (
                      <span className="workspace-tools-badge">{prCount}</span>
                    )}
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="workspace-tools-item"
                  disabled={!repo || writing}
                  onClick={() => {
                    setToolsOpen(false);
                    onOpenLfsSubmodules();
                  }}
                >
                  <span className="menu-item-main">
                    <span
                      className="menu-item-icon tone-green"
                      aria-hidden="true"
                    >
                      <CubeIcon />
                    </span>
                    <span>Git LFS y Submódulos…</span>
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {repo && (
        <div className="sidebar-filter">
          <AnimSearchIcon width={13} height={13} />
          <input
            type="text"
            value={refFilter}
            aria-label="Filtrar ramas y referencias"
            placeholder="Filtrar ramas, tags…"
            onChange={(event) => setRefFilter(event.target.value)}
          />
          {refFilter && (
            <button
              type="button"
              className="sidebar-filter-clear"
              aria-label="Limpiar filtro lateral"
              onClick={() => setRefFilter("")}
            >
              ×
            </button>
          )}
        </div>
      )}
      <div className="sidebar-sections">
        {(simpleMode
          ? [
              {
                label: "RAMAS LOCALES",
                refs: filteredBranches,
                Icon: AnimBranchIcon,
                tone: "tone-git",
              },
            ]
          : [
              {
                label: "RAMAS LOCALES",
                refs: filteredBranches,
                Icon: AnimBranchIcon,
                tone: "tone-git",
              },
              {
                label: "REFERENCIAS REMOTAS",
                refs: filteredRemotes,
                Icon: AnimRemoteIcon,
                tone: "tone-green",
              },
              {
                label: "ETIQUETAS",
                refs: filteredTags,
                Icon: AnimTagIcon,
                tone: "tone-amber",
              },
            ]
        ).map((group) => {
          const renderRefButton = (r: GitRef, prefix?: string) => {
            const shortName = refName(r.name);
            const leaf = prefix
              ? shortName.slice(prefix.length + 1)
              : shortName;
            if (r.kind === "branch") {
              const isCurrent = shortName === repo?.branch;
              const isSwitching = switchingBranch === shortName;
              return (
                <div
                  key={r.name}
                  className={`sidebar-branch-row${isCurrent ? " current" : ""}${isSwitching ? " switching" : ""}`}
                >
                  <button
                    type="button"
                    className="branch-button"
                    disabled={writing}
                    onClick={() => onJumpToHash(r.hash)}
                    onDoubleClick={() => {
                      if (
                        !isCurrent &&
                        !writing &&
                        !switchingBranch &&
                        onSwitchBranch
                      ) {
                        onSwitchBranch(shortName);
                      }
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      onOpenRefContextMenu(r, event.clientX, event.clientY);
                    }}
                    title={
                      isCurrent
                        ? `Rama activa: ${shortName}. Clic para localizar en el historial`
                        : `Clic para localizar ${shortName} en el historial · Doble clic o Cambiar para activar esta rama`
                    }
                  >
                    <span className={`branch-dot ${r.kind}`} />
                    <span className="truncate">
                      {prefix ? (
                        <>
                          <span className="branch-prefix">{prefix}/</span>
                          {leaf}
                        </>
                      ) : (
                        shortName
                      )}
                    </span>
                    {isCurrent && (
                      <span className="current-indicator">actual</span>
                    )}
                  </button>
                  {!isCurrent && onSwitchBranch && (
                    <button
                      type="button"
                      className="sidebar-branch-switch-btn"
                      disabled={writing || switchingBranch !== null}
                      aria-label={`Cambiar a ${shortName}`}
                      title={`Cambiar a ${shortName}`}
                      onClick={() => onSwitchBranch(shortName)}
                    >
                      {isSwitching ? "…" : "Cambiar"}
                    </button>
                  )}
                </div>
              );
            }
            return (
              <button
                className="branch-button"
                disabled={writing}
                key={r.name}
                onClick={() => onJumpToHash(r.hash)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  onOpenRefContextMenu(r, event.clientX, event.clientY);
                }}
                title={`Localizar ${shortName} en el historial; no cambia la rama activa`}
              >
                <span className={`branch-dot ${r.kind}`} />
                <span className="truncate">
                  {prefix ? (
                    <>
                      <span className="branch-prefix">{prefix}/</span>
                      {leaf}
                    </>
                  ) : (
                    shortName
                  )}
                </span>
                {shortName === repo?.branch && (
                  <span className="current-indicator">actual</span>
                )}
              </button>
            );
          };
          const renderLocalBranches = () => {
            const root: GitRef[] = [];
            const folders = new Map<string, GitRef[]>();
            for (const ref of group.refs) {
              const name = refName(ref.name);
              const slash = name.indexOf("/");
              if (slash > 0) {
                const prefix = name.slice(0, slash);
                const bucket = folders.get(prefix);
                if (bucket) bucket.push(ref);
                else folders.set(prefix, [ref]);
              } else {
                root.push(ref);
              }
            }
            return (
              <>
                {root.map((r) => renderRefButton(r))}
                {[...folders.entries()].map(([prefix, items]) => (
                  <details key={prefix} className="branch-folder" open>
                    <summary className="branch-folder-summary">
                      {prefix}
                      <span>{items.length}</span>
                    </summary>
                    <div className="branch-folder-items">
                      {items.map((r) => renderRefButton(r, prefix))}
                    </div>
                  </details>
                ))}
              </>
            );
          };
          const GroupIcon = group.Icon;
          return (
            <details
              key={group.label}
              open={
                group.label === "RAMAS LOCALES" ||
                (hasFilter && group.refs.length > 0)
              }
            >
              <summary>
                <span className="sidebar-summary-label">
                  <span
                    className={`sidebar-section-icon ${group.tone}`}
                    aria-hidden="true"
                  >
                    <GroupIcon width={12} height={12} />
                  </span>
                  {group.label}
                </span>
                <span>{group.refs.length}</span>
              </summary>
              {group.label === "RAMAS LOCALES" && repo && (
                <div className="sidebar-branch-actions">
                  <button
                    type="button"
                    className={
                      view === "branches"
                        ? "nav-active sidebar-manage-branches-btn"
                        : "nav-button sidebar-manage-branches-btn"
                    }
                    disabled={writing}
                    onClick={() =>
                      onManageBranches
                        ? onManageBranches()
                        : onSelectView("branches")
                    }
                  >
                    <span
                      className="menu-item-icon tone-git"
                      aria-hidden="true"
                    >
                      <AnimBranchIcon width={12} height={12} />
                    </span>
                    Gestionar ramas…
                  </button>
                </div>
              )}
              {group.refs.length ? (
                group.label === "RAMAS LOCALES" ? (
                  renderLocalBranches()
                ) : (
                  group.refs.map((r) => renderRefButton(r))
                )
              ) : (
                <p className="sidebar-empty">
                  {repo
                    ? hasFilter
                      ? "Sin coincidencias"
                      : "Sin referencias"
                    : "Abre un repositorio"}
                </p>
              )}
            </details>
          );
        })}
        {!simpleMode && (
          <details
            open={
              worktrees.length > 1 ||
              (hasFilter && filteredWorktrees.length > 0)
            }
          >
            <summary>
              <span className="sidebar-summary-label">
                <span
                  className="sidebar-section-icon tone-violet"
                  aria-hidden="true"
                >
                  <AnimWorktreeIcon width={12} height={12} />
                </span>
                WORKTREES
              </span>
              <span>{filteredWorktrees.length}</span>
            </summary>
            {repo ? (
              <>
                {filteredWorktrees.length > 0 ? (
                  filteredWorktrees.map((wt) => {
                    const isOpenTab = tabs.some(
                      (tab) => tab.snapshot.path === wt.path,
                    );
                    const subtitle = wt.branch
                      ? wt.branch
                      : wt.bare
                        ? "bare"
                        : wt.detached
                          ? "HEAD separado"
                          : "sin rama";
                    return (
                      <button
                        key={wt.path}
                        type="button"
                        className={`branch-button worktree-item ${wt.current ? "current" : ""}`}
                        disabled={writing || wt.current || wt.prunable}
                        title={`${wt.path} · ${subtitle}${wt.locked ? " (bloqueado)" : ""}${wt.prunable ? " (obsoleto)" : ""}`}
                        onClick={() => {
                          if (!wt.current && !wt.prunable) {
                            onOpenRepositoryPath(wt.path);
                          }
                        }}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          onOpenWorktreeContextMenu(
                            wt,
                            event.clientX,
                            event.clientY,
                          );
                        }}
                      >
                        <span
                          className={`branch-dot ${wt.prunable ? "other" : wt.current ? "branch" : "remote"}`}
                        />
                        <span className="truncate">{wt.name}</span>
                        <span className="worktree-side-meta">
                          {wt.current
                            ? "actual"
                            : wt.locked
                              ? "bloq."
                              : wt.prunable
                                ? "obsoleto"
                                : isOpenTab
                                  ? "abierto"
                                  : subtitle}
                        </span>
                      </button>
                    );
                  })
                ) : (
                  <p className="sidebar-empty">Sin coincidencias</p>
                )}
                <div className="sidebar-worktree-actions">
                  <button
                    type="button"
                    className="nav-button"
                    disabled={writing}
                    onClick={onOpenWorktrees}
                  >
                    Nuevo worktree…
                  </button>
                  <button
                    type="button"
                    className="nav-button"
                    disabled={writing}
                    onClick={onOpenWorktrees}
                  >
                    Gestionar…
                  </button>
                </div>
              </>
            ) : (
              <p className="sidebar-empty">Abre un repositorio</p>
            )}
          </details>
        )}
      </div>
      <div className="sidebar-foot">
        <LockClosedIcon />
        <p>Control local. Conexiones sólo cuando las solicitas.</p>
      </div>
    </aside>
  );
}
