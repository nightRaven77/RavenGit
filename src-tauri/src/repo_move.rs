use crate::{
    changes::{self, Changes},
    git::{self, GitError, Repository, Result},
    process,
};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathMovePreview {
    pub source: String,
    pub destination: String,
    pub is_dir: bool,
    pub tracked: bool,
    pub will_create_parents: bool,
    pub affected_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathMoveOutcome {
    pub source: String,
    pub destination: String,
    pub used_git_mv: bool,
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

fn normalize_relative(input: &str) -> Result<String> {
    let normalized = input.trim().replace('\\', "/");
    let trimmed = normalized.trim_matches('/');
    if trimmed.is_empty() {
        return Err(error("INVALID_PATH", "Indica una ruta relativa válida."));
    }
    Ok(trimmed.to_string())
}

fn count_files(path: &Path) -> Result<usize> {
    let meta =
        fs::symlink_metadata(path).map_err(|_| error("MOVE_READ", "No se pudo leer el origen."))?;
    if meta.file_type().is_symlink() {
        return Err(error(
            "UNSUPPORTED_TYPE",
            "No se mueven enlaces simbólicos desde esta acción.",
        ));
    }
    if meta.is_file() {
        return Ok(1);
    }
    if !meta.is_dir() {
        return Err(error("UNSUPPORTED_TYPE", "Tipo de elemento no compatible."));
    }
    let mut total = 0usize;
    let mut stack = vec![path.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let entries = fs::read_dir(&dir)
            .map_err(|_| error("MOVE_READ", "No se pudo leer la carpeta de origen."))?;
        for entry in entries {
            let entry = entry.map_err(|_| error("MOVE_READ", "No se pudo leer la carpeta."))?;
            let child = entry.path();
            if child.file_name().is_some_and(|n| n == ".git") {
                return Err(error("INVALID_PATH", "No se permite mover carpetas .git."));
            }
            let cm = fs::symlink_metadata(&child)
                .map_err(|_| error("MOVE_READ", "No se pudo inspeccionar un archivo."))?;
            if cm.file_type().is_symlink() {
                return Err(error(
                    "UNSUPPORTED_TYPE",
                    "La carpeta contiene enlaces simbólicos; muévela manualmente.",
                ));
            }
            if cm.is_dir() {
                stack.push(child);
            } else {
                total += 1;
            }
        }
    }
    Ok(total)
}

fn has_tracked_files(repo: &Repository, source: &str) -> Result<bool> {
    let raw = git::run(&repo.path, &["ls-files", "-z", "--", source])?;
    Ok(!raw.is_empty())
}

pub fn preview(
    repo: &Repository,
    source: &str,
    destination: &str,
    trusted: bool,
) -> Result<PathMovePreview> {
    if !trusted {
        return Err(error(
            "TRUST_REQUIRED",
            "Autoriza este repositorio antes de mover archivos o carpetas.",
        ));
    }
    let src = normalize_relative(source)?;
    let dst = normalize_relative(destination)?;
    if src == dst {
        return Err(error(
            "MOVE_SAME_PATH",
            "El destino coincide con la ubicación actual.",
        ));
    }
    let src_full = changes::validated_path(repo, &src)?;
    let dst_full = changes::validated_path(repo, &dst)?;
    if !src_full.exists() {
        return Err(error(
            "NOT_FOUND",
            "El archivo o carpeta de origen no existe en el árbol de trabajo.",
        ));
    }
    if dst_full.exists() {
        return Err(error(
            "DESTINATION_EXISTS",
            "Ya existe un archivo o carpeta en el destino indicado.",
        ));
    }
    let meta = fs::symlink_metadata(&src_full)
        .map_err(|_| error("MOVE_READ", "No se pudo leer el origen."))?;
    let is_dir = meta.is_dir();
    if is_dir && Path::new(&dst).starts_with(Path::new(&src)) {
        return Err(error(
            "MOVE_DESCENDANT",
            "No se puede mover una carpeta dentro de sí misma.",
        ));
    }
    let affected_count = count_files(&src_full)?;
    let tracked = has_tracked_files(repo, &src)?;
    let will_create_parents = dst_full.parent().is_some_and(|parent| !parent.exists());

    Ok(PathMovePreview {
        source: src,
        destination: dst,
        is_dir,
        tracked,
        will_create_parents,
        affected_count,
    })
}

pub fn execute(
    repo: &Repository,
    source: &str,
    destination: &str,
    trusted: bool,
) -> Result<PathMoveOutcome> {
    let info = preview(repo, source, destination, trusted)?;
    ensure_unlocked(repo)?;

    let src_full = changes::validated_path(repo, &info.source)?;
    let dst_full = changes::validated_path(repo, &info.destination)?;
    if let Some(parent) = dst_full.parent()
        && !parent.exists()
    {
        fs::create_dir_all(parent).map_err(|_| {
            error(
                "MOVE_FAILED",
                "No se pudieron crear las carpetas contenedoras de destino.",
            )
        })?;
    }

    let used_git_mv = if info.tracked {
        let mut cmd = process::git(&repo.path);
        cmd.args(["mv", "--", &info.source, &info.destination]);
        let out = process::execute(cmd, None, Duration::from_secs(20))
            .map_err(|_| error("MOVE_FAILED", "No se pudo ejecutar git mv."))?;
        if !out.success {
            return Err(error(
                "MOVE_FAILED",
                "Git no pudo mover la ruta indicada. Revisa si hay conflictos o submódulos.",
            ));
        }
        true
    } else {
        fs::rename(&src_full, &dst_full)
            .map_err(|_| error("MOVE_FAILED", "No se pudo mover la ruta en el disco."))?;
        false
    };

    let updated_changes = changes::read(repo, true).ok();
    let noun = if info.is_dir { "carpeta" } else { "archivo" };
    let message = format!(
        "{noun} movido de «{}» a «{}»{}.",
        info.source,
        info.destination,
        if used_git_mv { " (git mv)" } else { "" }
    );
    Ok(PathMoveOutcome {
        source: info.source,
        destination: info.destination,
        used_git_mv,
        changes: updated_changes,
        message,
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
                "ravengit-repomove-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&path).unwrap();
            let repo = Repository {
                id: "test-repomove".into(),
                path,
            };
            let f = Self(repo);
            f.git(&["init", "-b", "main"]);
            f.git(&["config", "user.name", "QA Move"]);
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
    fn moves_tracked_directory_with_git_mv_and_untracked_file_with_rename() {
        let f = Fixture::new();
        f.file("old_dir/a.txt", "uno\n");
        f.file("old_dir/b.txt", "dos\n");
        f.git(&["add", "old_dir"]);
        f.git(&["commit", "-m", "base"]);

        let dir_res = execute(&f.0, "old_dir", "src/new_dir", true).unwrap();
        assert!(dir_res.used_git_mv);
        assert!(!f.0.path.join("old_dir").exists());
        assert_eq!(
            fs::read_to_string(f.0.path.join("src/new_dir/a.txt")).unwrap(),
            "uno\n"
        );

        f.file("draft.txt", "borrador\n");
        let file_res = execute(&f.0, "draft.txt", "notes/draft.txt", true).unwrap();
        assert!(!file_res.used_git_mv);
        assert!(!f.0.path.join("draft.txt").exists());
        assert_eq!(
            fs::read_to_string(f.0.path.join("notes/draft.txt")).unwrap(),
            "borrador\n"
        );
    }

    #[test]
    fn rejects_moving_folder_into_itself_or_over_existing_destination() {
        let f = Fixture::new();
        f.file("dir/a.txt", "uno\n");
        f.file("other.txt", "dos\n");

        let self_err = preview(&f.0, "dir", "dir/sub", true).unwrap_err();
        assert_eq!(self_err.code, "MOVE_DESCENDANT");

        let exists_err = preview(&f.0, "dir/a.txt", "other.txt", true).unwrap_err();
        assert_eq!(exists_err.code, "DESTINATION_EXISTS");
    }
}
