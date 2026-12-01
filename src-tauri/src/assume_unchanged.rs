use crate::{
    changes::{self, Changes},
    git::{self, GitError, Repository, Result},
    process,
};
use serde::Serialize;
use std::{path::PathBuf, time::Duration};

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AssumeUnchangedState {
    pub trusted: bool,
    pub paths: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssumeUnchangedOutcome {
    pub state: AssumeUnchangedState,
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

fn is_tracked(repo: &Repository, path: &str) -> Result<bool> {
    let mut cmd = process::git(&repo.path);
    cmd.args(["ls-files", "--error-unmatch", "--", path])
        .env("GIT_OPTIONAL_LOCKS", "0");
    let out = process::execute(cmd, None, Duration::from_secs(10))
        .map_err(|_| error("GIT_UNAVAILABLE", "No se pudo consultar el índice de Git."))?;
    Ok(out.success)
}

pub fn list(repo: &Repository, trusted: bool) -> Result<AssumeUnchangedState> {
    if !trusted {
        return Ok(AssumeUnchangedState {
            trusted: false,
            paths: Vec::new(),
        });
    }
    let raw = git::run(&repo.path, &["ls-files", "-v", "-z"])?;
    let mut paths = Vec::new();
    for entry in raw.split(|b| *b == 0) {
        if entry.len() < 3 || entry[1] != b' ' {
            continue;
        }
        // Lowercase status byte ('h' or 's', etc.) indicates assume-unchanged in git ls-files -v
        if entry[0].is_ascii_lowercase()
            && let Ok(path) = String::from_utf8(entry[2..].to_vec())
        {
            paths.push(path);
        }
    }
    paths.sort();
    Ok(AssumeUnchangedState {
        trusted: true,
        paths,
    })
}

pub fn set(
    repo: &Repository,
    path: &str,
    ignored: bool,
    trusted: bool,
) -> Result<AssumeUnchangedOutcome> {
    if !trusted {
        return Err(error(
            "TRUST_REQUIRED",
            "Autoriza este repositorio antes de modificar el índice.",
        ));
    }
    ensure_unlocked(repo)?;
    let _ = changes::validated_path(repo, path)?;
    if !is_tracked(repo, path)? {
        return Err(error(
            "UNTRACKED_FILE",
            "Sólo los archivos ya rastreados por Git admiten --assume-unchanged. Para archivos nuevos usa .gitignore.",
        ));
    }
    let flag = if ignored {
        "--assume-unchanged"
    } else {
        "--no-assume-unchanged"
    };
    let mut cmd = process::git(&repo.path);
    cmd.args(["update-index", flag, "--", path]);
    let out = process::execute(cmd, None, Duration::from_secs(15)).map_err(|_| {
        error(
            "UPDATE_INDEX_FAILED",
            "No se pudo ejecutar git update-index.",
        )
    })?;
    if !out.success {
        return Err(error(
            "UPDATE_INDEX_FAILED",
            "Git no pudo actualizar el estado assume-unchanged del archivo.",
        ));
    }
    let state = list(repo, true)?;
    let updated_changes = changes::read(repo, true).ok();
    let message = if ignored {
        format!("«{path}» se ignorará localmente (--assume-unchanged).")
    } else {
        format!("«{path}» vuelve a rastrearse con normalidad (--no-assume-unchanged).")
    };
    Ok(AssumeUnchangedOutcome {
        state,
        changes: updated_changes,
        message,
    })
}

pub fn clear_all(repo: &Repository, trusted: bool) -> Result<AssumeUnchangedOutcome> {
    if !trusted {
        return Err(error(
            "TRUST_REQUIRED",
            "Autoriza este repositorio antes de modificar el índice.",
        ));
    }
    ensure_unlocked(repo)?;
    let current = list(repo, true)?;
    let count = current.paths.len();
    for path in &current.paths {
        let _ = changes::validated_path(repo, path)?;
        let mut cmd = process::git(&repo.path);
        cmd.args(["update-index", "--no-assume-unchanged", "--", path]);
        let out = process::execute(cmd, None, Duration::from_secs(15)).map_err(|_| {
            error(
                "UPDATE_INDEX_FAILED",
                "No se pudo restaurar el seguimiento de archivos ignorados.",
            )
        })?;
        if !out.success {
            return Err(error(
                "UPDATE_INDEX_FAILED",
                "Git no pudo quitar --assume-unchanged en todos los archivos.",
            ));
        }
    }
    let state = list(repo, true)?;
    let updated_changes = changes::read(repo, true).ok();
    let message = if count == 0 {
        "No había archivos ignorados con --assume-unchanged.".into()
    } else if count == 1 {
        "Se restauró el seguimiento normal de 1 archivo.".into()
    } else {
        format!("Se restauró el seguimiento normal de {count} archivos.")
    };
    Ok(AssumeUnchangedOutcome {
        state,
        changes: updated_changes,
        message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);

    struct Fixture(Repository);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "ravengit-assume-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&path).unwrap();
            let repo = Repository {
                id: "test-assume".into(),
                path,
            };
            let f = Self(repo);
            f.git(&["init", "-b", "main"]);
            f.git(&["config", "user.name", "QA Assume"]);
            f.git(&["config", "user.email", "qa@example.invalid"]);
            f.git(&["config", "commit.gpgsign", "false"]);
            f
        }
        fn git(&self, args: &[&str]) -> String {
            git::text(&self.0.path, args).unwrap()
        }
        fn file(&self, name: &str, content: &str) {
            fs::write(self.0.path.join(name), content).unwrap();
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0.path);
        }
    }

    #[test]
    fn marks_and_unmarks_tracked_file_as_assume_unchanged() {
        let f = Fixture::new();
        f.file("env.local", "A=1\n");
        f.git(&["add", "env.local"]);
        f.git(&["commit", "-m", "base"]);

        f.file("env.local", "A=2\n");
        let before = changes::read(&f.0, true).unwrap();
        assert_eq!(before.entries.len(), 1);

        let ignored = set(&f.0, "env.local", true, true).unwrap();
        assert_eq!(ignored.state.paths, vec!["env.local".to_string()]);
        assert!(ignored.changes.unwrap().entries.is_empty());

        let restored = set(&f.0, "env.local", false, true).unwrap();
        assert!(restored.state.paths.is_empty());
        assert_eq!(restored.changes.unwrap().entries.len(), 1);
    }

    #[test]
    fn rejects_untracked_files() {
        let f = Fixture::new();
        f.file("new.txt", "hola\n");
        let err = set(&f.0, "new.txt", true, true).unwrap_err();
        assert_eq!(err.code, "UNTRACKED_FILE");
    }
}
