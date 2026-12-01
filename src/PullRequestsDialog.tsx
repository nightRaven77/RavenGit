import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { LockClosedIcon } from "@radix-ui/react-icons";
import DialogBanner from "./DialogBanner";
import type {
  BranchesState,
  ForgeInfo,
  IssueItem,
  IssuesOutcome,
  PullRequestItem,
  PullRequestsOutcome,
} from "./types";

export interface PullRequestsDialogProps {
  repoId: string;
  repoName: string;
  branches: readonly string[];
  cachedItems?: PullRequestItem[];
  onLoaded: (outcome: PullRequestsOutcome) => void;
  onAuthorize: () => void;
  onJumpToBranch: (branchRef: string) => void;
  onBranchCreated?: () => Promise<boolean>;
  onClose: () => void;
}

function errorMessage(reason: unknown): string {
  if (typeof reason === "object" && reason && "message" in reason) {
    return String(reason.message);
  }
  return "No se pudo completar la operación con el proveedor remoto.";
}

export default function PullRequestsDialog({
  repoId,
  repoName,
  branches,
  cachedItems,
  onLoaded,
  onAuthorize,
  onJumpToBranch,
  onBranchCreated,
  onClose,
}: PullRequestsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<"prs" | "issues">("prs");
  const [info, setInfo] = useState<ForgeInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(true);
  const [fetching, setFetching] = useState(false);
  const [fetchingIssues, setFetchingIssues] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [items, setItems] = useState<PullRequestItem[] | null>(
    cachedItems ?? null,
  );
  const [issues, setIssues] = useState<IssueItem[] | null>(null);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [issuesFetchedAt, setIssuesFetchedAt] = useState<number | null>(null);
  const [creatingIssue, setCreatingIssue] = useState<number | null>(null);
  const [branchDraft, setBranchDraft] = useState("");
  const [switchAfterCreate, setSwitchAfterCreate] = useState(true);
  const [branchBusy, setBranchBusy] = useState(false);

  useEffect(() => {
    const el = dialogRef.current;
    const previous = document.activeElement;
    el?.showModal?.();
    return () => {
      el?.close?.();
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus();
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    setLoadingInfo(true);
    setError("");
    void invoke<ForgeInfo>("read_forge_info", { id: repoId })
      .then((loaded) => {
        if (active) setInfo(loaded);
      })
      .catch((reason) => {
        if (active) setError(errorMessage(reason));
      })
      .finally(() => {
        if (active) setLoadingInfo(false);
      });
    return () => {
      active = false;
    };
  }, [repoId]);

  async function handleFetch() {
    setFetching(true);
    setError("");
    try {
      const outcome = await invoke<PullRequestsOutcome>("fetch_pull_requests", {
        id: repoId,
      });
      setItems(outcome.items);
      setFetchedAt(outcome.fetchedAt);
      onLoaded(outcome);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setFetching(false);
    }
  }

  async function handleFetchIssues() {
    setFetchingIssues(true);
    setError("");
    try {
      const outcome = await invoke<IssuesOutcome>("fetch_forge_issues", {
        id: repoId,
      });
      setIssues(outcome.items);
      setIssuesFetchedAt(outcome.fetchedAt);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setFetchingIssues(false);
    }
  }

  async function handleCreateBranchFromIssue(issue: IssueItem) {
    const targetName = branchDraft.trim();
    if (!targetName || branchBusy) return;
    setBranchBusy(true);
    setError("");
    setNotice("");
    try {
      const state = await invoke<BranchesState>("read_branches", {
        id: repoId,
      });
      if (state.restriction) {
        setError(state.restriction);
        return;
      }
      await invoke("edit_branch", {
        id: repoId,
        token: state.token,
        edit: { kind: "create", name: targetName },
      });
      if (switchAfterCreate) {
        const refreshed = await invoke<BranchesState>("read_branches", {
          id: repoId,
        });
        await invoke("edit_branch", {
          id: repoId,
          token: refreshed.token,
          edit: { kind: "switch", name: targetName },
        });
      }
      await onBranchCreated?.();
      setCreatingIssue(null);
      setNotice(
        `Rama «${targetName}» creada desde la incidencia #${issue.number}${switchAfterCreate ? " y activada" : ""}.`,
      );
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBranchBusy(false);
    }
  }

  async function handleOpenUrl(url: string) {
    setError("");
    try {
      await invoke<string>("open_forge_url", { id: repoId, url });
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  const providerLabel =
    info?.provider === "github"
      ? "GitHub"
      : info?.provider === "gitlab"
        ? "GitLab"
        : "Proveedor no detectado";
  const isGitlab = info?.provider === "gitlab";
  const nounPlural = isGitlab ? "MRs" : "PRs";

  return (
    <dialog
      ref={dialogRef}
      className="operation-dialog pr-dialog"
      aria-labelledby="pr-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!branchBusy) onClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current && !branchBusy) onClose();
      }}
    >
      <header className="env-dialog-head">
        <div>
          <span className="trust-dialog-eyebrow">INTEGRACIÓN OPT-IN</span>
          <h2 id="pr-dialog-title">Pull Requests / MRs · {repoName}</h2>
          <p className="worktree-dialog-sub">
            Consulta explícita bajo demanda mediante tu CLI local (
            <code>gh</code> / <code>glab</code>).
          </p>
        </div>
        <button
          type="button"
          className="modal-close"
          onClick={onClose}
          disabled={branchBusy}
          aria-label="Cerrar Pull Requests"
        >
          ×
        </button>
      </header>

      <div className="banner notice pr-privacy-note" role="status">
        <LockClosedIcon aria-hidden="true" />
        <span>
          RavenGit nunca consulta GitHub ni GitLab en segundo plano. Pulsa el
          botón de consulta cuando quieras actualizar la lista.
        </span>
      </div>

      <div
        className="dialog-segmented"
        role="tablist"
        aria-label="Secciones de forja"
        style={{ marginBottom: 12 }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "prs"}
          aria-pressed={tab === "prs"}
          className="button"
          onClick={() => setTab("prs")}
        >
          Pull Requests / MRs
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "issues"}
          aria-pressed={tab === "issues"}
          className="button"
          onClick={() => setTab("issues")}
        >
          Incidencias / Issues
        </button>
      </div>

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
          variant="notice"
          onDismiss={() => setNotice("")}
          dismissLabel="Cerrar aviso"
        >
          {notice}
        </DialogBanner>
      )}

      {loadingInfo ? (
        <p className="pr-muted">Inspeccionando remotos locales…</p>
      ) : info ? (
        <section className="pr-meta-card" aria-label="Proveedor remoto">
          <div className="pr-meta-row">
            <div>
              <strong>{providerLabel}</strong>
              {info.repoSlug ? (
                <p>
                  Remoto <code>{info.remoteName}</code> ·{" "}
                  <code>{info.repoSlug}</code>
                </p>
              ) : (
                <p>
                  No se detectó un remoto HTTPS/SSH de GitHub ni GitLab en este
                  repositorio.
                </p>
              )}
            </div>
            {info.cliName && (
              <span
                className={`env-status-pill ${info.cliAvailable ? "ok" : "warn"}`}
              >
                {info.cliAvailable
                  ? `${info.cliName} disponible`
                  : `Falta ${info.cliName}`}
              </span>
            )}
          </div>

          {!info.trusted && (
            <div className="pr-untrusted-row">
              <span>
                El repositorio está en modo solo lectura. Autorízalo antes de
                consultar o abrir enlaces del proveedor.
              </span>
              <button
                type="button"
                className="button primary"
                onClick={onAuthorize}
              >
                Autorizar repositorio…
              </button>
            </div>
          )}

          <div className="pr-actions-row">
            {tab === "prs" ? (
              <button
                type="button"
                className="button primary"
                disabled={
                  fetching ||
                  !info.trusted ||
                  !info.provider ||
                  !info.cliAvailable
                }
                onClick={() => void handleFetch()}
              >
                {fetching
                  ? `Consultando ${nounPlural}…`
                  : "Consultar PRs / MRs"}
              </button>
            ) : (
              <button
                type="button"
                className="button primary"
                disabled={
                  fetchingIssues ||
                  !info.trusted ||
                  !info.provider ||
                  !info.cliAvailable
                }
                onClick={() => void handleFetchIssues()}
              >
                {fetchingIssues
                  ? "Consultando incidencias…"
                  : "Consultar incidencias"}
              </button>
            )}
            {info.createPrUrl && info.currentBranch && (
              <button
                type="button"
                className="button"
                disabled={!info.trusted}
                onClick={() => void handleOpenUrl(info.createPrUrl!)}
              >
                Crear {isGitlab ? "MR" : "PR"} para {info.currentBranch}
              </button>
            )}
            {info.webUrl && (
              <button
                type="button"
                className="button"
                disabled={!info.trusted}
                onClick={() => void handleOpenUrl(info.webUrl!)}
              >
                Abrir repositorio en {providerLabel}
              </button>
            )}
          </div>
        </section>
      ) : null}

      {tab === "prs" ? (
        <div className="pr-results">
          {items === null ? (
            <p className="pr-muted">
              No se ha realizado ninguna consulta de red en esta sesión.
            </p>
          ) : items.length === 0 ? (
            <p className="pr-muted">
              No hay {nounPlural} abiertos en este repositorio.
            </p>
          ) : (
            <>
              <div className="pr-results-head">
                <strong>
                  {items.length} {nounPlural} abiertos
                </strong>
                {fetchedAt && (
                  <span>
                    Actualizado a las{" "}
                    {new Date(fetchedAt * 1000).toLocaleTimeString("es-MX")}
                  </span>
                )}
              </div>
              <ul className="pr-list">
                {items.map((item) => {
                  const localBranchRef = `refs/heads/${item.headBranch}`;
                  const hasLocalBranch = branches.includes(localBranchRef);
                  return (
                    <li key={item.number} className="pr-item">
                      <div className="pr-item-main">
                        <div className="pr-item-title-row">
                          <code className="pr-number">#{item.number}</code>
                          <span
                            className={`pr-state-pill ${item.state === "draft" ? "draft" : "open"}`}
                          >
                            {item.state === "draft" ? "Borrador" : "Abierto"}
                          </span>
                          <strong className="pr-title">{item.title}</strong>
                        </div>
                        <div className="pr-item-meta">
                          <code>
                            {item.headBranch} → {item.baseBranch}
                          </code>
                          <span>por {item.author}</span>
                        </div>
                      </div>
                      <div className="pr-item-actions">
                        {hasLocalBranch && (
                          <button
                            type="button"
                            className="button"
                            onClick={() => {
                              onJumpToBranch(localBranchRef);
                              onClose();
                            }}
                          >
                            Localizar rama
                          </button>
                        )}
                        <button
                          type="button"
                          className="button"
                          disabled={!info?.trusted}
                          onClick={() => void handleOpenUrl(item.url)}
                        >
                          Abrir en navegador
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      ) : (
        <div className="pr-results">
          {issues === null ? (
            <p className="pr-muted">
              Pulsa «Consultar incidencias» para cargar las incidencias abiertas
              y crear ramas basadas en ellas.
            </p>
          ) : issues.length === 0 ? (
            <p className="pr-muted">
              No hay incidencias abiertas en este repositorio.
            </p>
          ) : (
            <>
              <div className="pr-results-head">
                <strong>{issues.length} incidencias abiertas</strong>
                {issuesFetchedAt && (
                  <span>
                    Actualizado a las{" "}
                    {new Date(issuesFetchedAt * 1000).toLocaleTimeString(
                      "es-MX",
                    )}
                  </span>
                )}
              </div>
              <ul className="pr-list">
                {issues.map((issue) => (
                  <li key={issue.number} className="pr-item">
                    <div className="pr-item-main">
                      <div className="pr-item-title-row">
                        <code className="pr-number">#{issue.number}</code>
                        <strong className="pr-title">{issue.title}</strong>
                      </div>
                      <div className="pr-item-meta">
                        <span>por {issue.author}</span>
                        {issue.labels.length > 0 && (
                          <span>· {issue.labels.join(", ")}</span>
                        )}
                      </div>
                      {creatingIssue === issue.number && (
                        <div className="issue-branch-form">
                          <label>
                            Nombre de la nueva rama
                            <input
                              type="text"
                              value={branchDraft}
                              maxLength={255}
                              disabled={branchBusy}
                              onChange={(e) => setBranchDraft(e.target.value)}
                            />
                          </label>
                          <label>
                            <input
                              type="checkbox"
                              checked={switchAfterCreate}
                              disabled={branchBusy}
                              onChange={(e) =>
                                setSwitchAfterCreate(e.target.checked)
                              }
                            />{" "}
                            Cambiar a la nueva rama al crearla
                          </label>
                          <div className="pr-item-actions">
                            <button
                              type="button"
                              className="button primary"
                              disabled={branchBusy || !branchDraft.trim()}
                              onClick={() =>
                                void handleCreateBranchFromIssue(issue)
                              }
                            >
                              {branchBusy
                                ? "Creando rama…"
                                : "Confirmar creación de rama"}
                            </button>
                            <button
                              type="button"
                              className="button"
                              disabled={branchBusy}
                              onClick={() => setCreatingIssue(null)}
                            >
                              Cancelar
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="pr-item-actions">
                      <button
                        type="button"
                        className="button"
                        disabled={!info?.trusted || branchBusy}
                        onClick={() => {
                          setCreatingIssue(issue.number);
                          setBranchDraft(issue.suggestedBranch);
                        }}
                      >
                        Crear rama…
                      </button>
                      <button
                        type="button"
                        className="button"
                        disabled={!info?.trusted}
                        onClick={() => void handleOpenUrl(issue.url)}
                      >
                        Abrir en navegador
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      <footer className="shortcuts-footer">
        <span>
          Las credenciales permanecen en tu CLI oficial (<code>gh</code> /{" "}
          <code>glab</code>).
        </span>
        <button
          type="button"
          className="button"
          disabled={branchBusy}
          onClick={onClose}
        >
          Cerrar
        </button>
      </footer>
    </dialog>
  );
}
