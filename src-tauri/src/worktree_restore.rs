use crate::{
    changes::{self, MutationResult},
    git::{self, GitError, Repository, Result},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

const RESTORE_DIR_NAME: &str = "ravengit-restore";
const MAX_FILE_SIZE: usize = 64 * 1024 * 1024;
static BACKUP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub token: String,
    pub path: String,
    pub diff: String,
    pub current_content: String,
    pub target_content: String,
    pub is_redo: bool,
    pub backup_id: String,
    #[serde(default)]
    pub untracked: bool,
    #[serde(default)]
    pub deleted: bool,
    #[serde(skip)]
    pub(crate) raw_target: Option<Vec<u8>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchItem {
    pub path: String,
    pub untracked: bool,
    pub deleted: bool,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchPlan {
    pub token: String,
    pub items: Vec<BatchItem>,
    #[serde(skip)]
    pub(crate) plans: Vec<Plan>,
    #[serde(skip)]
    pub(crate) paths: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchOutcome {
    pub result: MutationResult,
    pub count: usize,
    pub message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub result: MutationResult,
    pub backup: String,
    pub is_redo: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreStatus {
    pub can_restore: bool,
    pub can_redo: bool,
    pub last_backup: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupMetadata {
    id: String,
    path: String,
    original_sha256: String,
    target_sha256: String,
    is_redo: bool,
    timestamp: u64,
}

fn error(code: &'static str, message: impl Into<String>) -> GitError {
    GitError::new(code, message)
}

fn hash_bytes(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn git_dir(repo: &Repository) -> Result<PathBuf> {
    let raw = git::text(&repo.path, &["rev-parse", "--absolute-git-dir"])?;
    let path = PathBuf::from(raw.trim_end_matches(['\r', '\n']));
    path.canonicalize()
        .map_err(|_| error("GIT_DIR", "No se pudo localizar la carpeta Git."))
}

fn restore_root(repo: &Repository) -> Result<PathBuf> {
    let dir = git_dir(repo)?.join(RESTORE_DIR_NAME);
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|_| {
            error(
                "RESTORE_IO",
                "No se pudo crear la carpeta de respaldos de restauración.",
            )
        })?;
    }
    Ok(dir)
}

fn slugify(path: &str) -> String {
    path.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

fn latest_backup(repo: &Repository, path: &str) -> Option<(PathBuf, BackupMetadata)> {
    let root = restore_root(repo).ok()?;
    let entries = fs::read_dir(&root).ok()?;
    let mut matching = Vec::new();
    for entry in entries.flatten() {
        let sub = entry.path();
        if !sub.is_dir() {
            continue;
        }
        let meta_path = sub.join("metadata.json");
        let content_path = sub.join("backup_content");
        if !meta_path.is_file() || !content_path.is_file() {
            continue;
        }
        let parsed: Option<BackupMetadata> = fs::read_to_string(&meta_path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok());
        if let Some(meta) = parsed.filter(|m| m.path == path) {
            matching.push((sub, meta));
        }
    }
    matching.sort_by_key(|a| std::cmp::Reverse(a.1.timestamp));
    matching.into_iter().next()
}

pub fn check_status(repo: &Repository, path: &str, trusted: bool) -> Result<RestoreStatus> {
    if !trusted {
        return Ok(RestoreStatus {
            can_restore: false,
            can_redo: false,
            last_backup: None,
        });
    }
    let state = changes::read(repo, true)?;
    let entry = state.entries.iter().find(|e| e.path == path);
    let can_restore = entry
        .is_some_and(|e| !e.conflict && !e.submodule && (e.untracked || e.worktree_status != ' '));
    let latest = latest_backup(repo, path);
    let can_redo = latest.is_some();
    let last_backup = latest.map(|(_, m)| m.id);
    Ok(RestoreStatus {
        can_restore,
        can_redo,
        last_backup,
    })
}

pub fn preview(repo: &Repository, path: &str, is_redo: bool, trusted: bool) -> Result<Plan> {
    if !trusted {
        return Err(error(
            "TRUST_REQUIRED",
            "Autoriza este repositorio antes de modificar el árbol de trabajo.",
        ));
    }
    let full = changes::validated_path(repo, path)?;
    let git_dir_path = git_dir(repo)?;
    if git_dir_path.join("index.lock").exists() {
        return Err(error(
            "INDEX_LOCKED",
            "El índice Git está bloqueado por otro proceso.",
        ));
    }
    let state = changes::read(repo, true)?;

    let current_bytes = if full.exists() {
        let meta = fs::symlink_metadata(&full)
            .map_err(|_| error("FILE_READ", "No se pudo obtener información del archivo."))?;
        if meta.file_type().is_symlink() || meta.is_dir() {
            return Err(error(
                "UNSUPPORTED_TYPE",
                "Sólo se admiten archivos regulares para restauración.",
            ));
        }
        if meta.len() > MAX_FILE_SIZE as u64 {
            return Err(error(
                "FILE_LIMIT",
                "El archivo supera el límite de 64 MiB.",
            ));
        }
        fs::read(&full).map_err(|_| error("FILE_READ", "No se pudo leer el archivo actual."))?
    } else {
        Vec::new()
    };

    let (target_bytes, backup_id, diff_text, is_untracked, is_deleted) = if !is_redo {
        let entry = state
            .entries
            .iter()
            .find(|e| e.path == path)
            .ok_or_else(|| {
                error(
                    "NOT_FOUND",
                    "El archivo no figura en los cambios de trabajo.",
                )
            })?;
        if entry.conflict || entry.submodule {
            return Err(error(
                "UNSUPPORTED_TYPE",
                "Resuelve conflictos o gestiona submódulos antes de restaurar.",
            ));
        }
        if entry.untracked {
            let timestamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| error("TIME", "Error de reloj de sistema."))?
                .as_nanos() as u64;
            let id = format!("ravengit-restore-{}-{}", slugify(path), timestamp);
            let preview_diff = match std::str::from_utf8(&current_bytes) {
                Ok(text) => {
                    let mut out =
                        format!("--- a/{path} (archivo nuevo sin seguimiento)\n+++ /dev/null\n");
                    let lines: Vec<&str> = text.lines().take(120).collect();
                    for line in &lines {
                        out.push('-');
                        out.push_str(line);
                        out.push('\n');
                    }
                    if text.lines().count() > 120 {
                        out.push_str("… (vista previa truncada)\n");
                    }
                    out
                }
                Err(_) => format!(
                    "--- a/{path} (archivo binario nuevo, {} bytes)\n+++ /dev/null\n",
                    current_bytes.len()
                ),
            };
            (Vec::new(), id, preview_diff, true, false)
        } else {
            if entry.worktree_status == ' ' {
                return Err(error(
                    "NO_CHANGES",
                    "El archivo no tiene modificaciones en el árbol de trabajo que restaurar.",
                ));
            }

            // Obtener contenido del índice
            let index_content = git::run(&repo.path, &["show", &format!(":{path}")])
                .or_else(|_| git::run(&repo.path, &["show", &format!("HEAD:{path}")]))
                .map_err(|_| {
                    error(
                        "INDEX_READ",
                        "No se pudo leer la versión registrada del archivo.",
                    )
                })?;

            if full.exists() && current_bytes == index_content {
                return Err(error(
                    "ALREADY_RESTORED",
                    "El archivo actual ya coincide exactamente con la versión del índice.",
                ));
            }

            let diff_bytes = git::run(&repo.path, &["diff", "--", path]).unwrap_or_default();
            let diff_str = String::from_utf8_lossy(&diff_bytes).to_string();

            let timestamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| error("TIME", "Error de reloj de sistema."))?
                .as_nanos() as u64;
            let id = format!("ravengit-restore-{}-{}", slugify(path), timestamp);

            (
                index_content,
                id,
                diff_str,
                false,
                entry.worktree_status == 'D',
            )
        }
    } else {
        // Redo: recuperar del último respaldo
        let (backup_dir, meta) = latest_backup(repo, path).ok_or_else(|| {
            error(
                "NO_BACKUP",
                "No hay ninguna copia de seguridad disponible para rehacer este archivo.",
            )
        })?;
        let backup_file = backup_dir.join("backup_content");
        let content = fs::read(&backup_file)
            .map_err(|_| error("BACKUP_READ", "No se pudo leer el contenido del respaldo."))?;

        if full.exists() && current_bytes == content {
            return Err(error(
                "ALREADY_APPLIED",
                "El archivo actual ya contiene los cambios del respaldo.",
            ));
        }

        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| error("TIME", "Error de reloj de sistema."))?
            .as_nanos() as u64;
        let id = format!("ravengit-redo-{}-{}", slugify(path), timestamp);

        let diff_str = format!(
            "--- a/{path} (actual)\n+++ b/{path} (respaldo {})\n@@ contenido respaldado @@\n",
            meta.id
        );

        (content, id, diff_str, false, false)
    };

    let current_hash = hash_bytes(&current_bytes);
    let target_hash = hash_bytes(&target_bytes);

    let mut token_hasher = Sha256::new();
    token_hasher.update(state.token.as_bytes());
    token_hasher.update(path.as_bytes());
    token_hasher.update(current_hash.as_bytes());
    token_hasher.update(target_hash.as_bytes());
    token_hasher.update([
        if is_redo { 1u8 } else { 0u8 },
        if is_untracked { 1u8 } else { 0u8 },
    ]);
    let token = format!("{:x}", token_hasher.finalize());

    let raw_target = Some(target_bytes.clone());
    let current_content_str =
        String::from_utf8(current_bytes).unwrap_or_else(|_| "(Contenido binario)".into());
    let target_content_str =
        String::from_utf8(target_bytes).unwrap_or_else(|_| "(Contenido binario)".into());

    Ok(Plan {
        token,
        path: path.to_string(),
        diff: diff_text,
        current_content: current_content_str,
        target_content: target_content_str,
        is_redo,
        backup_id,
        untracked: is_untracked,
        deleted: is_deleted,
        raw_target,
    })
}

fn next_backup_id(path: &str) -> Result<String> {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| error("TIME", "Error de reloj de sistema."))?
        .as_nanos() as u64;
    let seq = BACKUP_SEQ.fetch_add(1, Ordering::Relaxed);
    Ok(format!(
        "ravengit-restore-{}-{timestamp}-{seq}",
        slugify(path)
    ))
}

fn write_backup_entry(
    root: &Path,
    backup_id: &str,
    path: &str,
    current_bytes: &[u8],
    target_bytes: &[u8],
    is_redo: bool,
) -> Result<()> {
    let backup_dir = root.join(backup_id);
    fs::create_dir_all(&backup_dir).map_err(|_| {
        error(
            "RESTORE_IO",
            "No se pudo crear la carpeta de copia de seguridad.",
        )
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&backup_dir, fs::Permissions::from_mode(0o700));
    }
    let backup_content_path = backup_dir.join("backup_content");
    let mut bf = File::create(&backup_content_path)
        .map_err(|_| error("BACKUP_WRITE", "No se pudo guardar el archivo de respaldo."))?;
    bf.write_all(current_bytes)
        .and_then(|_| bf.sync_all())
        .map_err(|_| {
            error(
                "BACKUP_WRITE",
                "No se pudo escribir el archivo de respaldo.",
            )
        })?;

    let meta = BackupMetadata {
        id: backup_id.to_string(),
        path: path.to_string(),
        original_sha256: hash_bytes(current_bytes),
        target_sha256: hash_bytes(target_bytes),
        is_redo,
        timestamp: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| error("TIME", "Error de reloj de sistema."))?
            .as_secs(),
    };
    let meta_json = serde_json::to_string_pretty(&meta).map_err(|_| {
        error(
            "BACKUP_WRITE",
            "No se pudieron serializar los metadatos de respaldo.",
        )
    })?;
    fs::write(backup_dir.join("metadata.json"), meta_json).map_err(|_| {
        error(
            "BACKUP_WRITE",
            "No se pudieron escribir los metadatos de respaldo.",
        )
    })?;
    Ok(())
}

pub(crate) fn record_backup(
    repo: &Repository,
    path: &str,
    original: &[u8],
    target: &[u8],
) -> Result<String> {
    let root = restore_root(repo)?;
    let backup_id = next_backup_id(path)?;
    write_backup_entry(&root, &backup_id, path, original, target, false)?;
    Ok(backup_id)
}

pub fn execute(repo: &Repository, plan: Plan, trusted: bool) -> Result<Outcome> {
    if !trusted {
        return Err(error(
            "TRUST_REQUIRED",
            "Autoriza este repositorio antes de modificar el árbol de trabajo.",
        ));
    }

    // Comprobación de obsolescencia
    let fresh = preview(repo, &plan.path, plan.is_redo, trusted)?;
    if fresh.token != plan.token {
        return Err(error(
            "STALE_RESTORE",
            "El archivo o repositorio cambió desde la vista previa. Actualiza antes de continuar.",
        ));
    }

    execute_unchecked(repo, plan, true)
}

fn execute_unchecked(repo: &Repository, plan: Plan, read_updated_changes: bool) -> Result<Outcome> {
    let full = changes::validated_path(repo, &plan.path)?;
    let root = restore_root(repo)?;

    let current_bytes = if full.exists() {
        fs::read(&full).map_err(|_| error("FILE_READ", "No se pudo leer el archivo original."))?
    } else {
        Vec::new()
    };
    let target_bytes = plan
        .raw_target
        .as_deref()
        .unwrap_or(plan.target_content.as_bytes());

    write_backup_entry(
        &root,
        &plan.backup_id,
        &plan.path,
        &current_bytes,
        target_bytes,
        plan.is_redo,
    )?;

    // Escribir o eliminar archivo de destino en el árbol de trabajo
    if !plan.is_redo && plan.untracked {
        if full.exists() {
            fs::remove_file(&full).map_err(|_| {
                error(
                    "RESTORE_WRITE",
                    "No se pudo eliminar el archivo sin seguimiento del árbol de trabajo.",
                )
            })?;
        }
    } else {
        let parent = full
            .parent()
            .ok_or_else(|| error("PATH", "Ruta sin directorio padre."))?;
        if !parent.exists() {
            fs::create_dir_all(parent).map_err(|_| {
                error(
                    "RESTORE_WRITE",
                    "No se pudieron recrear las carpetas contenedoras.",
                )
            })?;
        }
        if target_bytes.is_empty() && !plan.is_redo {
            let mut tf = File::create(&full)
                .map_err(|_| error("RESTORE_WRITE", "No se pudo actualizar el archivo."))?;
            tf.write_all(target_bytes)
                .and_then(|_| tf.sync_all())
                .map_err(|_| error("RESTORE_WRITE", "No se pudo sincronizar el archivo."))?;
        } else {
            let temp_path = parent.join(format!(".ravengit-tmp-{}", plan.backup_id));
            let mut tf = OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .open(&temp_path)
                .map_err(|_| {
                    error(
                        "RESTORE_WRITE",
                        "No se pudo crear archivo temporal de restauración.",
                    )
                })?;
            tf.write_all(target_bytes)
                .and_then(|_| tf.sync_all())
                .map_err(|_| {
                    error(
                        "RESTORE_WRITE",
                        "No se pudo escribir archivo temporal de restauración.",
                    )
                })?;
            drop(tf);

            fs::rename(&temp_path, &full)
                .or_else(|_| {
                    let _ = fs::remove_file(&full);
                    fs::rename(&temp_path, &full)
                })
                .map_err(|_| {
                    error(
                        "RESTORE_WRITE",
                        "No se pudo reemplazar el archivo con la versión restaurada.",
                    )
                })?;
        }
    }

    let updated_changes = if read_updated_changes {
        changes::read(repo, true).ok()
    } else {
        None
    };
    let message = if plan.is_redo {
        "Cambios rehechos exitosamente desde el respaldo.".to_string()
    } else if plan.untracked {
        "Archivo sin seguimiento descartado. Se guardó una copia de seguridad para rehacer."
            .to_string()
    } else {
        "Archivo restaurado con éxito. Se guardó una copia de seguridad para rehacer.".to_string()
    };

    Ok(Outcome {
        result: MutationResult {
            commit_hash: None,
            changes: updated_changes,
            warning: None,
        },
        backup: plan.backup_id,
        is_redo: plan.is_redo,
        message,
    })
}

pub fn preview_batch(repo: &Repository, paths: &[String], trusted: bool) -> Result<BatchPlan> {
    if !trusted {
        return Err(error(
            "TRUST_REQUIRED",
            "Autoriza este repositorio antes de modificar el árbol de trabajo.",
        ));
    }
    if paths.is_empty() {
        return Err(error(
            "EMPTY_SELECTION",
            "Selecciona al menos un archivo para deshacer cambios.",
        ));
    }
    let mut unique_paths = Vec::with_capacity(paths.len());
    for raw in paths {
        if !unique_paths.contains(raw) {
            unique_paths.push(raw.clone());
        }
    }
    let mut plans = Vec::with_capacity(unique_paths.len());
    let mut items = Vec::with_capacity(unique_paths.len());
    let mut hasher = Sha256::new();
    for path in &unique_paths {
        let plan = preview(repo, path, false, true)?;
        hasher.update(plan.token.as_bytes());
        let summary = if plan.untracked {
            "Descartar archivo nuevo (con respaldo)".to_string()
        } else if plan.deleted {
            "Restaurar archivo eliminado".to_string()
        } else {
            "Restaurar a versión del índice".to_string()
        };
        items.push(BatchItem {
            path: plan.path.clone(),
            untracked: plan.untracked,
            deleted: plan.deleted,
            summary,
        });
        plans.push(plan);
    }
    Ok(BatchPlan {
        token: format!("{:x}", hasher.finalize()),
        items,
        plans,
        paths: unique_paths,
    })
}

pub fn execute_batch(repo: &Repository, plan: BatchPlan, trusted: bool) -> Result<BatchOutcome> {
    if !trusted {
        return Err(error(
            "TRUST_REQUIRED",
            "Autoriza este repositorio antes de modificar el árbol de trabajo.",
        ));
    }
    let fresh = preview_batch(repo, &plan.paths, true)?;
    if fresh.token != plan.token {
        return Err(error(
            "STALE_RESTORE",
            "Uno o más archivos cambiaron desde la vista previa. Actualiza antes de continuar.",
        ));
    }
    let count = plan.plans.len();
    for item_plan in plan.plans {
        execute_unchecked(repo, item_plan, false)?;
    }
    let updated_changes = changes::read(repo, true).ok();
    Ok(BatchOutcome {
        result: MutationResult {
            commit_hash: None,
            changes: updated_changes,
            warning: None,
        },
        count,
        message: if count == 1 {
            "Se deshicieron los cambios de 1 archivo (con respaldo).".into()
        } else {
            format!("Se deshicieron los cambios de {count} archivos (con respaldo).")
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);

    struct Fixture(Repository);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "ravengit-restore-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&path).unwrap();
            let repo = Repository {
                id: "test-restore".into(),
                path,
            };
            let f = Self(repo);
            f.git(&["init", "-b", "main"]);
            f.git(&["config", "user.name", "QA Restore"]);
            f.git(&["config", "user.email", "qa@example.invalid"]);
            f.git(&["config", "commit.gpgsign", "false"]);
            f.git(&["config", "core.autocrlf", "false"]);
            f
        }
        fn git(&self, args: &[&str]) -> String {
            git::text(&self.0.path, args).unwrap()
        }
        fn file(&self, name: &str, content: &str) {
            fs::write(self.0.path.join(name), content).unwrap();
        }
        fn read(&self, name: &str) -> String {
            fs::read_to_string(self.0.path.join(name)).unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0.path);
        }
    }

    #[test]
    fn restore_and_redo_cycle_with_stale_rejection() {
        let f = Fixture::new();
        f.file("tracked.txt", "linea 1\nlinea 2\n");
        f.git(&["add", "tracked.txt"]);
        f.git(&["commit", "-m", "inicial"]);

        // Modificamos el archivo
        f.file("tracked.txt", "linea 1\nlinea 2 modificada\n");

        // 1. Preview de restauración
        let plan = preview(&f.0, "tracked.txt", false, true).unwrap();
        assert!(!plan.is_redo);
        assert!(plan.target_content.contains("linea 2\n"));

        // 2. Ejecutar restauración
        let outcome = execute(&f.0, plan.clone(), true).unwrap();
        assert_eq!(f.read("tracked.txt"), "linea 1\nlinea 2\n");
        assert!(!outcome.backup.is_empty());

        // Comprobar que en disco existe el respaldo
        let root = restore_root(&f.0).unwrap();
        let backup_file = root.join(&outcome.backup).join("backup_content");
        assert_eq!(
            fs::read_to_string(backup_file).unwrap(),
            "linea 1\nlinea 2 modificada\n"
        );

        // 3. Status ahora permite rehacer
        let st = check_status(&f.0, "tracked.txt", true).unwrap();
        assert!(st.can_redo);

        // 4. Preview de Rehacer
        let redo_plan = preview(&f.0, "tracked.txt", true, true).unwrap();
        assert!(redo_plan.is_redo);
        assert_eq!(redo_plan.target_content, "linea 1\nlinea 2 modificada\n");

        // 5. Rechazo por vista obsoleta: modificar externamente antes de confirmar
        f.file("tracked.txt", "linea 1 cambiada externamente\n");
        let stale_err = execute(&f.0, redo_plan.clone(), true).unwrap_err();
        assert_eq!(stale_err.code, "STALE_RESTORE");
        // El archivo no fue sobreescrito
        assert_eq!(f.read("tracked.txt"), "linea 1 cambiada externamente\n");

        // 6. Volver a estado limpio y ejecutar Rehacer con preview fresca
        f.file("tracked.txt", "linea 1\nlinea 2\n");
        let fresh_redo = preview(&f.0, "tracked.txt", true, true).unwrap();
        let redo_outcome = execute(&f.0, fresh_redo, true).unwrap();
        assert!(redo_outcome.is_redo);
        assert_eq!(f.read("tracked.txt"), "linea 1\nlinea 2 modificada\n");
    }

    #[test]
    fn discards_untracked_and_restores_deleted_with_batch_support() {
        let f = Fixture::new();
        f.file("keep.txt", "uno\n");
        f.file("deleted.txt", "contenido original\n");
        f.git(&["add", "keep.txt", "deleted.txt"]);
        f.git(&["commit", "-m", "base"]);

        f.file("keep.txt", "dos\n");
        fs::remove_file(f.0.path.join("deleted.txt")).unwrap();
        f.file("nuevo.txt", "temporal\n");

        let batch = preview_batch(
            &f.0,
            &["keep.txt".into(), "deleted.txt".into(), "nuevo.txt".into()],
            true,
        )
        .unwrap();
        assert_eq!(batch.items.len(), 3);
        assert!(batch.items[2].untracked);
        assert!(batch.items[1].deleted);

        let outcome = execute_batch(&f.0, batch, true).unwrap();
        assert_eq!(outcome.count, 3);
        assert_eq!(f.read("keep.txt"), "uno\n");
        assert_eq!(f.read("deleted.txt"), "contenido original\n");
        assert!(!f.0.path.join("nuevo.txt").exists());

        // Rehacer permite recuperar el archivo nuevo descartado desde su respaldo
        let redo_nuevo = preview(&f.0, "nuevo.txt", true, true).unwrap();
        execute(&f.0, redo_nuevo, true).unwrap();
        assert_eq!(f.read("nuevo.txt"), "temporal\n");
    }
}
