use crate::{
    accounts, forge,
    git::{self, GitError},
    pull, push, remotes, ssh,
    state::{AppState, library_directory, selected, session, set_repository_trust, trusted},
    sync_base, undo,
};
use tauri::State;

#[tauri::command]
pub(crate) async fn read_remotes(
    id: String,
    state: State<'_, AppState>,
) -> git::Result<remotes::Remotes> {
    let repo = selected(&state, &id)?;
    let allowed = trusted(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || remotes::read(&repo, allowed))
        .await
        .map_err(|_| GitError::new("WORKER", "No se pudieron leer los remotos."))?
}

#[tauri::command]
pub(crate) async fn read_ssh_accounts(app: tauri::AppHandle) -> git::Result<accounts::Accounts> {
    let directory = library_directory(&app)?;
    tauri::async_runtime::spawn_blocking(move || accounts::read(&directory))
        .await
        .map_err(|_| GitError::new("WORKER", "No se pudieron leer los perfiles SSH."))?
}

#[tauri::command]
pub(crate) async fn save_ssh_accounts(
    token: String,
    profiles: Vec<accounts::Profile>,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> git::Result<accounts::Accounts> {
    let directory = library_directory(&app)?;
    let lock = state.library_lock.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock
            .lock()
            .map_err(|_| GitError::new("STATE", "No se pudo bloquear la configuración."))?;
        accounts::save(&directory, &token, profiles)
    })
    .await
    .map_err(|_| GitError::new("WORKER", "No se pudieron guardar los perfiles SSH."))?
}

#[tauri::command]
pub(crate) async fn read_ssh_agent(
    id: String,
    state: State<'_, AppState>,
) -> git::Result<ssh::AgentStatus> {
    let s = session(&state, &id)?;
    if !s.is_trusted()? {
        return Err(GitError::new(
            "UNTRUSTED",
            "Autoriza el repositorio antes de consultar su cliente SSH.",
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = s
            .writes
            .try_lock()
            .map_err(|_| GitError::new("BUSY", "Otra operación sigue en curso."))?;
        ssh::agent_status(&s.repo)
    })
    .await
    .map_err(|_| GitError::new("WORKER", "No se pudo consultar el agente SSH."))?
}

#[tauri::command]
pub(crate) async fn read_authentication_status(
    id: String,
    state: State<'_, AppState>,
) -> git::Result<ssh::AuthenticationStatus> {
    let s = session(&state, &id)?;
    if !s.is_trusted()? {
        return Err(GitError::new(
            "UNTRUSTED",
            "Autoriza el repositorio antes de consultar autenticación.",
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = s
            .writes
            .try_lock()
            .map_err(|_| GitError::new("BUSY", "Otra operación sigue en curso."))?;
        ssh::authentication_status(&s.repo)
    })
    .await
    .map_err(|_| GitError::new("WORKER", "No se pudo consultar autenticación."))?
}

#[tauri::command]
pub(crate) async fn authorize_remote_operations(
    id: String,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> git::Result<remotes::Remotes> {
    let repo = set_repository_trust(&app, &state, &id, true)?;
    tauri::async_runtime::spawn_blocking(move || remotes::read(&repo, true))
        .await
        .map_err(|_| GitError::new("WORKER", "No se pudieron leer los remotos."))?
}

#[tauri::command]
pub(crate) async fn edit_remote(
    id: String,
    token: String,
    edit: remotes::Edit,
    state: State<'_, AppState>,
) -> git::Result<remotes::OperationResult> {
    let s = session(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = s
            .writes
            .try_lock()
            .map_err(|_| GitError::new("BUSY", "Otra operación Git sigue en curso."))?;
        let allowed = s.is_trusted()?;
        remotes::edit(&s.repo, &token, edit, allowed)
    })
    .await
    .map_err(|_| {
        GitError::new(
            "WORKER",
            "La operación se interrumpió. Actualiza los remotos antes de repetir.",
        )
    })?
}

#[tauri::command]
pub(crate) async fn contact_remote(
    id: String,
    token: String,
    name: String,
    fetch: bool,
    include_tags: Option<bool>,
    state: State<'_, AppState>,
) -> git::Result<remotes::OperationResult> {
    let s = session(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = s
            .writes
            .try_lock()
            .map_err(|_| GitError::new("BUSY", "Otra operación Git sigue en curso."))?;
        let allowed = s.is_trusted()?;
        remotes::contact_with_options(
            &s.repo,
            &token,
            &name,
            fetch,
            include_tags.unwrap_or(false),
            allowed,
        )
    })
    .await
    .map_err(|_| {
        GitError::new(
            "WORKER",
            "La operación se interrumpió. Actualiza antes de repetir; no hay reintentos automáticos.",
        )
    })?
}

#[tauri::command]
pub(crate) async fn read_push_options(
    id: String,
    state: State<'_, AppState>,
) -> git::Result<push::Options> {
    let repo = selected(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || push::options(&repo))
        .await
        .map_err(|_| GitError::new("WORKER", "No se pudieron leer las ramas locales."))?
}

#[tauri::command]
pub(crate) async fn preview_push(
    id: String,
    token: String,
    remote: String,
    source_branch: String,
    target_branch: String,
    set_upstream: bool,
    state: State<'_, AppState>,
) -> git::Result<push::Preview> {
    let s = session(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = s
            .writes
            .try_lock()
            .map_err(|_| GitError::new("BUSY", "Otra operación Git sigue en curso."))?;
        let allowed = s.is_trusted()?;
        let mut slot = s
            .push_plan
            .lock()
            .map_err(|_| GitError::new("STATE", "No se pudo guardar la revisión de push."))?;
        *slot = None;
        let plan = push::preview(
            &s.repo,
            &token,
            &remote,
            &source_branch,
            &target_branch,
            set_upstream,
            allowed,
        )?;
        let view = plan.view.clone();
        *slot = Some(plan);
        Ok(view)
    })
    .await
    .map_err(|_| {
        GitError::new(
            "WORKER",
            "No se pudo revisar el push. Vuelve a revisar antes de publicar.",
        )
    })?
}

#[tauri::command]
pub(crate) async fn publish_push(
    id: String,
    preview_token: String,
    state: State<'_, AppState>,
) -> git::Result<push::Outcome> {
    let s = session(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = s
            .writes
            .try_lock()
            .map_err(|_| GitError::new("BUSY", "Otra operación Git sigue en curso."))?;
        let allowed = s.is_trusted()?;
        let plan = s
            .push_plan
            .lock()
            .map_err(|_| GitError::new("STATE", "No se pudo leer la revisión."))?
            .take()
            .ok_or_else(|| {
                GitError::new(
                    "PUSH_REVIEW",
                    "No hay revisión activa. Revisa el destino antes de publicar.",
                )
            })?;
        if plan.view.token != preview_token {
            return Err(GitError::new(
                "PUSH_REVIEW",
                "La revisión ya no está activa. Vuelve a revisar antes de publicar.",
            ));
        }
        push::publish(&s.repo, plan, allowed)
    })
    .await
    .map_err(|_| {
        GitError::new(
            "WORKER",
            "La publicación se interrumpió. Comprueba el destino antes de repetir; no hay reintentos automáticos.",
        )
    })?
}

#[tauri::command]
pub(crate) async fn read_pull_options(
    id: String,
    state: State<'_, AppState>,
) -> git::Result<pull::Options> {
    let repo = selected(&state, &id)?;
    let allowed = trusted(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || pull::options(&repo, allowed))
        .await
        .map_err(|_| GitError::new("WORKER", "No se pudo leer la configuración de Pull."))?
}

#[tauri::command]
pub(crate) async fn preview_pull(
    id: String,
    token: String,
    include_tags: Option<bool>,
    state: State<'_, AppState>,
) -> git::Result<pull::Preview> {
    let s = session(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = s
            .writes
            .try_lock()
            .map_err(|_| GitError::new("BUSY", "Hay una operación Git en curso."))?;
        let allowed = s.is_trusted()?;
        let mut slot = s
            .pull_plan
            .lock()
            .map_err(|_| GitError::new("STATE", "No se pudo invalidar la revisión de Pull."))?;
        *slot = None;
        *s.push_plan
            .lock()
            .map_err(|_| GitError::new("STATE", "No se pudo invalidar la revisión de push."))? =
            None;
        let plan =
            pull::preview_with_options(&s.repo, &token, include_tags.unwrap_or(false), allowed)?;
        let view = plan.view.clone();
        *slot = Some(plan);
        Ok(view)
    })
    .await
    .map_err(|_| {
        GitError::new(
            "WORKER",
            "Fetch se interrumpió. Actualiza Pull; no se integran cambios automáticamente.",
        )
    })?
}

#[tauri::command]
pub(crate) async fn integrate_pull(
    id: String,
    preview_token: String,
    state: State<'_, AppState>,
) -> git::Result<crate::merge::Outcome> {
    let s = session(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = s
            .writes
            .try_lock()
            .map_err(|_| GitError::new("BUSY", "Hay una operación Git en curso."))?;
        let allowed = s.is_trusted()?;
        let plan = s
            .pull_plan
            .lock()
            .map_err(|_| GitError::new("STATE", "No se pudo leer la revisión de Pull."))?
            .take()
            .ok_or_else(|| {
                GitError::new(
                    "PULL_REVIEW",
                    "No hay revisión activa. Confirma Fetch y vuelve a revisar Pull.",
                )
            })?;
        if plan.view.token != preview_token {
            return Err(GitError::new(
                "PULL_REVIEW",
                "La revisión ya no está activa. Vuelve a revisar Pull.",
            ));
        }
        *s.push_plan
            .lock()
            .map_err(|_| GitError::new("STATE", "No se pudo invalidar la revisión de push."))? =
            None;
        pull::integrate(&s.repo, plan, allowed)
    })
    .await
    .map_err(|_| {
        GitError::new(
            "WORKER",
            "La integración se interrumpió. Revisa el merge en Ramas antes de repetir.",
        )
    })?
}

#[tauri::command]
pub(crate) async fn integrate_pull_with_stash(
    id: String,
    preview_token: String,
    include_untracked: bool,
    state: State<'_, AppState>,
) -> git::Result<pull::StashIntegrateOutcome> {
    let s = session(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = s
            .writes
            .try_lock()
            .map_err(|_| GitError::new("BUSY", "Hay una operación Git en curso."))?;
        let allowed = s.is_trusted()?;
        let plan = s
            .pull_plan
            .lock()
            .map_err(|_| GitError::new("STATE", "No se pudo leer la revisión de Pull."))?
            .take()
            .ok_or_else(|| {
                GitError::new(
                    "PULL_REVIEW",
                    "No hay revisión activa. Confirma Fetch y vuelve a revisar Pull.",
                )
            })?;
        if plan.view.token != preview_token {
            return Err(GitError::new(
                "PULL_REVIEW",
                "La revisión ya no está activa. Vuelve a revisar Pull.",
            ));
        }
        *s.push_plan
            .lock()
            .map_err(|_| GitError::new("STATE", "No se pudo invalidar la revisión de push."))? =
            None;
        pull::integrate_with_stash(&s.repo, plan, include_untracked, allowed)
    })
    .await
    .map_err(|_| {
        GitError::new(
            "WORKER",
            "La integración con Stash se interrumpió. Revisa Cambios y Stash antes de repetir.",
        )
    })?
}

#[tauri::command]
pub(crate) async fn integrate_pull_base(
    id: String,
    preview_token: String,
    state: State<'_, AppState>,
) -> git::Result<crate::merge::Outcome> {
    let s = session(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = s
            .writes
            .try_lock()
            .map_err(|_| GitError::new("BUSY", "Hay una operación Git en curso."))?;
        let allowed = s.is_trusted()?;
        let plan = s
            .pull_plan
            .lock()
            .map_err(|_| GitError::new("STATE", "No se pudo leer la revisión de Pull."))?
            .take()
            .ok_or_else(|| {
                GitError::new(
                    "PULL_REVIEW",
                    "No hay revisión activa. Confirma Fetch y vuelve a revisar Pull.",
                )
            })?;
        if plan.view.token != preview_token {
            return Err(GitError::new(
                "PULL_REVIEW",
                "La revisión ya no está activa. Vuelve a revisar Pull.",
            ));
        }
        *s.push_plan
            .lock()
            .map_err(|_| GitError::new("STATE", "No se pudo invalidar la revisión de push."))? =
            None;
        let label = match plan.view.base_sync.as_ref() {
            Some(base) => format!(
                "Integrar {} → {}",
                base.base_branch, plan.view.merge.destination
            ),
            None => format!("Integrar rama base → {}", plan.view.merge.destination),
        };
        let before = undo::capture_ref_state(&s.repo);
        let outcome = pull::integrate_base(&s.repo, plan, allowed)?;
        let after = undo::capture_ref_state(&s.repo);
        if before.head != after.head && crate::merge::read(&s.repo, true)?.is_none() {
            let _ = undo::record(&s.repo, "pull-base", &label, before, after);
        }
        Ok(outcome)
    })
    .await
    .map_err(|_| {
        GitError::new(
            "WORKER",
            "La integración de la rama base se interrumpió. Revisa Ramas antes de repetir.",
        )
    })?
}

#[tauri::command]
pub(crate) async fn read_sync_base_options(
    id: String,
    state: State<'_, AppState>,
) -> git::Result<sync_base::Options> {
    let repo = selected(&state, &id)?;
    let allowed = trusted(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || sync_base::options(&repo, allowed))
        .await
        .map_err(|_| {
            GitError::new(
                "WORKER",
                "No se pudo leer la configuración de sincronización de rama base.",
            )
        })?
}

#[tauri::command]
pub(crate) async fn preview_sync_base(
    id: String,
    token: String,
    remote: String,
    base_branch: String,
    state: State<'_, AppState>,
) -> git::Result<sync_base::Preview> {
    let s = session(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = s
            .writes
            .try_lock()
            .map_err(|_| GitError::new("BUSY", "Hay una operación Git en curso."))?;
        let allowed = s.is_trusted()?;
        let mut slot = s.sync_base_plan.lock().map_err(|_| {
            GitError::new("STATE", "No se pudo invalidar la revisión de rama base.")
        })?;
        *slot = None;
        *s.push_plan
            .lock()
            .map_err(|_| GitError::new("STATE", "No se pudo invalidar la revisión de push."))? =
            None;
        let plan = sync_base::preview(&s.repo, &token, &remote, &base_branch, allowed)?;
        let view = plan.view.clone();
        *slot = Some(plan);
        Ok(view)
    })
    .await
    .map_err(|_| {
        GitError::new(
            "WORKER",
            "La consulta de rama base se interrumpió. Vuelve a revisar antes de confirmar.",
        )
    })?
}

#[tauri::command]
pub(crate) async fn confirm_sync_base(
    id: String,
    preview_token: String,
    state: State<'_, AppState>,
) -> git::Result<sync_base::Outcome> {
    let s = session(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = s
            .writes
            .try_lock()
            .map_err(|_| GitError::new("BUSY", "Hay una operación Git en curso."))?;
        let allowed = s.is_trusted()?;
        let plan = s
            .sync_base_plan
            .lock()
            .map_err(|_| GitError::new("STATE", "No se pudo leer la revisión de rama base."))?
            .take()
            .ok_or_else(|| {
                GitError::new(
                    "SYNC_BASE_REVIEW",
                    "No hay revisión activa. Consulta y revisa la rama base primero.",
                )
            })?;
        if plan.view.token != preview_token {
            return Err(GitError::new(
                "SYNC_BASE_REVIEW",
                "La revisión ya no está activa. Consulta de nuevo antes de confirmar.",
            ));
        }
        *s.push_plan
            .lock()
            .map_err(|_| GitError::new("STATE", "No se pudo invalidar la revisión de push."))? =
            None;
        let label = format!(
            "Sincronizar {} → {}",
            plan.view.base_branch, plan.view.current_branch
        );
        let before = undo::capture_ref_state(&s.repo);
        let outcome = sync_base::confirm(&s.repo, plan, allowed)?;
        let after = undo::capture_ref_state(&s.repo);
        if before.head != after.head && !outcome.merge_pending {
            let _ = undo::record(&s.repo, "sync-base", &label, before, after);
        }
        Ok(outcome)
    })
    .await
    .map_err(|_| {
        GitError::new(
            "WORKER",
            "La sincronización de rama base se interrumpió. Revisa Ramas antes de repetir.",
        )
    })?
}

#[tauri::command]
pub(crate) async fn read_forge_info(
    id: String,
    state: State<'_, AppState>,
) -> git::Result<forge::ForgeInfo> {
    let repo = selected(&state, &id)?;
    let allowed = trusted(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || forge::inspect(&repo, allowed))
        .await
        .map_err(|_| GitError::new("WORKER", "No se pudo inspeccionar el proveedor remoto."))?
}

#[tauri::command]
pub(crate) async fn fetch_pull_requests(
    id: String,
    state: State<'_, AppState>,
) -> git::Result<forge::PullRequestsOutcome> {
    let repo = selected(&state, &id)?;
    let allowed = trusted(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || forge::fetch_pull_requests(&repo, allowed))
        .await
        .map_err(|_| GitError::new("WORKER", "La consulta de PRs/MRs se interrumpió."))?
}

#[tauri::command]
pub(crate) async fn fetch_forge_issues(
    id: String,
    state: State<'_, AppState>,
) -> git::Result<forge::IssuesOutcome> {
    let repo = selected(&state, &id)?;
    let allowed = trusted(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || forge::fetch_issues(&repo, allowed))
        .await
        .map_err(|_| GitError::new("WORKER", "La consulta de incidencias se interrumpió."))?
}

#[tauri::command]
pub(crate) async fn open_forge_url(
    id: String,
    url: String,
    state: State<'_, AppState>,
) -> git::Result<String> {
    let repo = selected(&state, &id)?;
    let allowed = trusted(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || forge::open_url(&repo, &url, allowed))
        .await
        .map_err(|_| GitError::new("WORKER", "No se pudo abrir la URL del proveedor remoto."))?
}
