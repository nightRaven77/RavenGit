use crate::{
    changes::{self, Changes},
    git::{self, GitError, Repository, Result},
    process,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

static NEXT_TMP: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Target {
    RepoGitignore,
    LocalExclude,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitignorePreview {
    pub target: Target,
    pub target_path: String,
    pub pattern: String,
    pub already_present: bool,
    pub tracked: bool,
    pub will_create_file: bool,
    pub preview_lines: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitignoreOutcome {
    pub target_path: String,
    pub pattern: String,
    pub added: bool,
    pub untrack_performed: bool,
    pub changes: Option<Changes>,
    pub message: String,
}

fn error(code: &'static str, message: impl Into<String>) -> GitError {
    GitError::new(code, message)
}

fn git_path(repo: &Repository, name: &str) -> Result<PathBuf> {
    let raw = git::text(
        &repo.path,
        &["rev-parse", "--path-format=absolute", "--git-path", name],
    )?;
    Ok(PathBuf::from(raw.trim_end_matches(['\r', '\n'])))
}

fn ensure_unlocked(repo: &Repository) -> Result<()> {
    if git_path(repo, "index.lock")?.exists() {
        return Err(error(
            "INDEX_LOCKED",
            "El índice Git está bloqueado por otro proceso.",
        ));
    }
    Ok(())
}

fn validate_pattern(pattern: &str) -> Result<String> {
    let trimmed = pattern.trim();
    if trimmed.is_empty()
        || trimmed.len() > 1024
        || trimmed.contains('\n')
        || trimmed.contains('\r')
        || trimmed.chars().any(char::is_control)
    {
        return Err(error(
            "GITIGNORE_PATTERN",
            "Indica un patrón válido de una sola línea sin caracteres de control.",
        ));
    }
    Ok(trimmed.to_string())
}

fn target_file(repo: &Repository, target: Target) -> Result<(PathBuf, String)> {
    match target {
        Target::RepoGitignore => {
            let full = changes::validated_path(repo, ".gitignore")?;
            Ok((full, ".gitignore".into()))
        }
        Target::LocalExclude => {
            let full = git_path(repo, "info/exclude")?;
            Ok((full, ".git/info/exclude".into()))
        }
    }
}

fn is_tracked(repo: &Repository, path: &str) -> Result<bool> {
    let mut cmd = process::git(&repo.path);
    cmd.args(["ls-files", "--error-unmatch", "--", path])
        .env("GIT_OPTIONAL_LOCKS", "0");
    let out = process::execute(cmd, None, Duration::from_secs(10))
        .map_err(|_| error("GIT_UNAVAILABLE", "No se pudo consultar el índice de Git."))?;
    Ok(out.success)
}

fn read_existing(path: &PathBuf) -> Result<Option<String>> {
    if !path.exists() {
        return Ok(None);
    }
    let meta = fs::symlink_metadata(path).map_err(|_| {
        error(
            "GITIGNORE_READ",
            "No se pudo inspeccionar el archivo de exclusión.",
        )
    })?;
    if meta.file_type().is_symlink() || meta.is_dir() {
        return Err(error(
            "GITIGNORE_TYPE",
            "El destino de exclusión debe ser un archivo regular.",
        ));
    }
    let content = fs::read_to_string(path).map_err(|_| {
        error(
            "GITIGNORE_READ",
            "El archivo de exclusión no es UTF-8 legible.",
        )
    })?;
    Ok(Some(content))
}

pub fn preview(
    repo: &Repository,
    path: &str,
    pattern: &str,
    target: Target,
    trusted: bool,
) -> Result<GitignorePreview> {
    if !trusted {
        return Err(error(
            "TRUST_REQUIRED",
            "Autoriza este repositorio antes de modificar reglas de exclusión.",
        ));
    }
    let _ = changes::validated_path(repo, path)?;
    let pattern = validate_pattern(pattern)?;
    let (file_path, display_target) = target_file(repo, target)?;
    let existing = read_existing(&file_path)?;
    let will_create_file = existing.is_none();
    let lines: Vec<String> = existing
        .as_deref()
        .map(|s| s.lines().map(ToString::to_string).collect())
        .unwrap_or_default();
    let already_present = lines.iter().any(|line| line.trim_end() == pattern);
    let tracked = is_tracked(repo, path)?;

    let mut preview_lines: Vec<String> = lines
        .iter()
        .rev()
        .take(4)
        .cloned()
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    if !already_present {
        preview_lines.push(format!("+ {pattern}"));
    }

    Ok(GitignorePreview {
        target,
        target_path: display_target,
        pattern,
        already_present,
        tracked,
        will_create_file,
        preview_lines,
    })
}

pub fn apply(
    repo: &Repository,
    path: &str,
    pattern: &str,
    target: Target,
    untrack_if_tracked: bool,
    trusted: bool,
) -> Result<GitignoreOutcome> {
    if !trusted {
        return Err(error(
            "TRUST_REQUIRED",
            "Autoriza este repositorio antes de modificar reglas de exclusión.",
        ));
    }
    ensure_unlocked(repo)?;
    let _ = changes::validated_path(repo, path)?;
    let pattern = validate_pattern(pattern)?;
    let (file_path, display_target) = target_file(repo, target)?;
    let existing = read_existing(&file_path)?;
    let tracked = is_tracked(repo, path)?;

    let already_present = existing
        .as_deref()
        .is_some_and(|s| s.lines().any(|line| line.trim_end() == pattern));

    let added = if !already_present {
        let content = existing.unwrap_or_default();
        let eol = if content.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        let mut next = content.clone();
        if !next.is_empty() && !next.ends_with('\n') {
            next.push_str(eol);
        }
        next.push_str(&pattern);
        next.push_str(eol);

        let parent = file_path
            .parent()
            .ok_or_else(|| error("GITIGNORE_WRITE", "Ruta sin carpeta padre."))?;
        fs::create_dir_all(parent).map_err(|_| {
            error(
                "GITIGNORE_WRITE",
                "No se pudo crear la carpeta contenedora.",
            )
        })?;
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let tmp = parent.join(format!(
            ".ravengit-gitignore-{}-{}-{suffix}.tmp",
            std::process::id(),
            NEXT_TMP.fetch_add(1, Ordering::Relaxed)
        ));
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp)
            .map_err(|_| error("GITIGNORE_WRITE", "No se pudo crear el archivo temporal."))?;
        file.write_all(next.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|_| {
                let _ = fs::remove_file(&tmp);
                error(
                    "GITIGNORE_WRITE",
                    "No se pudo escribir la regla de exclusión.",
                )
            })?;
        drop(file);
        fs::rename(&tmp, &file_path)
            .or_else(|_| {
                let _ = fs::remove_file(&file_path);
                fs::rename(&tmp, &file_path)
            })
            .map_err(|_| {
                let _ = fs::remove_file(&tmp);
                error(
                    "GITIGNORE_WRITE",
                    "No se pudo actualizar el archivo de exclusión.",
                )
            })?;
        true
    } else {
        false
    };

    let mut untrack_performed = false;
    if untrack_if_tracked && tracked {
        let mut cmd = process::git(&repo.path);
        cmd.args(["rm", "--cached", "--quiet", "--", path]);
        let out = process::execute(cmd, None, Duration::from_secs(15)).map_err(|_| {
            error(
                "GIT_RM_FAILED",
                "No se pudo quitar el archivo del seguimiento de Git.",
            )
        })?;
        if !out.success {
            return Err(error(
                "GIT_RM_FAILED",
                "Git no pudo quitar el archivo del índice. Revisa el estado del repositorio.",
            ));
        }
        untrack_performed = true;
    }

    let updated_changes = changes::read(repo, true).ok();
    let message = match (added, untrack_performed) {
        (true, true) => format!(
            "Se añadió «{pattern}» a {display_target} y se dejó de rastrear «{path}» conservando el archivo."
        ),
        (true, false) => format!("Se añadió «{pattern}» a {display_target}."),
        (false, true) => format!(
            "«{pattern}» ya estaba en {display_target}; se dejó de rastrear «{path}» conservando el archivo."
        ),
        (false, false) => format!("«{pattern}» ya existía en {display_target}."),
    };

    Ok(GitignoreOutcome {
        target_path: display_target,
        pattern,
        added,
        untrack_performed,
        changes: updated_changes,
        message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    static NEXT: AtomicU64 = AtomicU64::new(0);

    struct Fixture(Repository);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "ravengit-gitignore-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&path).unwrap();
            let repo = Repository {
                id: "test-gitignore".into(),
                path,
            };
            let f = Self(repo);
            f.git(&["init", "-b", "main"]);
            f.git(&["config", "user.name", "QA Ignore"]);
            f.git(&["config", "user.email", "qa@example.invalid"]);
            f.git(&["config", "commit.gpgsign", "false"]);
            f
        }
        fn git(&self, args: &[&str]) -> String {
            git::text(&self.0.path, args).unwrap()
        }
        fn file(&self, name: &str, content: &str) {
            let target = self.0.path.join(name);
            if let Some(p) = target.parent() {
                fs::create_dir_all(p).unwrap();
            }
            fs::write(target, content).unwrap();
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0.path);
        }
    }

    #[test]
    fn adds_to_gitignore_without_duplicates_and_supports_local_exclude() {
        let f = Fixture::new();
        f.file("debug.log", "log\n");

        let prev = preview(&f.0, "debug.log", "*.log", Target::RepoGitignore, true).unwrap();
        assert!(prev.will_create_file);
        assert!(!prev.already_present);
        assert!(!prev.tracked);

        let first = apply(
            &f.0,
            "debug.log",
            "*.log",
            Target::RepoGitignore,
            false,
            true,
        )
        .unwrap();
        assert!(first.added);
        assert_eq!(
            fs::read_to_string(f.0.path.join(".gitignore")).unwrap(),
            "*.log\n"
        );

        // No duplica la regla
        let second_prev = preview(&f.0, "debug.log", "*.log", Target::RepoGitignore, true).unwrap();
        assert!(second_prev.already_present);
        let second = apply(
            &f.0,
            "debug.log",
            "*.log",
            Target::RepoGitignore,
            false,
            true,
        )
        .unwrap();
        assert!(!second.added);
        assert_eq!(
            fs::read_to_string(f.0.path.join(".gitignore")).unwrap(),
            "*.log\n"
        );

        // Local exclude
        let local = apply(
            &f.0,
            "debug.log",
            "debug.log",
            Target::LocalExclude,
            false,
            true,
        )
        .unwrap();
        assert!(local.added);
        assert!(
            fs::read_to_string(f.0.path.join(".git/info/exclude"))
                .unwrap()
                .contains("debug.log\n")
        );
    }

    #[test]
    fn detects_tracked_file_and_can_untrack_without_deleting_from_disk() {
        let f = Fixture::new();
        f.file("config.local.json", "{}\n");
        f.git(&["add", "config.local.json"]);
        f.git(&["commit", "-m", "base"]);

        let prev = preview(
            &f.0,
            "config.local.json",
            "config.local.json",
            Target::RepoGitignore,
            true,
        )
        .unwrap();
        assert!(prev.tracked);

        let outcome = apply(
            &f.0,
            "config.local.json",
            "config.local.json",
            Target::RepoGitignore,
            true,
            true,
        )
        .unwrap();
        assert!(outcome.added);
        assert!(outcome.untrack_performed);
        assert!(f.0.path.join("config.local.json").exists());
        assert!(!is_tracked(&f.0, "config.local.json").unwrap());
    }
}
