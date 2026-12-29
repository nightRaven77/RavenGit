use crate::{
    branches,
    git::{self, GitError, Repository, Result},
    merge, remotes, stash,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

static NEXT: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    #[serde(skip)]
    branch_token: String,
    #[serde(skip)]
    config_token: Vec<u8>,
    #[serde(skip)]
    head: Option<String>,
    pub token: String,
    pub trusted: bool,
    pub branch: Option<String>,
    pub remote: Option<String>,
    pub remote_branch: Option<String>,
    pub url: Option<String>,
    pub restriction: Option<String>,
    pub integration_restriction: Option<String>,
    pub pending_changes: usize,
    pub tracked_changes: usize,
    pub untracked_changes: usize,
    pub can_stash_and_pull: bool,
    pub base_branch: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StashIntegrateOutcome {
    pub message: String,
    pub warning: Option<String>,
    pub stash_hash: Option<String>,
    pub stash_restored: bool,
    pub stash_preserved: bool,
    pub merge_pending: bool,
    pub conflicts: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BaseSyncPreview {
    pub remote: String,
    pub base_branch: String,
    pub local_base_hash: String,
    pub remote_base_hash: String,
    pub base_updated: bool,
    pub base_relation: &'static str,
    pub base_incoming: usize,
    pub base_local: usize,
    pub merge: merge::Preview,
    pub can_integrate: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub token: String,
    pub remote: String,
    pub remote_branch: String,
    pub url: String,
    pub fetched_at: u64,
    pub merge: merge::Preview,
    pub tags_warning: Option<String>,
    pub base_sync: Option<BaseSyncPreview>,
}

struct BasePlan {
    view: BaseSyncPreview,
    source_ref: String,
    source_hash: String,
}

pub struct Plan {
    pub view: Preview,
    options_token: String,
    tracking_ref: String,
    base_plan: Option<BasePlan>,
}

fn error(code: &'static str, message: &str) -> GitError {
    GitError::new(code, message)
}

fn values(repo: &Repository, key: &str) -> Result<Vec<String>> {
    let output = remotes::command(repo, &["config", "--null", "--get-all", key], false)?;
    if !output.success {
        if output.bytes.is_empty() {
            return Ok(vec![]);
        }
        return Err(error(
            "PULL_CONFIG",
            "No se pudo leer la configuración de seguimiento.",
        ));
    }
    let text = String::from_utf8(output.bytes)
        .map_err(|_| error("PULL_CONFIG", "La configuración no es UTF-8."))?;
    Ok(text.split_terminator('\0').map(String::from).collect())
}

fn current_branch(repo: &Repository) -> Result<Option<String>> {
    let output = remotes::command(repo, &["symbolic-ref", "--quiet", "HEAD"], false)?;
    if !output.success {
        return Ok(None);
    }
    Ok(String::from_utf8(output.bytes)
        .ok()
        .and_then(|value| value.trim().strip_prefix("refs/heads/").map(String::from)))
}

pub fn options(repo: &Repository, trusted: bool) -> Result<Options> {
    if !trusted {
        return Ok(Options {
            branch_token: String::new(),
            config_token: vec![],
            head: None,
            token: String::new(),
            trusted: false,
            branch: None,
            remote: None,
            remote_branch: None,
            url: None,
            restriction: None,
            integration_restriction: None,
            pending_changes: 0,
            tracked_changes: 0,
            untracked_changes: 0,
            can_stash_and_pull: false,
            base_branch: None,
        });
    }
    let branches = branches::read(repo, true)?;
    let remotes = remotes::read(repo, true)?;
    let branch = current_branch(repo)?;
    let config = remotes::command(repo, &["config", "--includes", "--null", "--list"], false)?;
    if !config.success {
        return Err(error(
            "PULL_CONFIG",
            "No se pudo comprobar la configuración de Git.",
        ));
    }
    let configured_remote = if let Some(branch) = &branch {
        values(repo, &format!("branch.{branch}.remote"))?
    } else {
        vec![]
    };
    let configured_merge = if let Some(branch) = &branch {
        values(repo, &format!("branch.{branch}.merge"))?
    } else {
        vec![]
    };
    let mut digest = Sha256::new();
    for value in [&branches.token, &remotes.token] {
        digest.update(value.as_bytes());
    }
    let remote = (configured_remote.len() == 1).then(|| configured_remote[0].clone());
    let remote_branch = if configured_merge.len() == 1 {
        configured_merge[0]
            .strip_prefix("refs/heads/")
            .filter(|name| !name.is_empty())
            .map(String::from)
    } else {
        None
    };
    let selected = remote
        .as_ref()
        .and_then(|name| remotes.remotes.iter().find(|remote| remote.name == *name));
    let pending_changes = branches.pending_changes;
    let tracked_changes = branches.tracked_changes;
    let untracked_changes = branches.untracked_changes;
    let dirty_restriction = branches.restriction;
    let restriction = branches.hard_restriction.or_else(|| {
        if branch.is_none() { Some("Cambia a una rama local antes de usar Pull.".into()) }
        else if remote.as_deref() == Some(".") || remote_branch.is_none() || selected.is_none() { Some("Configura un único upstream remoto para la rama desde Git. Pull no elige origin ni otro destino por ti.".into()) }
        else if selected.is_some_and(|remote| !remote.editable || !remote.fetch_allowed) { Some("El remoto tiene configuración avanzada, heredada o restringida. Revísalo desde Git.".into()) }
        else { None }
    });
    let integration_restriction = if restriction.is_none() && pending_changes > 0 {
        Some(dirty_restriction.unwrap_or_else(|| {
            "Guarda tus cambios en un commit o usa Stash antes de integrar Pull.".into()
        }))
    } else {
        None
    };
    let can_stash_and_pull = restriction.is_none() && pending_changes > 0;
    let base_branch = if restriction.is_none()
        && let (Some(remote_name), Some(branch_name)) = (remote.as_deref(), branch.as_deref())
    {
        crate::sync_base::pick_base_branch_for_remote(
            repo,
            remote_name,
            branch_name,
            remote_branch.as_deref(),
        )?
    } else {
        None
    };
    Ok(Options {
        branch_token: branches.token,
        config_token: config.bytes,
        head: branches.head,
        token: format!("{:x}", digest.finalize()),
        trusted: true,
        branch,
        remote,
        remote_branch,
        url: selected.and_then(|remote| remote.fetch_urls.first().cloned()),
        restriction,
        integration_restriction,
        pending_changes,
        tracked_changes,
        untracked_changes,
        can_stash_and_pull,
        base_branch,
    })
}

fn tracking_ref(options: &Options) -> Result<String> {
    let remote = options
        .remote
        .as_deref()
        .ok_or_else(|| error("PULL_UPSTREAM", "No hay upstream remoto."))?;
    let branch = options
        .remote_branch
        .as_deref()
        .ok_or_else(|| error("PULL_UPSTREAM", "No hay rama remota vinculada."))?;
    Ok(format!("refs/remotes/{remote}/{branch}"))
}

fn checked(repo: &Repository, token: &str, trusted: bool) -> Result<Options> {
    if !trusted {
        return Err(error(
            "UNTRUSTED",
            "Autoriza el repositorio antes de usar Pull.",
        ));
    }
    let state = options(repo, true)?;
    if state.token != token {
        return Err(error(
            "STALE",
            "El repositorio o su upstream cambió. Actualiza Pull y vuelve a revisar.",
        ));
    }
    if let Some(reason) = &state.restriction {
        return Err(GitError::new("PULL_RESTRICTED", reason.clone()));
    }
    Ok(state)
}

#[allow(dead_code)]
pub fn preview(repo: &Repository, token: &str, trusted: bool) -> Result<Plan> {
    preview_with_options(repo, token, false, trusted)
}

pub fn preview_with_options(
    repo: &Repository,
    token: &str,
    include_tags: bool,
    trusted: bool,
) -> Result<Plan> {
    let state = checked(repo, token, trusted)?;
    merge::supported(repo)?;
    let remote = state
        .remote
        .as_deref()
        .ok_or_else(|| error("PULL_UPSTREAM", "Falta remoto."))?;
    let remote_branch = state
        .remote_branch
        .as_deref()
        .ok_or_else(|| error("PULL_UPSTREAM", "Falta rama remota."))?;
    let reference = tracking_ref(&state)?;
    if remotes::command(repo, &["symbolic-ref", "--quiet", &reference], false)?.success {
        return Err(error(
            "PULL_REFERENCE",
            "La referencia de seguimiento es simbólica. Revísala desde Git antes de Fetch; no se permite redirigir la actualización a una rama local.",
        ));
    }
    let source = format!("refs/heads/{remote_branch}");
    if !remotes::command(repo, &["check-ref-format", &source], false)?.success {
        return Err(error(
            "PULL_UPSTREAM",
            "La rama remota configurada no es válida.",
        ));
    }
    let refspec = format!("+{source}:{reference}");
    let output = remotes::command(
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
    if !output.success {
        return Err(error(
            "PULL_FETCH",
            "Fetch no se confirmó. La rama puede no existir o fallar el acceso. No se integra la referencia antigua; actualiza antes de repetir.",
        ));
    }
    let tags_warning = if include_tags {
        remotes::fetch_new_tags_safely(repo, remote)?
    } else {
        None
    };
    let base_sync_snapshot = if let Some(base_branch) = state.base_branch.as_deref() {
        let local_base_ref = format!("refs/heads/{base_branch}");
        let base_tracking_ref = format!("refs/remotes/{remote}/{base_branch}");
        if remotes::command(repo, &["check-ref-format", &local_base_ref], false)?.success
            && !remotes::command(repo, &["symbolic-ref", "--quiet", &local_base_ref], false)?
                .success
            && !remotes::command(
                repo,
                &["symbolic-ref", "--quiet", &base_tracking_ref],
                false,
            )?
            .success
        {
            let base_refspec = format!("+{local_base_ref}:{base_tracking_ref}");
            let base_fetch = remotes::command(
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
                    &base_refspec,
                ],
                true,
            )?;
            if base_fetch.success {
                let checked_out = crate::sync_base::checked_out_branches(repo)?;
                let local_base_before = git::text(
                    &repo.path,
                    &[
                        "rev-parse",
                        "--verify",
                        &format!("{local_base_ref}^{{commit}}"),
                    ],
                )?
                .trim()
                .to_string();
                let remote_base_hash = git::text(
                    &repo.path,
                    &[
                        "rev-parse",
                        "--verify",
                        &format!("{base_tracking_ref}^{{commit}}"),
                    ],
                )?
                .trim()
                .to_string();
                let range = format!("{local_base_before}...{remote_base_hash}");
                let counts = git::text(
                    &repo.path,
                    &["rev-list", "--left-right", "--count", &range, "--"],
                )?;
                let numbers: Vec<usize> = counts
                    .split_whitespace()
                    .filter_map(|s| s.parse::<usize>().ok())
                    .collect();
                if let [base_local, base_incoming] = numbers.as_slice() {
                    let raw_relation = match (*base_incoming, *base_local) {
                        (0, 0) => "upToDate",
                        (0, _) => "ahead",
                        (_, 0) => "fastForward",
                        (_, _) => "diverged",
                    };
                    let (base_updated, local_base_hash, base_relation) = if raw_relation
                        == "fastForward"
                        && crate::sync_base::fast_forward_local_branch_safely(
                            repo,
                            base_branch,
                            &base_tracking_ref,
                            &checked_out,
                        )? {
                        (true, remote_base_hash.clone(), "upToDate")
                    } else {
                        (false, local_base_before, raw_relation)
                    };
                    Some((
                        base_branch.to_string(),
                        local_base_ref,
                        base_tracking_ref,
                        local_base_hash,
                        remote_base_hash,
                        base_updated,
                        base_relation,
                        *base_incoming,
                        *base_local,
                    ))
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        }
    } else {
        None
    };
    let base_updated = base_sync_snapshot
        .as_ref()
        .is_some_and(|snapshot| snapshot.5);
    let after = options(repo, true)?;
    let stale_after_fetch = if base_updated {
        after.head != state.head
            || after.pending_changes != state.pending_changes
            || after.config_token != state.config_token
            || after.branch != state.branch
            || after.remote != state.remote
            || after.remote_branch != state.remote_branch
            || after.url != state.url
            || after.restriction.is_some()
    } else {
        after.branch_token != state.branch_token
            || after.config_token != state.config_token
            || after.branch != state.branch
            || after.remote != state.remote
            || after.remote_branch != state.remote_branch
            || after.url != state.url
            || after.restriction.is_some()
    };
    if stale_after_fetch {
        return Err(error(
            "STALE",
            "Fetch pudo actualizar referencias, pero cambió el repositorio o su configuración. Revisa de nuevo; no se ha iniciado el merge.",
        ));
    }
    let hash = git::text(
        &repo.path,
        &["rev-parse", "--verify", &format!("{reference}^{{commit}}")],
    )?
    .trim()
    .to_string();
    let local = branches::read(repo, true)?;
    let merge = merge::preview_target_allowing_dirty(repo, &local.token, &reference, &hash, true)?;
    let base_plan = if let Some((
        base_branch,
        local_base_ref,
        base_tracking_ref,
        local_base_hash,
        remote_base_hash,
        base_updated,
        base_relation,
        base_incoming,
        base_local,
    )) = base_sync_snapshot
    {
        let (source_ref, source_hash) = if base_relation == "fastForward" {
            (base_tracking_ref, remote_base_hash.clone())
        } else {
            (local_base_ref, local_base_hash.clone())
        };
        let base_merge = merge::preview_target_allowing_dirty(
            repo,
            &local.token,
            &source_ref,
            &source_hash,
            true,
        )?;
        let can_integrate =
            base_relation != "diverged" && !base_merge.shallow && base_merge.relation != "upToDate";
        Some(BasePlan {
            view: BaseSyncPreview {
                remote: remote.into(),
                base_branch,
                local_base_hash,
                remote_base_hash,
                base_updated,
                base_relation,
                base_incoming,
                base_local,
                merge: base_merge,
                can_integrate,
            },
            source_ref,
            source_hash,
        })
    } else {
        None
    };
    let latest = options(repo, true)?;
    if latest.token != after.token {
        return Err(error(
            "STALE",
            "El estado cambió mientras se revisaba Pull. Actualiza; Fetch pudo completarse, pero no se integró nada.",
        ));
    }
    let fetched_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| error("PULL_TIME", "No se pudo fechar la revisión."))?
        .as_secs();
    let mut digest = Sha256::new();
    digest.update(after.token.as_bytes());
    digest.update(hash.as_bytes());
    if let Some(base) = &base_plan {
        digest.update(base.source_hash.as_bytes());
    }
    digest.update(NEXT.fetch_add(1, Ordering::Relaxed).to_le_bytes());
    digest.update(fetched_at.to_le_bytes());
    let base_sync = base_plan.as_ref().map(|plan| plan.view.clone());
    Ok(Plan {
        view: Preview {
            token: format!("{:x}", digest.finalize()),
            remote: remote.into(),
            remote_branch: remote_branch.into(),
            url: state.url.unwrap_or_default(),
            fetched_at,
            merge,
            tags_warning,
            base_sync,
        },
        options_token: after.token,
        tracking_ref: reference,
        base_plan,
    })
}

pub fn integrate(repo: &Repository, plan: Plan, trusted: bool) -> Result<merge::Outcome> {
    let state = checked(repo, &plan.options_token, trusted)?;
    if let Some(reason) = &state.integration_restriction {
        return Err(GitError::new("PULL_RESTRICTED", reason.clone()));
    }
    let hash = git::text(
        &repo.path,
        &[
            "rev-parse",
            "--verify",
            &format!("{}^{{commit}}", plan.tracking_ref),
        ],
    )?;
    if hash.trim() != plan.view.merge.source_hash {
        return Err(error(
            "STALE",
            "La referencia remota cambió. Vuelve a revisar Pull.",
        ));
    }
    merge::edit(
        repo,
        &plan.view.merge.token,
        merge::Edit::Reviewed {
            source: plan.tracking_ref,
            source_hash: plan.view.merge.source_hash,
            destination_hash: plan.view.merge.destination_hash,
        },
        trusted,
    )
}

pub fn integrate_base(repo: &Repository, plan: Plan, trusted: bool) -> Result<merge::Outcome> {
    let state = checked(repo, &plan.options_token, trusted)?;
    if let Some(reason) = &state.integration_restriction {
        return Err(GitError::new("PULL_RESTRICTED", reason.clone()));
    }
    let Some(base_plan) = plan.base_plan else {
        return Err(error(
            "PULL_BASE_UNAVAILABLE",
            "No hay una sincronización de rama base disponible para integrar en esta revisión.",
        ));
    };
    if !base_plan.view.can_integrate {
        return Err(error(
            "PULL_BASE_UNAVAILABLE",
            "La rama base no puede integrarse desde esta revisión.",
        ));
    }
    let hash = git::text(
        &repo.path,
        &[
            "rev-parse",
            "--verify",
            &format!("{}^{{commit}}", base_plan.source_ref),
        ],
    )?;
    if hash.trim() != base_plan.source_hash {
        return Err(error(
            "STALE",
            "La rama base cambió. Vuelve a revisar Pull.",
        ));
    }
    merge::edit(
        repo,
        &base_plan.view.merge.token,
        merge::Edit::Reviewed {
            source: base_plan.source_ref,
            source_hash: base_plan.source_hash,
            destination_hash: base_plan.view.merge.destination_hash,
        },
        trusted,
    )
}

pub fn integrate_with_stash(
    repo: &Repository,
    plan: Plan,
    include_untracked: bool,
    trusted: bool,
) -> Result<StashIntegrateOutcome> {
    let state = checked(repo, &plan.options_token, trusted)?;
    if state.pending_changes == 0 {
        let outcome = integrate(repo, plan, trusted)?;
        return Ok(StashIntegrateOutcome {
            message: outcome.message,
            warning: outcome.warning,
            stash_hash: None,
            stash_restored: false,
            stash_preserved: false,
            merge_pending: false,
            conflicts: vec![],
        });
    }
    if plan.view.merge.relation == "upToDate" {
        return Err(error(
            "PULL_UP_TO_DATE",
            "La rama local ya contiene estos commits; no hay cambios por integrar.",
        ));
    }
    if plan.view.merge.shallow {
        return Err(error(
            "PULL_SHALLOW",
            "Este repositorio es superficial (shallow); revisa la integración desde Git.",
        ));
    }
    if !include_untracked && state.untracked_changes > 0 {
        return Err(error(
            "PULL_UNTRACKED",
            "Hay archivos sin seguimiento en el repositorio. Activa «Incluir archivos sin seguimiento» o muévelos desde Cambios antes de integrar Pull.",
        ));
    }
    let hash = git::text(
        &repo.path,
        &[
            "rev-parse",
            "--verify",
            &format!("{}^{{commit}}", plan.tracking_ref),
        ],
    )?;
    if hash.trim() != plan.view.merge.source_hash {
        return Err(error(
            "STALE",
            "La referencia remota cambió. Vuelve a revisar Pull.",
        ));
    }
    let previous_stash = stash::latest_hash(repo)?;
    let stash_message = format!(
        "ravengit: pull {}/{}",
        plan.view.remote, plan.view.remote_branch
    );
    let stash_plan = stash::preview(
        repo,
        stash::Action::Save {
            message: stash_message,
            untracked: include_untracked,
        },
        trusted,
    )?;
    stash::execute(repo, stash_plan, trusted)?;
    let created_stash = stash::latest_hash(repo)?
        .filter(|hash| Some(hash) != previous_stash.as_ref())
        .ok_or_else(|| {
            error(
                "PULL_STASH",
                "No se pudo confirmar el stash creado antes de integrar Pull.",
            )
        })?;
    let clean_local = match branches::read(repo, true) {
        Ok(local) => local,
        Err(err) => {
            let _ = stash::apply_saved(repo, &created_stash);
            return Err(err);
        }
    };
    if let Some(reason) = clean_local.restriction {
        let _ = stash::apply_saved(repo, &created_stash);
        return Err(error("PULL_RESTRICTED", &reason));
    }
    if clean_local.head.as_deref() != Some(plan.view.merge.destination_hash.as_str())
        || clean_local.current.as_deref() != Some(plan.view.merge.destination.as_str())
    {
        let _ = stash::apply_saved(repo, &created_stash);
        return Err(error(
            "STALE",
            "La rama o HEAD cambiaron mientras se preparaba Stash. Revisa Cambios y Stash antes de repetir.",
        ));
    }
    let tracking_after = git::text(
        &repo.path,
        &[
            "rev-parse",
            "--verify",
            &format!("{}^{{commit}}", plan.tracking_ref),
        ],
    )?;
    if tracking_after.trim() != plan.view.merge.source_hash {
        let _ = stash::apply_saved(repo, &created_stash);
        return Err(error(
            "STALE",
            "La referencia remota cambió mientras se preparaba Stash. Revisa Pull de nuevo.",
        ));
    }
    let outcome = match merge::edit(
        repo,
        &clean_local.token,
        merge::Edit::Reviewed {
            source: plan.tracking_ref,
            source_hash: plan.view.merge.source_hash,
            destination_hash: plan.view.merge.destination_hash,
        },
        trusted,
    ) {
        Ok(outcome) => outcome,
        Err(merge_err) => {
            let restored =
                stash::apply_saved(repo, &created_stash).is_ok_and(|applied| applied.restored);
            let suffix = if restored {
                "Tus cambios locales se restauraron automáticamente."
            } else {
                "Tus cambios locales siguen guardados a salvo en Stash."
            };
            return Err(GitError::new(
                merge_err.code,
                format!("{} {suffix}", merge_err.message),
            ));
        }
    };
    if let Some(pending_merge) = merge::read(repo, true)? {
        return Ok(StashIntegrateOutcome {
            message: outcome.message,
            warning: Some(
                "Pull inició un merge pendiente. Tus cambios locales quedaron guardados a salvo en Stash; completa o aborta el merge en Ramas y luego restaura tu Stash."
                    .into(),
            ),
            stash_hash: Some(created_stash),
            stash_restored: false,
            stash_preserved: true,
            merge_pending: true,
            conflicts: pending_merge.conflicts,
        });
    }
    match stash::apply_saved(repo, &created_stash) {
        Ok(applied) if applied.restored => Ok(StashIntegrateOutcome {
            message: format!(
                "{} Tus cambios locales se restauraron desde Stash.",
                outcome.message
            ),
            warning: outcome.warning,
            stash_hash: Some(created_stash),
            stash_restored: true,
            stash_preserved: applied.preserved,
            merge_pending: false,
            conflicts: vec![],
        }),
        Ok(applied) => Ok(StashIntegrateOutcome {
            message: outcome.message,
            warning: Some(
                "Pull se integró, pero al restaurar tus cambios surgieron conflictos o archivos incompatibles. Tu copia sigue intacta en Stash; revisa Cambios o abre Stash."
                    .into(),
            ),
            stash_hash: Some(created_stash),
            stash_restored: false,
            stash_preserved: applied.preserved,
            merge_pending: false,
            conflicts: applied.conflicts,
        }),
        Err(apply_err) => Ok(StashIntegrateOutcome {
            message: outcome.message,
            warning: Some(format!(
                "Pull se integró, pero no se pudo restaurar el Stash automáticamente ({}). Tus cambios siguen guardados a salvo en Stash.",
                apply_err.message
            )),
            stash_hash: Some(created_stash),
            stash_restored: false,
            stash_preserved: true,
            merge_pending: false,
            conflicts: vec![],
        }),
    }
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
        server: PathBuf,
        base: String,
        incoming: String,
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
                "ravengit-pull-{}-{}",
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
            fs::write(work.join("archivo ü.txt"), "base\n").unwrap();
            git(&work, &["add", "--all"]);
            git(&work, &["commit", "-m", "base"]);
            let base = git(&work, &["rev-parse", "HEAD"]);
            git(&work, &["init", "--bare", server.to_str().unwrap()]);
            git(&server, &["config", "core.hooksPath", "no-hooks"]);
            git(
                &work,
                &["remote", "add", "equipo", server.to_str().unwrap()],
            );
            git(&work, &["push", "equipo", "HEAD:refs/heads/main"]);
            git(&work, &["config", "branch.main.remote", "equipo"]);
            git(&work, &["config", "branch.main.merge", "refs/heads/main"]);
            git(&work, &["switch", "-c", "peer"]);
            fs::write(work.join("archivo ü.txt"), "incoming\n").unwrap();
            git(&work, &["add", "--all"]);
            git(&work, &["commit", "-m", "incoming"]);
            let incoming = git(&work, &["rev-parse", "HEAD"]);
            git(
                &work,
                &[
                    "push",
                    "equipo",
                    "HEAD:refs/heads/main",
                    "HEAD:refs/heads/other",
                ],
            );
            git(&work, &["switch", "main"]);
            git(&work, &["update-ref", "refs/remotes/equipo/main", &base]);
            git(&work, &["update-ref", "refs/remotes/equipo/other", &base]);
            Self {
                repo: Repository {
                    id: "pull-fixture".into(),
                    path: work,
                },
                root,
                server,
                base,
                incoming,
            }
        }
        fn plan(&self) -> Plan {
            preview(&self.repo, &options(&self.repo, true).unwrap().token, true).unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn pull_untrusted_is_read_free_and_internal_merge_variant_is_not_ipc() {
        let repo = Repository {
            id: "untrusted".into(),
            path: PathBuf::from("missing-pull-fixture"),
        };
        assert!(!options(&repo, false).unwrap().trusted);
        assert_eq!(preview(&repo, "", false).err().unwrap().code, "UNTRUSTED");
        assert!(serde_json::from_str::<merge::Edit>(r#"{"kind":"reviewed","source":"refs/remotes/equipo/main","sourceHash":"abc","destinationHash":"def"}"#).is_err());
    }

    #[test]
    fn pull_fetch_reviews_only_upstream_then_integrates_frozen_hash() {
        let fixture = Fixture::new();
        git(
            &fixture.server,
            &["update-ref", "refs/tags/server-tag", &fixture.incoming],
        );
        git(&fixture.repo.path, &["config", "fetch.all", "true"]);
        git(&fixture.repo.path, &["config", "fetch.pruneTags", "true"]);
        let index = fs::read(fixture.repo.path.join(".git/index")).unwrap();
        fs::write(fixture.repo.path.join(".git/FETCH_HEAD"), "preserved\n").unwrap();
        let plan = fixture.plan();
        assert_eq!(plan.view.remote, "equipo");
        assert_eq!(plan.view.merge.relation, "fastForward");
        assert_eq!(plan.view.merge.incoming, 1);
        assert_eq!(plan.view.merge.source_hash, fixture.incoming);
        assert_eq!(
            git(&fixture.repo.path, &["rev-parse", "HEAD"]),
            fixture.base
        );
        assert_eq!(
            fs::read(fixture.repo.path.join(".git/index")).unwrap(),
            index
        );
        assert_eq!(
            fs::read_to_string(fixture.repo.path.join("archivo ü.txt")).unwrap(),
            "base\n"
        );
        assert_eq!(
            git(
                &fixture.repo.path,
                &["rev-parse", "refs/remotes/equipo/other"]
            ),
            fixture.base
        );
        assert!(
            git(
                &fixture.repo.path,
                &["for-each-ref", "refs/tags/server-tag"]
            )
            .is_empty()
        );
        assert_eq!(
            fs::read_to_string(fixture.repo.path.join(".git/FETCH_HEAD")).unwrap(),
            "preserved\n"
        );
        git(
            &fixture.server,
            &["update-ref", "refs/heads/main", &fixture.base],
        );
        integrate(&fixture.repo, plan, true).unwrap();
        assert_eq!(
            git(&fixture.repo.path, &["rev-parse", "HEAD"]),
            fixture.incoming
        );
        assert_eq!(
            fs::read_to_string(fixture.repo.path.join("archivo ü.txt")).unwrap(),
            "incoming\n"
        );
        assert!(merge::read(&fixture.repo, true).unwrap().is_none());
    }

    #[test]
    fn pull_missing_upstream_deleted_remote_and_stale_edits_never_integrate_old_refs() {
        let fixture = Fixture::new();
        git(
            &fixture.repo.path,
            &["config", "--unset", "branch.main.merge"],
        );
        assert!(options(&fixture.repo, true).unwrap().restriction.is_some());
        git(
            &fixture.repo.path,
            &["config", "branch.main.merge", "refs/heads/main"],
        );
        git(
            &fixture.repo.path,
            &[
                "symbolic-ref",
                "refs/remotes/equipo/main",
                "refs/heads/main",
            ],
        );
        let state = options(&fixture.repo, true).unwrap();
        assert_eq!(
            preview(&fixture.repo, &state.token, true)
                .err()
                .unwrap()
                .code,
            "PULL_REFERENCE"
        );
        git(
            &fixture.repo.path,
            &["update-ref", "--no-deref", "-d", "refs/remotes/equipo/main"],
        );
        git(
            &fixture.repo.path,
            &["update-ref", "refs/remotes/equipo/main", &fixture.base],
        );
        let plan = fixture.plan();
        fs::write(
            fixture.repo.path.join("archivo ü.txt"),
            "precious local data\n",
        )
        .unwrap();
        assert_eq!(
            integrate(&fixture.repo, plan, true).unwrap_err().code,
            "STALE"
        );
        assert_eq!(
            fs::read_to_string(fixture.repo.path.join("archivo ü.txt")).unwrap(),
            "precious local data\n"
        );
        fs::write(fixture.repo.path.join("archivo ü.txt"), "base\n").unwrap();
        let plan = fixture.plan();
        git(
            &fixture.repo.path,
            &["config", "branch.main.merge", "refs/heads/other"],
        );
        assert_eq!(
            integrate(&fixture.repo, plan, true).unwrap_err().code,
            "STALE"
        );
        git(
            &fixture.repo.path,
            &["config", "branch.main.merge", "refs/heads/main"],
        );
        git(&fixture.server, &["update-ref", "-d", "refs/heads/main"]);
        let state = options(&fixture.repo, true).unwrap();
        assert_eq!(
            preview(&fixture.repo, &state.token, true)
                .err()
                .unwrap()
                .code,
            "PULL_FETCH"
        );
        assert_eq!(
            git(&fixture.repo.path, &["rev-parse", "HEAD"]),
            fixture.base
        );
        assert!(!fixture.repo.path.join(".git/MERGE_HEAD").exists());
    }

    #[test]
    fn pull_divergence_uses_recoverable_merge_instead_of_implicit_rebase() {
        let fixture = Fixture::new();
        fs::write(fixture.repo.path.join("archivo ü.txt"), "local\n").unwrap();
        git(&fixture.repo.path, &["add", "--all"]);
        git(&fixture.repo.path, &["commit", "-m", "local"]);
        git(&fixture.repo.path, &["config", "pull.rebase", "true"]);
        git(
            &fixture.repo.path,
            &["config", "branch.main.mergeOptions", "-Xours"],
        );
        let plan = fixture.plan();
        assert_eq!(plan.view.merge.relation, "diverged");
        integrate(&fixture.repo, plan, true).unwrap();
        let pending = merge::read(&fixture.repo, true).unwrap().unwrap();
        assert_eq!(pending.conflicts, ["archivo ü.txt"]);
        merge::edit(&fixture.repo, &pending.token, merge::Edit::Abort, true).unwrap();
        assert_eq!(
            fs::read_to_string(fixture.repo.path.join("archivo ü.txt")).unwrap(),
            "local\n"
        );
        assert!(!fixture.repo.path.join(".git/rebase-merge").exists());
        let state = branches::read(&fixture.repo, true).unwrap();
        assert_eq!(
            merge::preview(&fixture.repo, &state.token, "peer", true)
                .unwrap()
                .relation,
            "diverged"
        );
    }

    #[test]
    fn pull_fetch_preview_allows_dirty_and_untracked_while_direct_integrate_blocks() {
        let fixture = Fixture::new();
        fs::write(fixture.repo.path.join("archivo ü.txt"), "dirty\n").unwrap();
        fs::write(
            fixture.repo.path.join("nuevo-sin-seguimiento.txt"),
            "draft\n",
        )
        .unwrap();

        let state = options(&fixture.repo, true).unwrap();
        assert!(state.restriction.is_none());
        assert!(state.integration_restriction.is_some());
        assert_eq!(state.pending_changes, 2);
        assert_eq!(state.tracked_changes, 1);
        assert_eq!(state.untracked_changes, 1);
        assert!(state.can_stash_and_pull);

        let plan = preview(&fixture.repo, &state.token, true).unwrap();
        assert_eq!(plan.view.merge.relation, "fastForward");
        assert_eq!(plan.view.merge.incoming, 1);

        let err = integrate(&fixture.repo, plan, true).unwrap_err();
        assert_eq!(err.code, "PULL_RESTRICTED");
        assert_eq!(
            fs::read_to_string(fixture.repo.path.join("archivo ü.txt")).unwrap(),
            "dirty\n"
        );
        assert_eq!(
            fs::read_to_string(fixture.repo.path.join("nuevo-sin-seguimiento.txt")).unwrap(),
            "draft\n"
        );
    }

    #[test]
    fn pull_integrate_with_stash_restores_tracked_untracked_and_keeps_ignored() {
        let fixture = Fixture::new();
        fs::write(fixture.repo.path.join(".gitignore"), "ignored.log\n").unwrap();
        fs::write(fixture.repo.path.join("local.txt"), "initial\n").unwrap();
        git(&fixture.repo.path, &["add", "--all"]);
        git(&fixture.repo.path, &["commit", "-m", "shared base"]);
        let shared_base = git(&fixture.repo.path, &["rev-parse", "HEAD"]);
        git(
            &fixture.repo.path,
            &["push", "--force", "equipo", "HEAD:refs/heads/main"],
        );
        git(&fixture.repo.path, &["switch", "-c", "upstream-work"]);
        fs::write(fixture.repo.path.join("remote-only.txt"), "from server\n").unwrap();
        git(&fixture.repo.path, &["add", "--all"]);
        git(&fixture.repo.path, &["commit", "-m", "upstream commit"]);
        let upstream_head = git(&fixture.repo.path, &["rev-parse", "HEAD"]);
        git(
            &fixture.repo.path,
            &["push", "equipo", "HEAD:refs/heads/main"],
        );
        git(&fixture.repo.path, &["switch", "main"]);
        git(
            &fixture.repo.path,
            &["update-ref", "refs/remotes/equipo/main", &shared_base],
        );

        fs::write(fixture.repo.path.join("local.txt"), "edited locally\n").unwrap();
        fs::write(fixture.repo.path.join("untracked.txt"), "new local\n").unwrap();
        fs::write(fixture.repo.path.join("ignored.log"), "keep ignored\n").unwrap();

        let state = options(&fixture.repo, true).unwrap();
        assert_eq!(state.tracked_changes, 1);
        assert_eq!(state.untracked_changes, 1);
        let plan = preview(&fixture.repo, &state.token, true).unwrap();
        let outcome = integrate_with_stash(&fixture.repo, plan, true, true).unwrap();

        assert!(outcome.stash_restored);
        assert!(!outcome.stash_preserved);
        assert!(!outcome.merge_pending);
        assert!(outcome.conflicts.is_empty());
        assert_eq!(
            git(&fixture.repo.path, &["rev-parse", "HEAD"]),
            upstream_head
        );
        assert_eq!(
            fs::read_to_string(fixture.repo.path.join("remote-only.txt")).unwrap(),
            "from server\n"
        );
        assert_eq!(
            fs::read_to_string(fixture.repo.path.join("local.txt")).unwrap(),
            "edited locally\n"
        );
        assert_eq!(
            fs::read_to_string(fixture.repo.path.join("untracked.txt")).unwrap(),
            "new local\n"
        );
        assert_eq!(
            fs::read_to_string(fixture.repo.path.join("ignored.log")).unwrap(),
            "keep ignored\n"
        );
    }

    #[test]
    fn pull_integrate_with_stash_rejects_untracked_when_option_disabled() {
        let fixture = Fixture::new();
        fs::write(fixture.repo.path.join("untracked.txt"), "untracked\n").unwrap();

        let plan = fixture.plan();
        let err = integrate_with_stash(&fixture.repo, plan, false, true).unwrap_err();
        assert_eq!(err.code, "PULL_UNTRACKED");
        assert_eq!(
            git(&fixture.repo.path, &["rev-parse", "HEAD"]),
            fixture.base
        );
        assert_eq!(
            fs::read_to_string(fixture.repo.path.join("untracked.txt")).unwrap(),
            "untracked\n"
        );
    }

    #[test]
    fn pull_integrate_with_stash_preserves_stash_on_restore_conflict() {
        let fixture = Fixture::new();
        fs::write(fixture.repo.path.join("archivo ü.txt"), "local-conflict\n").unwrap();

        let plan = fixture.plan();
        let outcome = integrate_with_stash(&fixture.repo, plan, true, true).unwrap();

        assert!(!outcome.stash_restored);
        assert!(outcome.stash_preserved);
        assert!(!outcome.merge_pending);
        assert!(outcome.warning.is_some());
        assert_eq!(
            git(&fixture.repo.path, &["rev-parse", "HEAD"]),
            fixture.incoming
        );
        assert!(!git(&fixture.repo.path, &["stash", "list"]).is_empty());
    }

    #[test]
    fn pull_integrate_with_stash_preserves_stash_when_diverged_merge_pending() {
        let fixture = Fixture::new();
        fs::write(fixture.repo.path.join("archivo ü.txt"), "local-commit\n").unwrap();
        git(&fixture.repo.path, &["add", "--all"]);
        git(&fixture.repo.path, &["commit", "-m", "local diverged"]);
        fs::write(fixture.repo.path.join("notes.txt"), "work in progress\n").unwrap();

        let plan = fixture.plan();
        assert_eq!(plan.view.merge.relation, "diverged");
        let outcome = integrate_with_stash(&fixture.repo, plan, true, true).unwrap();

        assert!(!outcome.stash_restored);
        assert!(outcome.stash_preserved);
        assert!(outcome.merge_pending);
        assert_eq!(outcome.conflicts, ["archivo ü.txt"]);
        assert!(merge::read(&fixture.repo, true).unwrap().is_some());
        assert!(!git(&fixture.repo.path, &["stash", "list"]).is_empty());
    }

    #[test]
    fn pull_on_dev_updates_local_base_fast_forward_and_integrates_base_after_pr_merge() {
        let fixture = Fixture::new();
        git(&fixture.repo.path, &["switch", "-c", "dev"]);
        git(
            &fixture.repo.path,
            &["push", "equipo", "HEAD:refs/heads/dev"],
        );
        git(
            &fixture.repo.path,
            &["config", "branch.dev.remote", "equipo"],
        );
        git(
            &fixture.repo.path,
            &["config", "branch.dev.merge", "refs/heads/dev"],
        );
        git(
            &fixture.repo.path,
            &["update-ref", "refs/remotes/equipo/main", &fixture.base],
        );

        let state = options(&fixture.repo, true).unwrap();
        assert_eq!(state.base_branch.as_deref(), Some("main"));

        let plan = preview(&fixture.repo, &state.token, true).unwrap();
        assert_eq!(plan.view.merge.relation, "upToDate");
        let base_sync = plan.view.base_sync.as_ref().expect("expected base_sync");
        assert!(base_sync.base_updated);
        assert_eq!(base_sync.base_branch, "main");
        assert_eq!(base_sync.local_base_hash, fixture.incoming);
        assert_eq!(base_sync.remote_base_hash, fixture.incoming);
        assert!(base_sync.can_integrate);
        assert_eq!(base_sync.merge.relation, "fastForward");
        assert_eq!(
            git(&fixture.repo.path, &["rev-parse", "refs/heads/main"]),
            fixture.incoming
        );

        integrate_base(&fixture.repo, plan, true).unwrap();
        assert_eq!(
            git(&fixture.repo.path, &["rev-parse", "HEAD"]),
            fixture.incoming
        );
    }

    #[test]
    fn pull_on_dev_blocks_base_integration_when_local_base_diverged() {
        let fixture = Fixture::new();
        git(&fixture.repo.path, &["switch", "-c", "dev"]);
        git(
            &fixture.repo.path,
            &["push", "equipo", "HEAD:refs/heads/dev"],
        );
        git(
            &fixture.repo.path,
            &["config", "branch.dev.remote", "equipo"],
        );
        git(
            &fixture.repo.path,
            &["config", "branch.dev.merge", "refs/heads/dev"],
        );
        git(&fixture.repo.path, &["switch", "main"]);
        fs::write(fixture.repo.path.join("local-main.txt"), "local only\n").unwrap();
        git(&fixture.repo.path, &["add", "--all"]);
        git(&fixture.repo.path, &["commit", "-m", "local main diverged"]);
        let local_main_head = git(&fixture.repo.path, &["rev-parse", "HEAD"]);
        git(&fixture.repo.path, &["switch", "dev"]);

        let plan = fixture.plan();
        let base_sync = plan.view.base_sync.as_ref().expect("expected base_sync");
        assert!(!base_sync.base_updated);
        assert_eq!(base_sync.base_relation, "diverged");
        assert!(!base_sync.can_integrate);
        assert_eq!(
            git(&fixture.repo.path, &["rev-parse", "refs/heads/main"]),
            local_main_head
        );

        let err = integrate_base(&fixture.repo, plan, true).unwrap_err();
        assert_eq!(err.code, "PULL_BASE_UNAVAILABLE");
        assert_eq!(
            git(&fixture.repo.path, &["rev-parse", "HEAD"]),
            fixture.base
        );
    }
}
