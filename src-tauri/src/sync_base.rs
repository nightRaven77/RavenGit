use crate::{
    branches,
    git::{self, GitError, Repository, Result},
    merge, remotes,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

static NEXT: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteOption {
    pub name: String,
    pub url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    #[serde(skip)]
    branch_token: String,
    #[serde(skip)]
    config_token: Vec<u8>,
    pub token: String,
    pub trusted: bool,
    pub current_branch: Option<String>,
    pub branches: Vec<String>,
    pub default_base_branch: Option<String>,
    pub remotes: Vec<RemoteOption>,
    pub default_remote: Option<String>,
    pub restriction: Option<String>,
    pub integration_restriction: Option<String>,
    pub pending_changes: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub token: String,
    pub remote: String,
    pub url: String,
    pub base_branch: String,
    pub current_branch: String,
    pub same_branch: bool,
    pub local_base_hash: String,
    pub remote_base_hash: String,
    pub base_relation: &'static str,
    pub base_incoming: usize,
    pub base_local: usize,
    pub can_sync_base: bool,
    pub merge: merge::Preview,
    pub can_confirm: bool,
    pub fetched_at: u64,
}

#[derive(Debug)]
pub struct Plan {
    pub view: Preview,
    options_token: String,
    tracking_ref: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BaseSyncHint {
    pub remote: String,
    pub base_branch: String,
    pub current_branch: String,
    pub incoming: usize,
    pub base_updated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub message: String,
    pub warning: Option<String>,
    pub base_updated: bool,
    pub merged: bool,
    pub merge_pending: bool,
}

fn try_resolve_commit(repo: &Repository, reference: &str) -> Result<Option<String>> {
    let output = remotes::command(
        repo,
        &["rev-parse", "--verify", &format!("{reference}^{{commit}}")],
        false,
    )?;
    if !output.success {
        return Ok(None);
    }
    let hash = String::from_utf8(output.bytes)
        .map_err(|_| error("SYNC_BASE_FORMAT", "La referencia no es UTF-8."))?;
    let trimmed = hash.trim();
    if trimmed.is_empty() {
        Ok(None)
    } else {
        Ok(Some(trimmed.to_string()))
    }
}

fn branch_remote_matches(repo: &Repository, branch: &str, remote: &str) -> Result<bool> {
    let key = format!("branch.{branch}.remote");
    let output = remotes::command(repo, &["config", "--null", "--get-all", &key], false)?;
    if !output.success {
        if output.bytes.is_empty() {
            return Ok(true);
        }
        return Err(error(
            "SYNC_BASE_CONFIG",
            "No se pudo comprobar la configuración de seguimiento de la rama.",
        ));
    }
    let text = String::from_utf8(output.bytes).map_err(|_| {
        error(
            "SYNC_BASE_CONFIG",
            "La configuración de la rama no es UTF-8.",
        )
    })?;
    let values: Vec<&str> = text.split_terminator('\0').collect();
    Ok(values.is_empty() || values == [remote])
}

pub(crate) fn checked_out_branches(repo: &Repository) -> Result<HashSet<String>> {
    let mut branches = HashSet::new();
    let worktrees = remotes::command(repo, &["worktree", "list", "--porcelain"], false)?;
    if worktrees.success
        && let Ok(text) = String::from_utf8(worktrees.bytes)
    {
        for line in text.lines() {
            if let Some(name) = line.strip_prefix("branch refs/heads/")
                && !name.is_empty()
            {
                branches.insert(name.to_string());
            }
        }
    }
    let head = remotes::command(repo, &["symbolic-ref", "--quiet", "HEAD"], false)?;
    if head.success
        && let Ok(text) = String::from_utf8(head.bytes)
        && let Some(name) = text.trim().strip_prefix("refs/heads/")
        && !name.is_empty()
    {
        branches.insert(name.to_string());
    }
    Ok(branches)
}

pub(crate) fn pick_base_branch_for_remote(
    repo: &Repository,
    remote: &str,
    current_branch: &str,
    remote_branch: Option<&str>,
) -> Result<Option<String>> {
    let output = remotes::command(
        repo,
        &["for-each-ref", "--format=%(refname:short)", "refs/heads/"],
        false,
    )?;
    if !output.success {
        return Err(error(
            "SYNC_BASE_BRANCH",
            "No se pudieron listar las ramas locales.",
        ));
    }
    let text = String::from_utf8(output.bytes)
        .map_err(|_| error("SYNC_BASE_BRANCH", "La lista de ramas locales no es UTF-8."))?;
    let local_branches: HashSet<&str> = text.lines().filter(|line| !line.is_empty()).collect();

    for candidate in ["main", "master", "develop"] {
        if !local_branches.contains(candidate)
            || candidate == current_branch
            || remote_branch == Some(candidate)
        {
            continue;
        }
        if branch_remote_matches(repo, candidate, remote)? {
            return Ok(Some(candidate.to_string()));
        }
    }
    Ok(None)
}

pub(crate) fn fast_forward_local_branch_safely(
    repo: &Repository,
    branch: &str,
    tracking_ref: &str,
    checked_out: &HashSet<String>,
) -> Result<bool> {
    if checked_out.contains(branch) {
        return Ok(false);
    }
    let local_ref = format!("refs/heads/{branch}");
    if !remotes::command(repo, &["check-ref-format", &local_ref], false)?.success
        || !remotes::command(repo, &["check-ref-format", tracking_ref], false)?.success
    {
        return Ok(false);
    }
    if remotes::command(repo, &["symbolic-ref", "--quiet", &local_ref], false)?.success
        || remotes::command(repo, &["symbolic-ref", "--quiet", tracking_ref], false)?.success
    {
        return Ok(false);
    }
    let Some(local_hash) = try_resolve_commit(repo, &local_ref)? else {
        return Ok(false);
    };
    let Some(remote_hash) = try_resolve_commit(repo, tracking_ref)? else {
        return Ok(false);
    };
    if local_hash == remote_hash {
        return Ok(false);
    }
    if !remotes::command(
        repo,
        &["merge-base", "--is-ancestor", &local_hash, &remote_hash],
        false,
    )?
    .success
    {
        return Ok(false);
    }
    let reflog = format!("ravengit: fast-forward {branch} from {tracking_ref}");
    let update = remotes::command(
        repo,
        &[
            "update-ref",
            "-m",
            &reflog,
            &local_ref,
            &remote_hash,
            &local_hash,
        ],
        false,
    )?;
    Ok(update.success)
}

pub(crate) fn fast_forward_inactive_branches_for_remote(
    repo: &Repository,
    remote: &str,
) -> Result<Vec<String>> {
    let checked_out = checked_out_branches(repo)?;
    let refs_output = remotes::command(
        repo,
        &[
            "for-each-ref",
            "--format=%(refname:short)%00%(upstream)",
            "refs/heads/",
        ],
        false,
    )?;
    if !refs_output.success {
        return Err(error(
            "SYNC_BASE_BRANCH",
            "No se pudieron leer las ramas locales.",
        ));
    }
    let refs_text = String::from_utf8(refs_output.bytes)
        .map_err(|_| error("SYNC_BASE_BRANCH", "Las referencias locales no son UTF-8."))?;

    let prefix = format!("refs/remotes/{remote}/");
    let mut local_branches = HashSet::new();
    let mut seen_targets = HashSet::new();
    let mut targets: Vec<(String, String)> = Vec::new();

    for line in refs_text.lines() {
        let Some((branch, upstream)) = line.split_once('\0') else {
            continue;
        };
        if branch.is_empty() {
            continue;
        }
        local_branches.insert(branch.to_string());
        if upstream.starts_with(&prefix) && seen_targets.insert(branch.to_string()) {
            targets.push((branch.to_string(), upstream.to_string()));
        }
    }

    for candidate in ["main", "master", "develop"] {
        if !local_branches.contains(candidate) || seen_targets.contains(candidate) {
            continue;
        }
        if !branch_remote_matches(repo, candidate, remote)? {
            continue;
        }
        let tracking_ref = format!("refs/remotes/{remote}/{candidate}");
        if try_resolve_commit(repo, &tracking_ref)?.is_some()
            && seen_targets.insert(candidate.to_string())
        {
            targets.push((candidate.to_string(), tracking_ref));
        }
    }

    let mut updated = Vec::new();
    for (branch, tracking_ref) in targets {
        if fast_forward_local_branch_safely(repo, &branch, &tracking_ref, &checked_out)? {
            updated.push(branch);
        }
    }
    updated.sort();
    updated.dedup();
    Ok(updated)
}

pub(crate) fn detect_base_behind_hint(
    repo: &Repository,
    remote: &str,
    updated_branches: &[String],
) -> Result<Option<BaseSyncHint>> {
    let head = remotes::command(repo, &["symbolic-ref", "--quiet", "HEAD"], false)?;
    if !head.success {
        return Ok(None);
    }
    let head_text = match String::from_utf8(head.bytes) {
        Ok(text) => text,
        Err(_) => return Ok(None),
    };
    let Some(current_branch) = head_text.trim().strip_prefix("refs/heads/") else {
        return Ok(None);
    };
    if current_branch.is_empty() {
        return Ok(None);
    }
    let Some(base_branch) = pick_base_branch_for_remote(repo, remote, current_branch, None)? else {
        return Ok(None);
    };
    let Some(current_hash) = try_resolve_commit(repo, &format!("refs/heads/{current_branch}"))?
    else {
        return Ok(None);
    };
    let Some(remote_base_hash) =
        try_resolve_commit(repo, &format!("refs/remotes/{remote}/{base_branch}"))?
    else {
        return Ok(None);
    };
    let range = format!("{current_hash}..{remote_base_hash}");
    let count_output = remotes::command(repo, &["rev-list", "--count", &range, "--"], false)?;
    if !count_output.success {
        return Ok(None);
    }
    let Ok(count_text) = String::from_utf8(count_output.bytes) else {
        return Ok(None);
    };
    let Ok(incoming) = count_text.trim().parse::<usize>() else {
        return Ok(None);
    };
    if incoming == 0 {
        return Ok(None);
    }
    Ok(Some(BaseSyncHint {
        remote: remote.to_string(),
        base_updated: updated_branches.iter().any(|branch| branch == &base_branch),
        base_branch,
        current_branch: current_branch.to_string(),
        incoming,
    }))
}

fn error(code: &'static str, message: &str) -> GitError {
    GitError::new(code, message)
}

fn pick_default_base(branches: &[String], current: Option<&str>) -> Option<String> {
    for candidate in ["main", "master", "develop"] {
        if branches.iter().any(|name| name == candidate) {
            return Some(candidate.into());
        }
    }
    if let Some(current_name) = current
        && let Some(other) = branches.iter().find(|name| name.as_str() != current_name)
    {
        return Some(other.clone());
    }
    branches.first().cloned()
}

pub fn options(repo: &Repository, trusted: bool) -> Result<Options> {
    if !trusted {
        return Ok(Options {
            branch_token: String::new(),
            config_token: vec![],
            token: String::new(),
            trusted: false,
            current_branch: None,
            branches: vec![],
            default_base_branch: None,
            remotes: vec![],
            default_remote: None,
            restriction: None,
            integration_restriction: None,
            pending_changes: 0,
        });
    }

    let branch_state = branches::read(repo, true)?;
    let remotes_state = remotes::read(repo, true)?;
    let config = remotes::command(repo, &["config", "--includes", "--null", "--list"], false)?;
    if !config.success {
        return Err(error(
            "SYNC_BASE_CONFIG",
            "No se pudo comprobar la configuración de Git.",
        ));
    }

    let available_remotes: Vec<RemoteOption> = remotes_state
        .remotes
        .into_iter()
        .filter(|remote| remote.editable && remote.fetch_allowed)
        .map(|remote| RemoteOption {
            url: remote.fetch_urls.into_iter().next().unwrap_or_default(),
            name: remote.name,
        })
        .collect();

    let default_remote = available_remotes
        .iter()
        .find(|remote| remote.name == "origin")
        .or_else(|| available_remotes.first())
        .map(|remote| remote.name.clone());

    let local_branches: Vec<String> = branch_state
        .branches
        .into_iter()
        .map(|branch| branch.name)
        .collect();
    let current_branch = branch_state.current;
    let default_base_branch = pick_default_base(&local_branches, current_branch.as_deref());

    let restriction = branch_state.hard_restriction.or_else(|| {
        if current_branch.is_none() {
            Some("Cambia a una rama local antes de sincronizar una rama base.".into())
        } else if available_remotes.is_empty() {
            Some(
                "Configura un remoto con acceso de Fetch antes de sincronizar una rama base."
                    .into(),
            )
        } else if local_branches.is_empty() {
            Some("Crea el primer commit antes de sincronizar una rama base.".into())
        } else {
            None
        }
    });

    let integration_restriction = if restriction.is_none() && branch_state.pending_changes > 0 {
        Some(branch_state.restriction.unwrap_or_else(|| {
            "Guarda tus cambios en un commit o usa Stash antes de sincronizar la rama base.".into()
        }))
    } else {
        None
    };

    let mut digest = Sha256::new();
    for value in [&branch_state.token, &remotes_state.token] {
        digest.update(value.as_bytes());
    }

    Ok(Options {
        branch_token: branch_state.token,
        config_token: config.bytes,
        token: format!("{:x}", digest.finalize()),
        trusted: true,
        current_branch,
        branches: local_branches,
        default_base_branch,
        remotes: available_remotes,
        default_remote,
        restriction,
        integration_restriction,
        pending_changes: branch_state.pending_changes,
    })
}

fn checked(repo: &Repository, token: &str, trusted: bool) -> Result<Options> {
    if !trusted {
        return Err(error(
            "UNTRUSTED",
            "Autoriza el repositorio antes de sincronizar una rama base.",
        ));
    }
    let state = options(repo, true)?;
    if state.token != token {
        return Err(error(
            "STALE",
            "El repositorio cambió. Actualiza y vuelve a revisar.",
        ));
    }
    if let Some(reason) = &state.restriction {
        return Err(GitError::new("SYNC_BASE_RESTRICTED", reason.clone()));
    }
    Ok(state)
}

fn resolve_commit(repo: &Repository, reference: &str) -> Result<String> {
    Ok(git::text(
        &repo.path,
        &["rev-parse", "--verify", &format!("{reference}^{{commit}}")],
    )?
    .trim()
    .to_string())
}

fn classify_base(incoming: usize, local: usize) -> &'static str {
    match (incoming, local) {
        (0, 0) => "upToDate",
        (0, _) => "ahead",
        (_, 0) => "fastForward",
        (_, _) => "diverged",
    }
}

pub fn preview(
    repo: &Repository,
    token: &str,
    remote: &str,
    base_branch: &str,
    trusted: bool,
) -> Result<Plan> {
    let state = checked(repo, token, trusted)?;
    merge::supported(repo)?;

    let selected_remote = state
        .remotes
        .iter()
        .find(|item| item.name == remote)
        .ok_or_else(|| {
            error(
                "SYNC_BASE_REMOTE",
                "Selecciona un remoto disponible para Fetch.",
            )
        })?;
    if !state.branches.iter().any(|name| name == base_branch) {
        return Err(error(
            "SYNC_BASE_BRANCH",
            "Selecciona una rama base local existente.",
        ));
    }

    let local_base_ref = format!("refs/heads/{base_branch}");
    let tracking_ref = format!("refs/remotes/{remote}/{base_branch}");
    if !remotes::command(repo, &["check-ref-format", &local_base_ref], false)?.success {
        return Err(error(
            "SYNC_BASE_BRANCH",
            "La rama base seleccionada no es válida.",
        ));
    }
    if remotes::command(repo, &["symbolic-ref", "--quiet", &local_base_ref], false)?.success
        || remotes::command(repo, &["symbolic-ref", "--quiet", &tracking_ref], false)?.success
    {
        return Err(error(
            "SYNC_BASE_REFERENCE",
            "La referencia seleccionada es simbólica. Revísala desde Git antes de sincronizar.",
        ));
    }

    let refspec = format!("+{local_base_ref}:{tracking_ref}");
    let fetch_output = remotes::command(
        repo,
        &[
            "fetch",
            "--no-all",
            "--atomic",
            "--no-tags",
            "--no-recurse-submodules",
            "--no-prune",
            "--no-prune-tags",
            "--no-write-fetch-head",
            "--no-auto-maintenance",
            "--no-write-commit-graph",
            "--refmap=",
            "--",
            remote,
            &refspec,
        ],
        true,
    )?;
    if !fetch_output.success {
        return Err(error(
            "SYNC_BASE_FETCH",
            "Fetch no se confirmó. Comprueba que la rama base exista en el remoto y tu conexión antes de repetir.",
        ));
    }

    let after = options(repo, true)?;
    if after.branch_token != state.branch_token
        || after.config_token != state.config_token
        || after.current_branch != state.current_branch
        || after.restriction.is_some()
    {
        return Err(error(
            "STALE",
            "Fetch pudo actualizar referencias, pero cambió el repositorio. Revisa de nuevo; no se modificaron ramas locales.",
        ));
    }

    let current_branch = after.current_branch.clone().ok_or_else(|| {
        error(
            "SYNC_BASE_DETACHED",
            "Cambia a una rama local antes de sincronizar.",
        )
    })?;
    let local_base_hash = resolve_commit(repo, &local_base_ref)?;
    let remote_base_hash = resolve_commit(repo, &tracking_ref)?;
    let range = format!("{local_base_hash}...{remote_base_hash}");
    let counts = git::text(
        &repo.path,
        &["rev-list", "--left-right", "--count", &range, "--"],
    )?;
    let numbers = counts
        .split_whitespace()
        .map(str::parse::<usize>)
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|_| {
            error(
                "SYNC_BASE_FORMAT",
                "No se pudo interpretar la comparación de la rama base.",
            )
        })?;
    let [base_local, base_incoming] = numbers.as_slice() else {
        return Err(error(
            "SYNC_BASE_FORMAT",
            "La comparación de la rama base está incompleta.",
        ));
    };

    let base_relation = classify_base(*base_incoming, *base_local);
    let same_branch = current_branch == base_branch;
    let local = branches::read(repo, true)?;
    let (can_sync_base, merge_preview, can_confirm) = if same_branch {
        let can_sync = base_relation == "fastForward";
        let preview = merge::preview_target_allowing_dirty(
            repo,
            &local.token,
            &tracking_ref,
            &remote_base_hash,
            true,
        )?;
        let confirmable = !preview.shallow && can_sync;
        (can_sync, preview, confirmable)
    } else {
        let can_sync = matches!(base_relation, "upToDate" | "fastForward");
        let target_hash = if base_relation == "fastForward" {
            &remote_base_hash
        } else {
            &local_base_hash
        };
        let preview = merge::preview_target_allowing_dirty(
            repo,
            &local.token,
            &local_base_ref,
            target_hash,
            true,
        )?;
        let confirmable = can_sync
            && !preview.shallow
            && (base_relation == "fastForward" || preview.relation != "upToDate");
        (can_sync, preview, confirmable)
    };

    let latest = options(repo, true)?;
    if latest.token != after.token {
        return Err(error(
            "STALE",
            "El repositorio cambió durante la revisión. Actualiza y vuelve a consultar.",
        ));
    }

    let fetched_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| error("SYNC_BASE_TIME", "No se pudo fechar la revisión."))?
        .as_secs();
    let mut digest = Sha256::new();
    digest.update(after.token.as_bytes());
    digest.update(local_base_hash.as_bytes());
    digest.update(remote_base_hash.as_bytes());
    digest.update(NEXT.fetch_add(1, Ordering::Relaxed).to_le_bytes());
    digest.update(fetched_at.to_le_bytes());

    Ok(Plan {
        view: Preview {
            token: format!("{:x}", digest.finalize()),
            remote: selected_remote.name.clone(),
            url: selected_remote.url.clone(),
            base_branch: base_branch.into(),
            current_branch,
            same_branch,
            local_base_hash,
            remote_base_hash,
            base_relation,
            base_incoming: *base_incoming,
            base_local: *base_local,
            can_sync_base,
            merge: merge_preview,
            can_confirm,
            fetched_at,
        },
        options_token: after.token,
        tracking_ref,
    })
}

pub fn confirm(repo: &Repository, plan: Plan, trusted: bool) -> Result<Outcome> {
    let state = checked(repo, &plan.options_token, trusted)?;
    if let Some(reason) = &state.integration_restriction {
        return Err(GitError::new("SYNC_BASE_RESTRICTED", reason.clone()));
    }

    let local_base_ref = format!("refs/heads/{}", plan.view.base_branch);
    let actual_local = resolve_commit(repo, &local_base_ref)?;
    let actual_remote = resolve_commit(repo, &plan.tracking_ref)?;
    if actual_local != plan.view.local_base_hash || actual_remote != plan.view.remote_base_hash {
        return Err(error(
            "STALE",
            "Las referencias cambiaron desde la revisión. Consulta de nuevo antes de confirmar.",
        ));
    }

    if plan.view.same_branch {
        if plan.view.base_relation != "fastForward" {
            return Err(error(
                "SYNC_BASE_NOT_FF",
                "La rama base local no puede avanzar mediante fast-forward seguro.",
            ));
        }
        let fresh = branches::read(repo, true)?;
        let merge_outcome = merge::edit(
            repo,
            &fresh.token,
            merge::Edit::Reviewed {
                source: plan.tracking_ref,
                source_hash: plan.view.remote_base_hash,
                destination_hash: plan.view.merge.destination_hash,
            },
            true,
        )?;
        return Ok(Outcome {
            message: merge_outcome.message,
            warning: merge_outcome.warning,
            base_updated: true,
            merged: false,
            merge_pending: false,
        });
    }

    if !plan.view.can_sync_base {
        return Err(error(
            "SYNC_BASE_NOT_FF",
            "La rama base local divergió o tiene commits locales no publicados. No se fuerza su actualización.",
        ));
    }

    let mut base_updated = false;
    if plan.view.base_relation == "fastForward" {
        if !remotes::command(
            repo,
            &[
                "merge-base",
                "--is-ancestor",
                &plan.view.local_base_hash,
                &plan.view.remote_base_hash,
            ],
            false,
        )?
        .success
        {
            return Err(error(
                "SYNC_BASE_NOT_FF",
                "La rama base remota no es un fast-forward válido de la rama base local.",
            ));
        }
        let update = remotes::command(
            repo,
            &[
                "update-ref",
                "-m",
                "RavenGit: sync-base fast-forward",
                &local_base_ref,
                &plan.view.remote_base_hash,
                &plan.view.local_base_hash,
            ],
            false,
        )?;
        if !update.success || resolve_commit(repo, &local_base_ref)? != plan.view.remote_base_hash {
            return Err(error(
                "SYNC_BASE_UPDATE",
                "No se pudo actualizar la rama base local de forma atómica.",
            ));
        }
        base_updated = true;
    }

    if plan.view.merge.relation == "upToDate" {
        let message = if base_updated {
            format!(
                "Rama {} actualizada a {} sin cambiar de rama. Tu rama {} ya estaba al día.",
                plan.view.base_branch,
                &plan.view.remote_base_hash[..8.min(plan.view.remote_base_hash.len())],
                plan.view.current_branch,
            )
        } else {
            format!(
                "La rama {} y {} ya están al día.",
                plan.view.base_branch, plan.view.current_branch
            )
        };
        return Ok(Outcome {
            message,
            warning: None,
            base_updated,
            merged: false,
            merge_pending: false,
        });
    }

    let fresh = branches::read(repo, true)?;
    let merge_outcome = merge::edit(
        repo,
        &fresh.token,
        merge::Edit::Reviewed {
            source: plan.view.base_branch.clone(),
            source_hash: plan.view.merge.source_hash,
            destination_hash: plan.view.merge.destination_hash,
        },
        true,
    )?;
    let merge_pending = merge::read(repo, true)?.is_some();
    let message = if base_updated {
        format!(
            "Rama {} actualizada ({}) y {}.",
            plan.view.base_branch,
            &plan.view.remote_base_hash[..8.min(plan.view.remote_base_hash.len())],
            merge_outcome.message
        )
    } else {
        merge_outcome.message
    };

    Ok(Outcome {
        message,
        warning: merge_outcome.warning,
        base_updated,
        merged: !merge_pending,
        merge_pending,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::{Path, PathBuf},
        process::Command,
    };

    struct Fixture {
        root: PathBuf,
        repo: Repository,
        base: String,
    }

    fn git(path: &Path, args: &[&str]) -> String {
        let output = Command::new("git")
            .args(["--no-pager", "-c", "core.fsmonitor=false"])
            .args(args)
            .current_dir(path)
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().into()
    }

    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "ravengit-sync-base-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let work = root.join("work");
            let server = root.join("server.git");
            fs::create_dir_all(&work).unwrap();
            git(&work, &["init", "-b", "main"]);
            for (key, value) in [
                ("user.name", "Fixture"),
                ("user.email", "fixture@example.invalid"),
                ("commit.gpgsign", "false"),
                ("core.autocrlf", "false"),
                ("core.hooksPath", ".git/no-hooks"),
            ] {
                git(&work, &["config", key, value]);
            }
            fs::write(work.join("base.txt"), "v1\n").unwrap();
            git(&work, &["add", "--all"]);
            git(&work, &["commit", "-m", "base"]);
            let base = git(&work, &["rev-parse", "HEAD"]);

            git(&work, &["init", "--bare", server.to_str().unwrap()]);
            git(&server, &["config", "core.hooksPath", "no-hooks"]);
            git(
                &work,
                &["remote", "add", "origin", server.to_str().unwrap()],
            );
            git(&work, &["push", "origin", "HEAD:refs/heads/main"]);

            // Crear commit remoto en origin/main sin actualizar main local
            git(&work, &["switch", "-c", "tmp-remote"]);
            fs::write(work.join("remote.txt"), "from pr\n").unwrap();
            git(&work, &["add", "--all"]);
            git(&work, &["commit", "-m", "remote main update"]);
            git(&work, &["push", "origin", "HEAD:refs/heads/main"]);

            // Volver a main local (atrás de origin/main) y crear feature/pr
            git(&work, &["switch", "main"]);
            git(&work, &["branch", "-D", "tmp-remote"]);
            git(&work, &["update-ref", "refs/remotes/origin/main", &base]);
            git(&work, &["switch", "-c", "feature/pr"]);
            fs::write(work.join("feature.txt"), "pr change\n").unwrap();
            git(&work, &["add", "--all"]);
            git(&work, &["commit", "-m", "feature commit"]);

            Self {
                root,
                repo: Repository {
                    id: "sync-base-fixture".into(),
                    path: work,
                },
                base,
            }
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn syncs_base_fast_forward_and_merges_into_feature_branch_without_switching() {
        let fixture = Fixture::new();
        let initial_opts = options(&fixture.repo, true).unwrap();
        assert_eq!(initial_opts.current_branch.as_deref(), Some("feature/pr"));
        assert_eq!(initial_opts.default_remote.as_deref(), Some("origin"));
        assert_eq!(initial_opts.default_base_branch.as_deref(), Some("main"));

        let plan = preview(&fixture.repo, &initial_opts.token, "origin", "main", true).unwrap();
        assert!(!plan.view.same_branch);
        assert_eq!(plan.view.base_relation, "fastForward");
        assert_eq!(plan.view.base_incoming, 1);
        assert_eq!(plan.view.base_local, 0);
        assert!(plan.view.can_sync_base);
        assert!(plan.view.can_confirm);
        assert_ne!(plan.view.local_base_hash, plan.view.remote_base_hash);
        // Preview no debe modificar main local todavía
        assert_eq!(
            git(&fixture.repo.path, &["rev-parse", "refs/heads/main"]),
            fixture.base
        );

        let expected_main = plan.view.remote_base_hash.clone();
        let outcome = confirm(&fixture.repo, plan, true).unwrap();
        assert!(outcome.base_updated);
        // Al haber divergido feature/pr y main, merge::edit deja el merge preparado para revisión (--no-commit)
        assert!(outcome.merge_pending);
        assert!(!outcome.merged);
        assert_eq!(
            git(&fixture.repo.path, &["branch", "--show-current"]),
            "feature/pr"
        );
        assert_eq!(
            git(&fixture.repo.path, &["rev-parse", "refs/heads/main"]),
            expected_main
        );
        assert_eq!(
            fs::read_to_string(fixture.repo.path.join("remote.txt")).unwrap(),
            "from pr\n"
        );
        assert_eq!(
            fs::read_to_string(fixture.repo.path.join("feature.txt")).unwrap(),
            "pr change\n"
        );
    }

    #[test]
    fn blocks_when_local_base_diverged_and_when_worktree_is_dirty_or_untrusted() {
        let fixture = Fixture::new();
        assert!(!options(&fixture.repo, false).unwrap().trusted);
        assert_eq!(
            preview(&fixture.repo, "tok", "origin", "main", false)
                .unwrap_err()
                .code,
            "UNTRUSTED"
        );

        // Con cambios pendientes, preview funciona pero confirm bloquea
        fs::write(fixture.repo.path.join("dirty.txt"), "wip\n").unwrap();
        let dirty_opts = options(&fixture.repo, true).unwrap();
        assert!(dirty_opts.integration_restriction.is_some());
        let dirty_plan = preview(&fixture.repo, &dirty_opts.token, "origin", "main", true).unwrap();
        assert_eq!(
            confirm(&fixture.repo, dirty_plan, true).unwrap_err().code,
            "SYNC_BASE_RESTRICTED"
        );
        fs::remove_file(fixture.repo.path.join("dirty.txt")).unwrap();

        // Si main local divergió de origin/main, bloquea actualización automática
        git(&fixture.repo.path, &["switch", "main"]);
        fs::write(fixture.repo.path.join("local-main.txt"), "local\n").unwrap();
        git(&fixture.repo.path, &["add", "--all"]);
        git(&fixture.repo.path, &["commit", "-m", "local main commit"]);
        let diverged_main = git(&fixture.repo.path, &["rev-parse", "HEAD"]);
        git(&fixture.repo.path, &["switch", "feature/pr"]);

        let opts = options(&fixture.repo, true).unwrap();
        let plan = preview(&fixture.repo, &opts.token, "origin", "main", true).unwrap();
        assert_eq!(plan.view.base_relation, "diverged");
        assert!(!plan.view.can_sync_base);
        assert!(!plan.view.can_confirm);
        assert_eq!(
            confirm(&fixture.repo, plan, true).unwrap_err().code,
            "SYNC_BASE_NOT_FF"
        );
        assert_eq!(
            git(&fixture.repo.path, &["rev-parse", "refs/heads/main"]),
            diverged_main
        );
    }

    #[test]
    fn fast_forwards_when_already_on_base_branch() {
        let fixture = Fixture::new();
        git(&fixture.repo.path, &["switch", "main"]);
        let opts = options(&fixture.repo, true).unwrap();
        let plan = preview(&fixture.repo, &opts.token, "origin", "main", true).unwrap();
        assert!(plan.view.same_branch);
        assert_eq!(plan.view.base_relation, "fastForward");
        assert!(plan.view.can_confirm);
        let expected_main = plan.view.remote_base_hash.clone();

        let outcome = confirm(&fixture.repo, plan, true).unwrap();
        assert!(outcome.base_updated);
        assert!(!outcome.merge_pending);
        assert_eq!(
            git(&fixture.repo.path, &["rev-parse", "HEAD"]),
            expected_main
        );
    }
}
