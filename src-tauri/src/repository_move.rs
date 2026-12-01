use crate::{
    git::{GitError, Result},
    initialize,
    library::Library,
    trust,
};
use serde::Serialize;
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub token: String,
    pub source_path: String,
    pub destination_path: String,
    pub name: String,
    pub had_trust: bool,
}

pub struct Plan {
    pub review: Review,
    pub source_canonical: PathBuf,
    pub destination: PathBuf,
}

fn failure(code: &'static str, msg: impl Into<String>) -> GitError {
    GitError::new(code, msg)
}

fn plain(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    !metadata.file_type().is_symlink()
}

fn validate_source(path: &str, library: &Library, protected: &[PathBuf]) -> Result<PathBuf> {
    if !library.repositories.iter().any(|entry| entry.path == path) {
        return Err(failure(
            "MOVE_GUARD",
            "El repositorio seleccionado ya no figura en la biblioteca.",
        ));
    }
    let original = Path::new(path);
    if !original.is_absolute()
        || original
            .components()
            .any(|component| component.as_os_str() == ".git")
    {
        return Err(failure("MOVE_GUARD", "La ruta de origen no es válida."));
    }
    for ancestor in original.ancestors() {
        let metadata = fs::symlink_metadata(ancestor)
            .map_err(|_| failure("MOVE_GUARD", "No se pudo verificar la carpeta de origen."))?;
        if !plain(&metadata) {
            return Err(failure(
                "MOVE_GUARD",
                "No se mueven carpetas que atraviesen enlaces simbólicos o junctions.",
            ));
        }
    }
    let canonical = original.canonicalize().map_err(|_| {
        failure(
            "MOVE_GUARD",
            "La carpeta de origen no existe o no es accesible.",
        )
    })?;
    if canonical.parent().is_none() || !canonical.is_dir() {
        return Err(failure(
            "MOVE_GUARD",
            "La ruta de origen debe ser una carpeta.",
        ));
    }
    for protected_dir in protected {
        if let Ok(protected_canon) = protected_dir.canonicalize()
            && protected_canon.starts_with(&canonical)
        {
            return Err(failure(
                "MOVE_GUARD",
                "No se permite mover una carpeta que contiene directorios protegidos del sistema.",
            ));
        }
    }
    for entry in &library.repositories {
        if entry.path == path {
            continue;
        }
        let other = Path::new(&entry.path)
            .canonicalize()
            .unwrap_or_else(|_| PathBuf::from(&entry.path));
        if other.starts_with(&canonical) || canonical.starts_with(&other) {
            return Err(failure(
                "MOVE_GUARD",
                "Hay otros repositorios anidados respecto a esta ruta; muévela manualmente.",
            ));
        }
    }
    let git = canonical.join(".git");
    if !git.is_dir()
        || !git.join("HEAD").is_file()
        || !plain(
            &fs::symlink_metadata(&git)
                .map_err(|_| failure("MOVE_GUARD", "No se pudo comprobar .git."))?,
        )
    {
        return Err(failure(
            "MOVE_GUARD",
            "Sólo se mueven repositorios completos con directorio .git estándar.",
        ));
    }
    if git.join("index.lock").exists() {
        return Err(failure(
            "INDEX_LOCKED",
            "Hay un bloqueo index.lock en el repositorio. Espera a que termine Git.",
        ));
    }
    let worktrees_dir = git.join("worktrees");
    if worktrees_dir.exists()
        && fs::read_dir(&worktrees_dir)
            .map_err(|_| failure("MOVE_GUARD", "No se pudo comprobar worktrees."))?
            .next()
            .is_some()
    {
        return Err(failure(
            "MOVE_WORKTREES",
            "El repositorio tiene worktrees vinculados. Elimínalos o muévelo manualmente para no romper sus rutas.",
        ));
    }
    Ok(canonical)
}

pub fn preview(
    source_path: &str,
    destination_parent: &Path,
    new_name: &str,
    library: &Library,
    protected: &[PathBuf],
    trust_dir: &Path,
    token: String,
) -> Result<Plan> {
    let source_canonical = validate_source(source_path, library, protected)?;
    if !initialize::folder_name(new_name) {
        return Err(failure(
            "MOVE_NAME",
            "Usa un nombre de carpeta válido de hasta 100 caracteres, sin rutas ni caracteres reservados.",
        ));
    }
    let parent = initialize::parent_path(destination_parent)?;
    let destination = parent.join(new_name);
    if destination == source_canonical {
        return Err(failure(
            "MOVE_SAME",
            "El destino coincide exactamente con la ubicación actual.",
        ));
    }
    if destination.starts_with(&source_canonical) {
        return Err(failure(
            "MOVE_DESCENDANT",
            "No puedes mover el repositorio dentro de sí mismo.",
        ));
    }
    if fs::symlink_metadata(&destination).is_ok() {
        return Err(failure(
            "MOVE_EXISTS",
            "Ya existe una carpeta o archivo en esa ubicación de destino.",
        ));
    }
    let had_trust = trust::contains(trust_dir, &source_canonical).unwrap_or(false);
    Ok(Plan {
        review: Review {
            token,
            source_path: source_path.to_string(),
            destination_path: destination.to_string_lossy().into_owned(),
            name: new_name.to_string(),
            had_trust,
        },
        source_canonical,
        destination,
    })
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if file_type.is_symlink() {
            return Err(std::io::Error::new(
                ErrorKind::Unsupported,
                "symlink unsupported during cross-volume copy",
            ));
        } else if file_type.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else {
            fs::copy(&from, &to)?;
            let meta = fs::metadata(&from)?;
            let _ = fs::set_permissions(&to, meta.permissions());
        }
    }
    Ok(())
}

pub fn move_directory(source: &Path, destination: &Path) -> Result<()> {
    match fs::rename(source, destination) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == ErrorKind::CrossesDevices => {
            if let Err(copy_err) = copy_dir_recursive(source, destination) {
                let _ = fs::remove_dir_all(destination);
                return Err(failure(
                    "MOVE_COPY_FAILED",
                    format!(
                        "No se pudo copiar la carpeta al otro volumen ({copy_err}). La carpeta original se conserva intacta."
                    ),
                ));
            }
            if !destination.join(".git/HEAD").is_file() {
                let _ = fs::remove_dir_all(destination);
                return Err(failure(
                    "MOVE_VERIFY_FAILED",
                    "No se pudo verificar la copia en el nuevo volumen. La carpeta original se conserva intacta.",
                ));
            }
            fs::remove_dir_all(source).map_err(|_| {
                failure(
                    "MOVE_CLEANUP_FAILED",
                    "La carpeta se copió al destino, pero no se pudo eliminar completamente la carpeta original.",
                )
            })?;
            Ok(())
        }
        Err(_) => Err(failure(
            "MOVE_FAILED",
            "No se pudo mover la carpeta del repositorio. Comprueba permisos o archivos abiertos.",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::{Entry, Preferences};
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "ravengit-repo-move-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn previews_and_moves_repository_preserving_git_and_rejecting_conflicts() {
        let f = Fixture::new();
        let parent_a = f.0.join("a");
        let parent_b = f.0.join("b");
        fs::create_dir_all(&parent_a).unwrap();
        fs::create_dir_all(&parent_b).unwrap();
        let created = initialize::create(&parent_a, "proyecto", "main").unwrap();
        let source = PathBuf::from(&created.path);
        fs::write(source.join("archivo.txt"), "contenido\n").unwrap();

        let library = Library {
            version: 2,
            repositories: vec![Entry {
                path: created.path.clone(),
                name: "proyecto".into(),
                pinned: true,
                last_opened: 1,
                preferences: Preferences::default(),
                collection_id: None,
            }],
            collections: vec![],
        };
        let trust_dir = f.0.join("trust");
        trust::set(&trust_dir, &source, true).unwrap();

        let plan = preview(
            &created.path,
            &parent_b,
            "proyecto-movido",
            &library,
            &[],
            &trust_dir,
            "tok-1".into(),
        )
        .unwrap();
        assert!(plan.review.had_trust);
        move_directory(&plan.source_canonical, &plan.destination).unwrap();
        assert!(!source.exists());
        assert!(plan.destination.join(".git/HEAD").is_file());
        assert_eq!(
            fs::read_to_string(plan.destination.join("archivo.txt")).unwrap(),
            "contenido\n"
        );

        // Existing destination is rejected
        let existing_dst = parent_a.join("ocupado");
        fs::create_dir_all(&existing_dst).unwrap();
        let err = preview(
            &plan.destination.to_string_lossy(),
            &parent_a,
            "ocupado",
            &Library {
                repositories: vec![Entry {
                    path: plan.destination.to_string_lossy().into_owned(),
                    name: "proyecto-movido".into(),
                    pinned: true,
                    last_opened: 1,
                    preferences: Preferences::default(),
                    collection_id: None,
                }],
                ..library
            },
            &[],
            &trust_dir,
            "tok-2".into(),
        )
        .err()
        .unwrap();
        assert_eq!(err.code, "MOVE_EXISTS");
    }
}
