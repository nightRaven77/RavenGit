import {
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  ActivityLogIcon,
  DesktopIcon,
  GearIcon,
  KeyboardIcon,
  PlusIcon,
  QuestionMarkCircledIcon,
} from "@radix-ui/react-icons";
import {
  AnimBranchIcon,
  AnimFetchIcon,
  AnimLibraryIcon,
  AnimPaletteIcon,
  AnimPullIcon,
  AnimPushIcon,
  AnimRefreshIcon,
  AnimStashIcon,
} from "./AnimatedIcons";
import type { Snapshot } from "./types";

export interface RepoTabItem {
  id: string;
  name: string;
  path: string;
  branch: string | null;
  dirtyCount?: number;
  busy?: boolean;
}

type Props = {
  repo: Pick<Snapshot, "name" | "path" | "branch" | "head"> | null;
  locked: boolean;
  onOpen: () => void;
  onRefresh: () => void;
  onChanges: () => void;
  onFetch: () => void;
  onPush: () => void;
  onPull: () => void;
  onBranches: () => void;
  onSearch?: () => void;
  onStash: () => void;
  onLibrary?: () => void;
  onAppearance?: () => void;
  onEnvironment?: () => void;
  onActivity?: () => void;
  onShortcuts?: () => void;
  onCommandPalette?: () => void;
  onQuickGuide?: () => void;
  simpleMode?: boolean;
  onToggleSimpleMode?: () => void;
  themeSwatches?: readonly string[];
  externalSlot?: ReactNode;
  tabs?: RepoTabItem[];
  activeTabId?: string | null;
  onSelectTab?: (id: string) => void;
  onCloseTab?: (id: string) => void;
  onReorderTabs?: (fromId: string, toId: string) => void;
};

type Action = {
  label: string;
  icon: ComponentType;
  description: string;
  run?: () => void;
  needsRepo?: boolean;
  group: number;
  accent?: boolean;
  tone?: string;
};

export default function CommandBar({
  repo,
  locked,
  onOpen,
  onRefresh,
  onFetch,
  onPush,
  onPull,
  onBranches,
  onStash,
  onLibrary,
  onAppearance,
  onEnvironment,
  onActivity,
  onShortcuts,
  onCommandPalette,
  onQuickGuide,
  simpleMode = false,
  onToggleSimpleMode,
  themeSwatches,
  externalSlot,
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onReorderTabs,
}: Props) {
  const [hint, setHint] = useState("");
  const [draggedTabId, setDraggedTabId] = useState<string | null>(null);
  const [dragOverTabId, setDragOverTabId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsAnchorRef = useRef<HTMLDivElement | null>(null);
  const settingsButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setHint("");
        if (settingsOpen) {
          setSettingsOpen(false);
          settingsButtonRef.current?.focus();
        }
      }
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [settingsOpen]);

  useEffect(() => {
    if (!settingsOpen) return;
    const onMouseDown = (event: MouseEvent) => {
      if (
        settingsAnchorRef.current &&
        !settingsAnchorRef.current.contains(event.target as Node)
      ) {
        setSettingsOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [settingsOpen]);

  useEffect(() => {
    if (locked) setSettingsOpen(false);
  }, [locked]);

  const actions: Action[] = [
    {
      label: "Fetch",
      icon: AnimFetchIcon,
      description:
        "Abrir Remotos para confirmar Fetch (seguro aunque tengas cambios pendientes)",
      run: onFetch,
      needsRepo: true,
      group: 1,
      tone: "tone-cyan",
    },
    {
      label: "Pull",
      icon: AnimPullIcon,
      description:
        "Abrir Pull para hacer Fetch, revisar commits e integrar (con opción guiada de Stash si hay cambios pendientes)",
      run: onPull,
      needsRepo: true,
      group: 1,
      tone: "tone-green",
    },
    {
      label: "Push",
      icon: AnimPushIcon,
      description:
        "Abrir Publicar para revisar remoto, ramas y commits antes de enviar",
      run: onPush,
      needsRepo: true,
      group: 1,
      accent: true,
    },
    {
      label: "Rama",
      icon: AnimBranchIcon,
      description: "Crear, cambiar, renombrar o eliminar ramas locales",
      run: onBranches,
      needsRepo: true,
      group: 2,
      tone: "tone-git",
    },
    {
      label: "Stash",
      icon: AnimStashIcon,
      description:
        "Guardar cambios temporalmente o restaurar un stash conservando su entrada",
      run: onStash,
      needsRepo: true,
      group: 2,
      tone: "tone-amber",
    },
    {
      label: "Actualizar",
      icon: AnimRefreshIcon,
      description:
        "Releer historial y referencias locales; no contacta con servidores",
      run: onRefresh,
      needsRepo: true,
      group: 3,
      tone: "tone-forge",
    },
  ];
  const visibleActions = simpleMode
    ? actions.filter((action) =>
        ["Fetch", "Pull", "Push", "Rama", "Actualizar"].includes(action.label),
      )
    : actions;
  const hasSettingsMenu = !!(
    onAppearance ||
    onEnvironment ||
    onActivity ||
    onShortcuts ||
    onQuickGuide
  );

  const openDescription = locked
    ? "Hay una operación en curso. Espera a que termine."
    : "Abrir un repositorio local";
  const branchText =
    repo?.branch ?? (repo?.head ? "HEAD separado" : "Sin commits");

  return (
    <header className="topbar command-bar" onMouseLeave={() => setHint("")}>
      <div className="header-tabstrip">
        <div className="command-brand">
          <img
            className="brand-icon"
            src="/ravengit.svg"
            alt=""
            width="20"
            height="20"
            aria-hidden="true"
          />
          <strong>RavenGit</strong>
        </div>
        <div className="repo-tabs-bar">
          <div
            className="repo-tabs"
            role="tablist"
            aria-label="Repositorios abiertos"
          >
            {tabs && tabs.length > 0 ? (
              tabs.map((tab) => {
                const isActive = tab.id === activeTabId;
                return (
                  <div
                    key={tab.id}
                    className={`repo-tab-wrap${isActive ? " active" : ""}${
                      dragOverTabId === tab.id && draggedTabId !== tab.id
                        ? " drag-over"
                        : ""
                    }`}
                    onDragOver={(event) => {
                      if (!onReorderTabs || locked || !draggedTabId) return;
                      event.preventDefault();
                      setDragOverTabId(tab.id);
                    }}
                    onDragLeave={() => {
                      if (dragOverTabId === tab.id) setDragOverTabId(null);
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      const sourceId =
                        draggedTabId ||
                        event.dataTransfer.getData("text/plain");
                      setDraggedTabId(null);
                      setDragOverTabId(null);
                      if (
                        !locked &&
                        sourceId &&
                        sourceId !== tab.id &&
                        onReorderTabs
                      ) {
                        onReorderTabs(sourceId, tab.id);
                      }
                    }}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      className={`repo-tab${isActive ? " active" : ""}`}
                      disabled={locked}
                      title={`${tab.path}${tab.branch ? ` · ${tab.branch}` : ""}`}
                      draggable={!locked && !!onReorderTabs}
                      onDragStart={(event) => {
                        if (locked || !onReorderTabs) return;
                        setDraggedTabId(tab.id);
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("text/plain", tab.id);
                      }}
                      onDragEnd={() => {
                        setDraggedTabId(null);
                        setDragOverTabId(null);
                      }}
                      onClick={() => {
                        if (!locked) onSelectTab?.(tab.id);
                      }}
                      onAuxClick={(event) => {
                        if (event.button === 1 && !locked) {
                          event.preventDefault();
                          onCloseTab?.(tab.id);
                        }
                      }}
                    >
                      <svg
                        className="repo-tab-icon"
                        viewBox="0 0 16 16"
                        width="13"
                        height="13"
                        aria-hidden="true"
                      >
                        <path
                          fill="currentColor"
                          d="M1.75 2.5A1.75 1.75 0 0 1 3.5.75h3.1c.46 0 .9.18 1.24.51l.65.65c.1.1.24.16.38.16h3.63a1.75 1.75 0 0 1 1.75 1.75v7.93a1.75 1.75 0 0 1-1.75 1.75h-9a1.75 1.75 0 0 1-1.75-1.75V2.5Zm1.75-.25a.25.25 0 0 0-.25.25v9.25c0 .14.11.25.25.25h9a.25.25 0 0 0 .25-.25V3.82a.25.25 0 0 0-.25-.25H8.87a1.75 1.75 0 0 1-1.24-.51l-.65-.65a.25.25 0 0 0-.18-.07H3.5Z"
                        />
                      </svg>
                      <strong className="truncate">{tab.name}</strong>
                      {typeof tab.dirtyCount === "number" &&
                        tab.dirtyCount > 0 && (
                          <span
                            className="repo-tab-dirty"
                            aria-label={`${tab.dirtyCount} cambios`}
                          >
                            {tab.dirtyCount}
                          </span>
                        )}
                    </button>
                    {onCloseTab && (
                      <button
                        type="button"
                        className="repo-tab-close"
                        disabled={locked}
                        aria-label={`Cerrar ${tab.name}`}
                        title={`Cerrar ${tab.name} (⌘W / Ctrl+W)`}
                        onClick={() => {
                          if (!locked) onCloseTab(tab.id);
                        }}
                      >
                        ×
                      </button>
                    )}
                  </div>
                );
              })
            ) : (
              <div
                className="repo-tab active"
                role="tab"
                aria-selected="true"
                title={repo?.path ?? "Sin repositorio abierto"}
              >
                <svg
                  className="repo-tab-icon"
                  viewBox="0 0 16 16"
                  width="13"
                  height="13"
                  aria-hidden="true"
                >
                  <path
                    fill="currentColor"
                    d="M1.75 2.5A1.75 1.75 0 0 1 3.5.75h3.1c.46 0 .9.18 1.24.51l.65.65c.1.1.24.16.38.16h3.63a1.75 1.75 0 0 1 1.75 1.75v7.93a1.75 1.75 0 0 1-1.75 1.75h-9a1.75 1.75 0 0 1-1.75-1.75V2.5Zm1.75-.25a.25.25 0 0 0-.25.25v9.25c0 .14.11.25.25.25h9a.25.25 0 0 0 .25-.25V3.82a.25.25 0 0 0-.25-.25H8.87a1.75 1.75 0 0 1-1.24-.51l-.65-.65a.25.25 0 0 0-.18-.07H3.5Z"
                  />
                </svg>
                <strong className="truncate">
                  {repo?.name ?? "Sin repositorio"}
                </strong>
              </div>
            )}
          </div>
          <button
            type="button"
            className="repo-tab-add"
            disabled={locked}
            aria-label="Abrir"
            title={openDescription}
            aria-describedby={
              hint === openDescription ? "command-help" : undefined
            }
            onFocus={() => setHint(openDescription)}
            onBlur={() => setHint("")}
            onMouseEnter={() => setHint(openDescription)}
            onClick={() => {
              if (!locked) onOpen();
            }}
          >
            <PlusIcon aria-hidden="true" />
          </button>
        </div>
        {(onLibrary ||
          onCommandPalette ||
          onToggleSimpleMode ||
          hasSettingsMenu) && (
          <div className="header-utilities">
            {onToggleSimpleMode && (
              <button
                type="button"
                className={`header-mode-btn${simpleMode ? " active" : ""}`}
                disabled={locked}
                aria-pressed={!!simpleMode}
                aria-label={
                  simpleMode ? "Modo Simple activo" : "Activar Modo Simple"
                }
                title={
                  simpleMode
                    ? "Modo Simple activo: pulsa para volver a Modo Completo"
                    : "Modo Simple: oculta herramientas avanzadas para enfocarte en cambios, commits y sincronización"
                }
                onClick={() => {
                  if (!locked) onToggleSimpleMode();
                }}
              >
                {simpleMode ? "Simple" : "Completo"}
              </button>
            )}
            {onCommandPalette && (
              <button
                type="button"
                className="header-kbd-btn"
                disabled={locked}
                aria-label="Paleta de comandos"
                title="Abrir paleta de comandos (⌘K / Ctrl+K)"
                onClick={() => {
                  if (!locked) onCommandPalette();
                }}
              >
                <kbd>⌘K</kbd>
              </button>
            )}
            {onLibrary && (
              <button
                type="button"
                className="header-icon-btn"
                disabled={locked}
                aria-label="Biblioteca de repositorios"
                title="Biblioteca de repositorios"
                onClick={() => {
                  if (!locked) onLibrary();
                }}
              >
                <span className="menu-item-icon tone-git" aria-hidden="true">
                  <AnimLibraryIcon width={14} height={14} />
                </span>
              </button>
            )}
            {hasSettingsMenu && (
              <div className="header-settings-anchor" ref={settingsAnchorRef}>
                <button
                  ref={settingsButtonRef}
                  type="button"
                  className={`header-icon-btn header-settings-btn${settingsOpen ? " active" : ""}`}
                  disabled={locked}
                  aria-label="Ajustes y ayuda"
                  aria-haspopup="menu"
                  aria-expanded={settingsOpen}
                  title="Ajustes y ayuda"
                  onClick={() => {
                    if (!locked) setSettingsOpen((open) => !open);
                  }}
                >
                  <GearIcon className="tone-forge" aria-hidden="true" />
                </button>
                {settingsOpen && (
                  <div
                    className="header-settings-popover"
                    role="menu"
                    aria-label="Ajustes y ayuda"
                  >
                    {(onAppearance || onEnvironment || onActivity) && (
                      <div className="header-settings-group">
                        <div className="header-settings-title tone-git">
                          PREFERENCIAS
                        </div>
                        {onAppearance && (
                          <button
                            type="button"
                            role="menuitem"
                            className="header-settings-item"
                            onClick={() => {
                              setSettingsOpen(false);
                              onAppearance();
                            }}
                          >
                            <span className="header-settings-item-label">
                              <span
                                className="menu-item-icon tone-git"
                                aria-hidden="true"
                              >
                                <AnimPaletteIcon width={14} height={14} />
                              </span>
                              <span>Apariencia y colores…</span>
                            </span>
                            {themeSwatches && themeSwatches.length > 0 && (
                              <span
                                className="appearance-swatches"
                                aria-hidden="true"
                              >
                                {themeSwatches.map((hex) => (
                                  <span
                                    key={hex}
                                    className="appearance-swatch-dot"
                                    style={{ backgroundColor: hex }}
                                  />
                                ))}
                              </span>
                            )}
                          </button>
                        )}
                        {onEnvironment && (
                          <button
                            type="button"
                            role="menuitem"
                            className="header-settings-item"
                            onClick={() => {
                              setSettingsOpen(false);
                              onEnvironment();
                            }}
                          >
                            <span className="header-settings-item-label">
                              <span
                                className="menu-item-icon tone-green"
                                aria-hidden="true"
                              >
                                <DesktopIcon />
                              </span>
                              <span>Entorno y motor Git…</span>
                            </span>
                          </button>
                        )}
                        {onActivity && (
                          <button
                            type="button"
                            role="menuitem"
                            className="header-settings-item"
                            onClick={() => {
                              setSettingsOpen(false);
                              onActivity();
                            }}
                          >
                            <span className="header-settings-item-label">
                              <span
                                className="menu-item-icon tone-amber"
                                aria-hidden="true"
                              >
                                <ActivityLogIcon />
                              </span>
                              <span>Actividad y diagnóstico…</span>
                            </span>
                          </button>
                        )}
                      </div>
                    )}
                    {(onShortcuts || onQuickGuide) && (
                      <div className="header-settings-group">
                        <div className="header-settings-title tone-forge">
                          AYUDA
                        </div>
                        {onShortcuts && (
                          <button
                            type="button"
                            role="menuitem"
                            className="header-settings-item"
                            onClick={() => {
                              setSettingsOpen(false);
                              onShortcuts();
                            }}
                          >
                            <span className="header-settings-item-label">
                              <span
                                className="menu-item-icon tone-forge"
                                aria-hidden="true"
                              >
                                <KeyboardIcon />
                              </span>
                              <span>Atajos de teclado…</span>
                            </span>
                          </button>
                        )}
                        {onQuickGuide && (
                          <button
                            type="button"
                            role="menuitem"
                            className="header-settings-item"
                            onClick={() => {
                              setSettingsOpen(false);
                              onQuickGuide();
                            }}
                          >
                            <span className="header-settings-item-label">
                              <span
                                className="menu-item-icon tone-cyan"
                                aria-hidden="true"
                              >
                                <QuestionMarkCircledIcon />
                              </span>
                              <span>Guía rápida…</span>
                            </span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {repo && (
        <div className="header-toolbar">
          <div className="toolbar-left">
            <div
              className="toolbar-branch"
              title={repo.branch ?? repo.head ?? "Sin commits"}
            >
              <svg
                className="tone-git"
                viewBox="0 0 16 16"
                width="12"
                height="12"
                aria-hidden="true"
              >
                <path
                  fill="currentColor"
                  d="M5 3.25a1.75 1.75 0 1 1-1 1.58V9.2a1.75 1.75 0 1 1-1.5 0V4.83A1.75 1.75 0 0 1 5 3.25Zm6 0a1.75 1.75 0 1 1-1 1.58v1.02A2.9 2.9 0 0 1 7.1 8.75H5.5a1.4 1.4 0 0 0-1.4 1.4v.02a1.75 1.75 0 1 1-1.6 0v-.02A2.9 2.9 0 0 1 5.4 7.25h1.7a1.4 1.4 0 0 0 1.4-1.4V4.83A1.75 1.75 0 0 1 11 3.25Z"
                />
              </svg>
              <span className="truncate">{branchText}</span>
            </div>
          </div>

          <div
            className="toolbar-center command-strip"
            role="group"
            aria-label="Comandos Git básicos"
          >
            {visibleActions.map((action, index) => {
              const unavailable = !action.run || !!(action.needsRepo && !repo);
              const description = locked
                ? "Hay una operación en curso. Espera a que termine."
                : !action.run
                  ? action.description
                  : action.needsRepo && !repo
                    ? "Abre un repositorio para utilizar esta acción."
                    : action.description;
              const Icon = action.icon;
              return (
                <button
                  key={action.label}
                  type="button"
                  className={`command-action ${action.accent ? "command-accent" : ""} ${index > 0 && action.group !== visibleActions[index - 1].group ? "command-group-start" : ""}`}
                  disabled={locked}
                  aria-disabled={unavailable || locked}
                  aria-label={action.label}
                  title={description}
                  aria-describedby={
                    hint === description ? "command-help" : undefined
                  }
                  onFocus={() => setHint(description)}
                  onBlur={() => setHint("")}
                  onMouseEnter={() => setHint(description)}
                  onClick={() => {
                    if (!unavailable && !locked) action.run?.();
                  }}
                >
                  <span
                    className={
                      action.tone
                        ? `command-action-icon ${action.tone}`
                        : "command-action-icon"
                    }
                    aria-hidden="true"
                  >
                    <Icon />
                  </span>
                  <span>{action.label}</span>
                </button>
              );
            })}
          </div>

          <div className="toolbar-right">{externalSlot}</div>
        </div>
      )}

      {hint && (
        <div id="command-help" className="command-help" role="tooltip">
          {hint}
        </div>
      )}
    </header>
  );
}
