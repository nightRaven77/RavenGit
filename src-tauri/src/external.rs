//! Safe detection and launching of external editors, terminals, and file explorers.
//! Uses explicit argument lists without shell interpolation.
use crate::{
    git::{self, GitError, Repository, Result},
    settings::ExternalPreferences,
};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ExternalKind {
    Editor,
    Terminal,
    Explorer,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalApp {
    pub id: String,
    pub name: String,
    pub kind: ExternalKind,
    pub command: String,
    pub custom: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalAppsState {
    pub editors: Vec<ExternalApp>,
    pub terminals: Vec<ExternalApp>,
    pub explorer: ExternalApp,
    pub preferences: ExternalPreferences,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenExternalOutcome {
    pub app_id: String,
    pub app_name: String,
    pub kind: ExternalKind,
    pub message: String,
}

fn find_in_path(bins: &[&str]) -> Option<PathBuf> {
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|raw| std::env::split_paths(&raw).collect())
        .unwrap_or_default();

    #[cfg(unix)]
    {
        for extra in ["/opt/homebrew/bin", "/usr/local/bin"] {
            let candidate = PathBuf::from(extra);
            if !dirs.contains(&candidate) {
                dirs.push(candidate);
            }
        }
        if let Some(home) = std::env::var_os("HOME") {
            let local_bin = PathBuf::from(home).join(".local/bin");
            if !dirs.contains(&local_bin) {
                dirs.push(local_bin);
            }
        }
    }

    for bin in bins {
        for dir in &dirs {
            let candidate = dir.join(bin);
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

#[cfg(target_os = "macos")]
fn find_macos_app(bundles: &[&str]) -> Option<PathBuf> {
    let mut roots = vec![
        PathBuf::from("/Applications"),
        PathBuf::from("/System/Applications"),
        PathBuf::from("/System/Applications/Utilities"),
    ];
    if let Some(home) = std::env::var_os("HOME") {
        roots.insert(1, PathBuf::from(home).join("Applications"));
    }
    for bundle in bundles {
        for root in &roots {
            let candidate = root.join(bundle);
            if candidate.is_dir() {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn detect_platform_editors() -> Vec<ExternalApp> {
    const CATALOG: [(&str, &str, &[&str], &[&str]); 17] = [
        (
            "antigravity",
            "Antigravity IDE",
            &["Antigravity.app", "Antigravity IDE.app"],
            &["antigravity"],
        ),
        (
            "vscode",
            "Visual Studio Code",
            &["Visual Studio Code.app"],
            &["code"],
        ),
        (
            "vscode-insiders",
            "VS Code Insiders",
            &["Visual Studio Code - Insiders.app"],
            &["code-insiders"],
        ),
        ("cursor", "Cursor", &["Cursor.app"], &["cursor"]),
        ("windsurf", "Windsurf", &["Windsurf.app"], &["windsurf"]),
        ("zed", "Zed", &["Zed.app"], &["zed"]),
        ("vscodium", "VSCodium", &["VSCodium.app"], &["codium"]),
        ("sublime", "Sublime Text", &["Sublime Text.app"], &["subl"]),
        (
            "intellij",
            "IntelliJ IDEA",
            &[
                "IntelliJ IDEA.app",
                "IntelliJ IDEA CE.app",
                "IntelliJ IDEA Ultimate.app",
            ],
            &["idea"],
        ),
        ("webstorm", "WebStorm", &["WebStorm.app"], &["webstorm"]),
        (
            "pycharm",
            "PyCharm",
            &["PyCharm.app", "PyCharm CE.app"],
            &["pycharm"],
        ),
        ("rustrover", "RustRover", &["RustRover.app"], &["rustrover"]),
        ("fleet", "JetBrains Fleet", &["Fleet.app"], &["fleet"]),
        ("xcode", "Xcode", &["Xcode.app"], &[]),
        ("nova", "Nova", &["Nova.app"], &[]),
        ("neovide", "Neovide", &["Neovide.app"], &["neovide"]),
        ("macvim", "MacVim", &["MacVim.app"], &["mvim"]),
    ];

    CATALOG
        .iter()
        .filter_map(|(id, name, bundles, cli)| {
            let found = find_macos_app(bundles).or_else(|| find_in_path(cli))?;
            Some(ExternalApp {
                id: (*id).into(),
                name: (*name).into(),
                kind: ExternalKind::Editor,
                command: found.to_string_lossy().into_owned(),
                custom: false,
            })
        })
        .collect()
}

#[cfg(target_os = "macos")]
fn detect_platform_terminals() -> Vec<ExternalApp> {
    const CATALOG: [(&str, &str, &[&str]); 8] = [
        ("terminal", "Terminal", &["Terminal.app"]),
        ("iterm2", "iTerm2", &["iTerm.app"]),
        ("warp", "Warp", &["Warp.app"]),
        ("ghostty", "Ghostty", &["Ghostty.app"]),
        ("wezterm", "WezTerm", &["WezTerm.app"]),
        ("kitty", "kitty", &["kitty.app"]),
        ("alacritty", "Alacritty", &["Alacritty.app"]),
        ("hyper", "Hyper", &["Hyper.app"]),
    ];

    let mut terminals: Vec<ExternalApp> = CATALOG
        .iter()
        .filter_map(|(id, name, bundles)| {
            let found = find_macos_app(bundles)?;
            Some(ExternalApp {
                id: (*id).into(),
                name: (*name).into(),
                kind: ExternalKind::Terminal,
                command: found.to_string_lossy().into_owned(),
                custom: false,
            })
        })
        .collect();

    if !terminals.iter().any(|item| item.id == "terminal") {
        terminals.insert(
            0,
            ExternalApp {
                id: "terminal".into(),
                name: "Terminal".into(),
                kind: ExternalKind::Terminal,
                command: "Terminal".into(),
                custom: false,
            },
        );
    }
    terminals
}

#[cfg(target_os = "macos")]
fn platform_explorer() -> ExternalApp {
    ExternalApp {
        id: "finder".into(),
        name: "Finder".into(),
        kind: ExternalKind::Explorer,
        command: "open".into(),
        custom: false,
    }
}

#[cfg(target_os = "windows")]
fn find_windows_app(relative_paths: &[&str], path_bins: &[&str]) -> Option<PathBuf> {
    let mut roots = Vec::new();
    for env_key in ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(value) = std::env::var_os(env_key) {
            roots.push(PathBuf::from(value));
        }
    }
    for rel in relative_paths {
        for root in &roots {
            let candidate = root.join(rel);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    find_in_path(path_bins)
}

#[cfg(target_os = "windows")]
fn detect_platform_editors() -> Vec<ExternalApp> {
    const CATALOG: [(&str, &str, &[&str], &[&str]); 14] = [
        (
            "antigravity",
            "Antigravity IDE",
            &[
                r"Programs\Antigravity\Antigravity.exe",
                r"Programs\Antigravity IDE\Antigravity IDE.exe",
            ],
            &["antigravity.cmd", "antigravity.exe"],
        ),
        (
            "vscode",
            "Visual Studio Code",
            &[
                r"Programs\Microsoft VS Code\Code.exe",
                r"Microsoft VS Code\Code.exe",
            ],
            &["code.cmd", "code.exe"],
        ),
        (
            "vscode-insiders",
            "VS Code Insiders",
            &[
                r"Programs\Microsoft VS Code Insiders\Code - Insiders.exe",
                r"Microsoft VS Code Insiders\Code - Insiders.exe",
            ],
            &["code-insiders.cmd", "code-insiders.exe"],
        ),
        (
            "cursor",
            "Cursor",
            &[r"Programs\cursor\Cursor.exe", r"Programs\Cursor\Cursor.exe"],
            &["cursor.cmd", "cursor.exe"],
        ),
        (
            "windsurf",
            "Windsurf",
            &[r"Programs\Windsurf\Windsurf.exe"],
            &["windsurf.cmd", "windsurf.exe"],
        ),
        ("zed", "Zed", &[r"Programs\Zed\Zed.exe"], &["zed.exe"]),
        (
            "vscodium",
            "VSCodium",
            &[r"Programs\VSCodium\VSCodium.exe", r"VSCodium\VSCodium.exe"],
            &["codium.cmd", "codium.exe"],
        ),
        (
            "sublime",
            "Sublime Text",
            &[r"Sublime Text\sublime_text.exe"],
            &["subl.exe"],
        ),
        (
            "notepadpp",
            "Notepad++",
            &[r"Notepad++\notepad++.exe"],
            &["notepad++.exe"],
        ),
        (
            "intellij",
            "IntelliJ IDEA",
            &[],
            &["idea64.exe", "idea.bat"],
        ),
        (
            "webstorm",
            "WebStorm",
            &[],
            &["webstorm64.exe", "webstorm.bat"],
        ),
        ("pycharm", "PyCharm", &[], &["pycharm64.exe", "pycharm.bat"]),
        (
            "rustrover",
            "RustRover",
            &[],
            &["rustrover64.exe", "rustrover.bat"],
        ),
        ("neovide", "Neovide", &[], &["neovide.exe"]),
    ];

    CATALOG
        .iter()
        .filter_map(|(id, name, rels, bins)| {
            let found = find_windows_app(rels, bins)?;
            Some(ExternalApp {
                id: (*id).into(),
                name: (*name).into(),
                kind: ExternalKind::Editor,
                command: found.to_string_lossy().into_owned(),
                custom: false,
            })
        })
        .collect()
}

#[cfg(target_os = "windows")]
fn detect_platform_terminals() -> Vec<ExternalApp> {
    let mut terminals = Vec::new();
    if let Some(wt) = find_windows_app(&[r"Microsoft\WindowsApps\wt.exe"], &["wt.exe"]) {
        terminals.push(ExternalApp {
            id: "windows-terminal".into(),
            name: "Windows Terminal".into(),
            kind: ExternalKind::Terminal,
            command: wt.to_string_lossy().into_owned(),
            custom: false,
        });
    }
    if let Some(pwsh) = find_windows_app(&[r"PowerShell\7\pwsh.exe"], &["pwsh.exe"]) {
        terminals.push(ExternalApp {
            id: "pwsh".into(),
            name: "PowerShell 7".into(),
            kind: ExternalKind::Terminal,
            command: pwsh.to_string_lossy().into_owned(),
            custom: false,
        });
    }
    terminals.push(ExternalApp {
        id: "powershell".into(),
        name: "Windows PowerShell".into(),
        kind: ExternalKind::Terminal,
        command: find_in_path(&["powershell.exe"])
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_else(|| "powershell.exe".into()),
        custom: false,
    });
    if let Some(git_bash) = find_windows_app(&[r"Git\git-bash.exe"], &["git-bash.exe"]) {
        terminals.push(ExternalApp {
            id: "git-bash".into(),
            name: "Git Bash".into(),
            kind: ExternalKind::Terminal,
            command: git_bash.to_string_lossy().into_owned(),
            custom: false,
        });
    }
    terminals.push(ExternalApp {
        id: "cmd".into(),
        name: "Símbolo del sistema (CMD)".into(),
        kind: ExternalKind::Terminal,
        command: "cmd.exe".into(),
        custom: false,
    });
    terminals
}

#[cfg(target_os = "windows")]
fn platform_explorer() -> ExternalApp {
    ExternalApp {
        id: "explorer".into(),
        name: "Explorador de archivos".into(),
        kind: ExternalKind::Explorer,
        command: "explorer.exe".into(),
        custom: false,
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn detect_platform_editors() -> Vec<ExternalApp> {
    const CATALOG: [(&str, &str, &[&str]); 15] = [
        ("antigravity", "Antigravity IDE", &["antigravity"]),
        ("vscode", "Visual Studio Code", &["code"]),
        ("vscode-insiders", "VS Code Insiders", &["code-insiders"]),
        ("cursor", "Cursor", &["cursor"]),
        ("windsurf", "Windsurf", &["windsurf"]),
        ("zed", "Zed", &["zed", "zeditor"]),
        ("vscodium", "VSCodium", &["codium"]),
        ("sublime", "Sublime Text", &["subl"]),
        ("intellij", "IntelliJ IDEA", &["idea"]),
        ("webstorm", "WebStorm", &["webstorm"]),
        ("pycharm", "PyCharm", &["pycharm"]),
        ("rustrover", "RustRover", &["rustrover"]),
        ("fleet", "JetBrains Fleet", &["fleet"]),
        ("neovide", "Neovide", &["neovide"]),
        ("kate", "Kate", &["kate"]),
    ];

    CATALOG
        .iter()
        .filter_map(|(id, name, bins)| {
            let found = find_in_path(bins)?;
            Some(ExternalApp {
                id: (*id).into(),
                name: (*name).into(),
                kind: ExternalKind::Editor,
                command: found.to_string_lossy().into_owned(),
                custom: false,
            })
        })
        .collect()
}

#[cfg(all(unix, not(target_os = "macos")))]
fn detect_platform_terminals() -> Vec<ExternalApp> {
    const CATALOG: [(&str, &str, &[&str]); 8] = [
        ("ghostty", "Ghostty", &["ghostty"]),
        ("kitty", "kitty", &["kitty"]),
        ("alacritty", "Alacritty", &["alacritty"]),
        ("wezterm", "WezTerm", &["wezterm"]),
        ("konsole", "Konsole", &["konsole"]),
        ("gnome-terminal", "GNOME Terminal", &["gnome-terminal"]),
        ("xfce4-terminal", "XFCE Terminal", &["xfce4-terminal"]),
        (
            "x-terminal-emulator",
            "Terminal del sistema",
            &["x-terminal-emulator"],
        ),
    ];

    CATALOG
        .iter()
        .filter_map(|(id, name, bins)| {
            let found = find_in_path(bins)?;
            Some(ExternalApp {
                id: (*id).into(),
                name: (*name).into(),
                kind: ExternalKind::Terminal,
                command: found.to_string_lossy().into_owned(),
                custom: false,
            })
        })
        .collect()
}

#[cfg(all(unix, not(target_os = "macos")))]
fn platform_explorer() -> ExternalApp {
    ExternalApp {
        id: "files".into(),
        name: "Gestor de archivos".into(),
        kind: ExternalKind::Explorer,
        command: "xdg-open".into(),
        custom: false,
    }
}

fn custom_editor_name(path: &Path, saved_name: Option<&str>) -> String {
    if let Some(name) = saved_name.map(str::trim).filter(|s| !s.is_empty()) {
        return name.to_string();
    }
    path.file_stem()
        .or_else(|| path.file_name())
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Editor personalizado".into())
}

pub fn detect_apps(preferences: &ExternalPreferences) -> ExternalAppsState {
    let mut editors = detect_platform_editors();
    if let Some(custom_path) = preferences.custom_editor_path.as_deref() {
        let path = Path::new(custom_path);
        if path.exists() {
            editors.push(ExternalApp {
                id: "custom".into(),
                name: custom_editor_name(path, preferences.custom_editor_name.as_deref()),
                kind: ExternalKind::Editor,
                command: custom_path.to_string(),
                custom: true,
            });
        }
    }

    ExternalAppsState {
        editors,
        terminals: detect_platform_terminals(),
        explorer: platform_explorer(),
        preferences: preferences.clone(),
    }
}

pub fn resolve_target(
    state: &ExternalAppsState,
    kind: ExternalKind,
    app_id: Option<&str>,
) -> Result<ExternalApp> {
    match kind {
        ExternalKind::Explorer => Ok(state.explorer.clone()),
        ExternalKind::Editor => {
            if let Some(id) = app_id {
                state
                    .editors
                    .iter()
                    .find(|item| item.id == id)
                    .cloned()
                    .ok_or_else(|| {
                        GitError::new(
                            "EXTERNAL_NOT_FOUND",
                            "El editor seleccionado ya no está disponible.",
                        )
                    })
            } else {
                state
                    .preferences
                    .preferred_editor_id
                    .as_deref()
                    .and_then(|pref| state.editors.iter().find(|item| item.id == pref))
                    .or_else(|| state.editors.first())
                    .cloned()
                    .ok_or_else(|| {
                        GitError::new(
                            "EXTERNAL_NOT_FOUND",
                            "No se detectó ningún editor instalado. Usa «Elegir otro editor…» para seleccionar uno.",
                        )
                    })
            }
        }
        ExternalKind::Terminal => {
            if let Some(id) = app_id {
                state
                    .terminals
                    .iter()
                    .find(|item| item.id == id)
                    .cloned()
                    .ok_or_else(|| {
                        GitError::new(
                            "EXTERNAL_NOT_FOUND",
                            "La terminal seleccionada ya no está disponible.",
                        )
                    })
            } else {
                state
                    .preferences
                    .preferred_terminal_id
                    .as_deref()
                    .and_then(|pref| state.terminals.iter().find(|item| item.id == pref))
                    .or_else(|| state.terminals.first())
                    .cloned()
                    .ok_or_else(|| {
                        GitError::new(
                            "EXTERNAL_NOT_FOUND",
                            "No se detectó ninguna terminal compatible en este sistema.",
                        )
                    })
            }
        }
    }
}

fn clean_existing_path(path: &Path, require_dir: bool) -> Result<PathBuf> {
    let canonical = path.canonicalize().map_err(|_| {
        GitError::new(
            "PATH_INVALID",
            if require_dir {
                "La carpeta del repositorio ya no existe o no es accesible."
            } else {
                "El archivo ya no existe en el árbol de trabajo."
            },
        )
    })?;
    if require_dir && !canonical.is_dir() {
        return Err(GitError::new(
            "PATH_INVALID",
            "La ruta del repositorio no es una carpeta válida.",
        ));
    }
    #[cfg(windows)]
    {
        let text = canonical.to_string_lossy();
        if let Some(stripped) = text.strip_prefix(r"\\?\")
            && !stripped.starts_with(r"UNC\")
        {
            return Ok(PathBuf::from(stripped));
        }
    }
    Ok(canonical)
}

fn clean_repo_path(path: &Path) -> Result<PathBuf> {
    clean_existing_path(path, true)
}

fn clean_entry_path(path: &Path) -> Result<PathBuf> {
    clean_existing_path(path, false)
}

fn prefixed_path_arg(prefix: &str, path: &Path) -> std::ffi::OsString {
    let mut arg = std::ffi::OsString::from(prefix);
    arg.push(path.as_os_str());
    arg
}

fn encode_uri_path(path: &Path) -> String {
    let mut out = String::new();
    for byte in path.to_string_lossy().as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~' | b'/') {
            out.push(*byte as char);
        } else {
            use std::fmt::Write;
            let _ = write!(&mut out, "%{byte:02X}");
        }
    }
    out
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LaunchStyle {
    PassPath,
    FlagAndPath(&'static [&'static str]),
    PrefixedPath(&'static str),
    UriPath(&'static str),
    CurrentDir(&'static [&'static str]),
}

fn launch_style_for(target: &ExternalApp) -> LaunchStyle {
    match target.kind {
        ExternalKind::Explorer | ExternalKind::Editor => LaunchStyle::PassPath,
        ExternalKind::Terminal => match target.id.as_str() {
            "wezterm" => LaunchStyle::FlagAndPath(&["start", "--cwd"]),
            "kitty" => LaunchStyle::FlagAndPath(&["--directory"]),
            "alacritty" | "gnome-terminal" | "xfce4-terminal" => {
                LaunchStyle::FlagAndPath(&["--working-directory"])
            }
            "konsole" => LaunchStyle::FlagAndPath(&["--workdir"]),
            "hyper" => LaunchStyle::FlagAndPath(&[]),
            "windows-terminal" => LaunchStyle::FlagAndPath(&["-d"]),
            "ghostty" => LaunchStyle::PrefixedPath("--working-directory="),
            "git-bash" => LaunchStyle::PrefixedPath("--cd="),
            "warp" => LaunchStyle::UriPath("warp://action/new_window?path="),
            "pwsh" | "powershell" => LaunchStyle::CurrentDir(&["-NoExit"]),
            "cmd" => LaunchStyle::CurrentDir(&["/K"]),
            "terminal" | "iterm2" => LaunchStyle::PassPath,
            _ => LaunchStyle::CurrentDir(&[]),
        },
    }
}

fn build_styled_command(
    repo_path: &Path,
    command: &str,
    style: LaunchStyle,
    macos_bundle: bool,
    set_cwd: bool,
) -> Command {
    let mut cmd = if macos_bundle {
        let mut cmd = Command::new("open");
        match style {
            LaunchStyle::PassPath => {
                cmd.arg("-a").arg(command).arg(repo_path);
            }
            LaunchStyle::FlagAndPath(flags) => {
                cmd.arg("-n").arg("-a").arg(command).arg("--args");
                for flag in flags {
                    cmd.arg(flag);
                }
                cmd.arg(repo_path);
            }
            LaunchStyle::PrefixedPath(prefix) => {
                cmd.arg("-n")
                    .arg("-a")
                    .arg(command)
                    .arg("--args")
                    .arg(prefixed_path_arg(prefix, repo_path));
            }
            LaunchStyle::UriPath(prefix) => {
                cmd.arg("-a")
                    .arg(command)
                    .arg(format!("{prefix}{}", encode_uri_path(repo_path)));
            }
            LaunchStyle::CurrentDir(flags) => {
                if !flags.is_empty() {
                    cmd.arg("-n").arg("-a").arg(command).arg("--args");
                    for flag in flags {
                        cmd.arg(flag);
                    }
                } else {
                    cmd.arg("-a").arg(command);
                }
            }
        }
        cmd
    } else {
        let mut cmd = Command::new(command);
        match style {
            LaunchStyle::PassPath => {
                cmd.arg(repo_path);
            }
            LaunchStyle::FlagAndPath(flags) => {
                for flag in flags {
                    cmd.arg(flag);
                }
                cmd.arg(repo_path);
            }
            LaunchStyle::PrefixedPath(prefix) => {
                cmd.arg(prefixed_path_arg(prefix, repo_path));
            }
            LaunchStyle::UriPath(prefix) => {
                cmd.arg(format!("{prefix}{}", encode_uri_path(repo_path)));
            }
            LaunchStyle::CurrentDir(flags) => {
                for flag in flags {
                    cmd.arg(flag);
                }
            }
        }
        cmd
    };

    if set_cwd {
        cmd.current_dir(repo_path);
    }
    cmd
}

fn build_command(repo_path: &Path, target: &ExternalApp) -> Command {
    let style = launch_style_for(target);
    let macos_bundle = cfg!(target_os = "macos")
        && target.kind != ExternalKind::Explorer
        && (target.command.ends_with(".app")
            || (target.kind == ExternalKind::Terminal && target.command == "Terminal"));
    let set_cwd = target.kind == ExternalKind::Terminal;
    let command = if cfg!(target_os = "macos") && target.kind == ExternalKind::Explorer {
        "open"
    } else {
        target.command.as_str()
    };

    #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
    let mut cmd = build_styled_command(repo_path, command, style, macos_bundle, set_cwd);

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        if target.kind == ExternalKind::Terminal && matches!(style, LaunchStyle::CurrentDir(_)) {
            cmd.creation_flags(CREATE_NEW_CONSOLE);
        } else if target.kind == ExternalKind::Editor {
            let lower = target.command.to_ascii_lowercase();
            if lower.ends_with(".cmd") || lower.ends_with(".bat") {
                cmd.creation_flags(CREATE_NO_WINDOW);
            }
        }
    }

    cmd
}

fn build_file_command(file_path: &Path, target: &ExternalApp) -> Command {
    match target.kind {
        ExternalKind::Explorer => {
            #[cfg(target_os = "macos")]
            {
                let mut cmd = Command::new("open");
                cmd.arg("-R").arg(file_path);
                cmd
            }
            #[cfg(target_os = "windows")]
            {
                let mut cmd = Command::new(&target.command);
                cmd.arg(format!("/select,{}", file_path.to_string_lossy()));
                cmd
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                let mut cmd = Command::new(&target.command);
                cmd.arg(file_path.parent().unwrap_or(file_path));
                cmd
            }
        }
        ExternalKind::Editor | ExternalKind::Terminal => build_command(file_path, target),
    }
}

fn spawn_external_target(
    command: &mut Command,
    target: &ExternalApp,
    failure_message: String,
) -> Result<OpenExternalOutcome> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    command
        .spawn()
        .map_err(|_| git::GitError::new("EXTERNAL_LAUNCH_FAILED", failure_message))?;

    Ok(OpenExternalOutcome {
        app_id: target.id.clone(),
        app_name: target.name.clone(),
        kind: target.kind,
        message: format!("Abierto en {}", target.name),
    })
}

pub fn open_path(
    path: &Path,
    kind: ExternalKind,
    app_id: Option<&str>,
    preferences: &ExternalPreferences,
) -> Result<OpenExternalOutcome> {
    let repo_path = clean_repo_path(path)?;
    let state = detect_apps(preferences);
    let target = resolve_target(&state, kind, app_id)?;

    let mut command = build_command(&repo_path, &target);
    spawn_external_target(
        &mut command,
        &target,
        format!("No se pudo abrir {} para este repositorio.", target.name),
    )
}

pub fn open_in(
    repo: &Repository,
    kind: ExternalKind,
    app_id: Option<&str>,
    preferences: &ExternalPreferences,
) -> Result<OpenExternalOutcome> {
    open_path(&repo.path, kind, app_id, preferences)
}

/// Opens a repository file in an external editor or reveals it in the system file explorer.
pub fn open_file_in(
    repo: &Repository,
    relative_path: &str,
    kind: ExternalKind,
    app_id: Option<&str>,
    preferences: &ExternalPreferences,
) -> Result<OpenExternalOutcome> {
    if kind == ExternalKind::Terminal {
        return Err(GitError::new(
            "INVALID_KIND",
            "Solo se puede abrir un archivo en un editor o mostrarlo en el explorador.",
        ));
    }
    let full = crate::changes::validated_path(repo, relative_path)?;
    if std::fs::symlink_metadata(&full).is_err() {
        return Err(GitError::new(
            "PATH_INVALID",
            "El archivo ya no existe en el árbol de trabajo.",
        ));
    }
    let file_path = clean_entry_path(&full)?;
    let state = detect_apps(preferences);
    let target = resolve_target(&state, kind, app_id)?;

    let mut command = build_file_command(&file_path, &target);
    spawn_external_target(
        &mut command,
        &target,
        format!("No se pudo abrir «{relative_path}» en {}.", target.name),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        sync::atomic::{AtomicU64, Ordering},
    };
    static NEXT: AtomicU64 = AtomicU64::new(0);

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "ravengit-external-{}-{}",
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
    fn detect_apps_always_provides_explorer_and_validates_custom_editor() {
        let fixture = Fixture::new();
        let state_none = detect_apps(&ExternalPreferences::default());
        assert_eq!(state_none.explorer.kind, ExternalKind::Explorer);
        assert!(!state_none.explorer.command.is_empty());
        assert!(!state_none.editors.iter().any(|app| app.id == "custom"));

        let missing_custom = ExternalPreferences {
            custom_editor_path: Some(fixture.0.join("Missing.app").to_string_lossy().into()),
            custom_editor_name: Some("Missing".into()),
            ..ExternalPreferences::default()
        };
        assert!(
            !detect_apps(&missing_custom)
                .editors
                .iter()
                .any(|app| app.id == "custom")
        );

        let custom_dir = fixture.0.join("MiEditor.app");
        fs::create_dir_all(&custom_dir).unwrap();
        let valid_custom = ExternalPreferences {
            custom_editor_path: Some(custom_dir.to_string_lossy().into()),
            custom_editor_name: None,
            ..ExternalPreferences::default()
        };
        let detected = detect_apps(&valid_custom);
        let custom = detected
            .editors
            .iter()
            .find(|app| app.id == "custom")
            .unwrap();
        assert!(custom.custom);
        assert_eq!(custom.name, "MiEditor");
    }

    #[test]
    fn resolve_target_respects_precedence_and_rejects_unknown_ids() {
        let state = ExternalAppsState {
            editors: vec![
                ExternalApp {
                    id: "antigravity".into(),
                    name: "Antigravity IDE".into(),
                    kind: ExternalKind::Editor,
                    command: "/Applications/Antigravity.app".into(),
                    custom: false,
                },
                ExternalApp {
                    id: "vscode".into(),
                    name: "Visual Studio Code".into(),
                    kind: ExternalKind::Editor,
                    command: "/Applications/Visual Studio Code.app".into(),
                    custom: false,
                },
            ],
            terminals: vec![
                ExternalApp {
                    id: "terminal".into(),
                    name: "Terminal".into(),
                    kind: ExternalKind::Terminal,
                    command: "Terminal".into(),
                    custom: false,
                },
                ExternalApp {
                    id: "iterm2".into(),
                    name: "iTerm2".into(),
                    kind: ExternalKind::Terminal,
                    command: "/Applications/iTerm.app".into(),
                    custom: false,
                },
            ],
            explorer: ExternalApp {
                id: "finder".into(),
                name: "Finder".into(),
                kind: ExternalKind::Explorer,
                command: "open".into(),
                custom: false,
            },
            preferences: ExternalPreferences {
                preferred_editor_id: Some("vscode".into()),
                preferred_terminal_id: Some("iterm2".into()),
                ..ExternalPreferences::default()
            },
        };

        assert_eq!(
            resolve_target(&state, ExternalKind::Editor, None)
                .unwrap()
                .id,
            "vscode"
        );
        assert_eq!(
            resolve_target(&state, ExternalKind::Editor, Some("antigravity"))
                .unwrap()
                .id,
            "antigravity"
        );
        assert_eq!(
            resolve_target(&state, ExternalKind::Terminal, None)
                .unwrap()
                .id,
            "iterm2"
        );
        assert_eq!(
            resolve_target(&state, ExternalKind::Explorer, None)
                .unwrap()
                .id,
            "finder"
        );
        assert_eq!(
            resolve_target(&state, ExternalKind::Editor, Some("nonexistent"))
                .unwrap_err()
                .code,
            "EXTERNAL_NOT_FOUND"
        );
    }

    #[test]
    fn open_in_rejects_missing_repository_directory_before_spawning() {
        let fixture = Fixture::new();
        let missing_repo = Repository {
            id: "missing".into(),
            path: fixture.0.join("deleted-repo"),
        };
        let err = open_in(
            &missing_repo,
            ExternalKind::Explorer,
            None,
            &ExternalPreferences::default(),
        )
        .unwrap_err();
        assert_eq!(err.code, "PATH_INVALID");
    }

    #[test]
    fn open_file_in_rejects_traversal_and_missing_files_before_spawning() {
        let fixture = Fixture::new();
        let repo = Repository {
            id: "r".into(),
            path: fixture.0.clone(),
        };
        let err_traversal = open_file_in(
            &repo,
            "../fuera.txt",
            ExternalKind::Editor,
            None,
            &ExternalPreferences::default(),
        )
        .unwrap_err();
        assert_eq!(err_traversal.code, "INVALID_PATH");

        let err_missing = open_file_in(
            &repo,
            "no-existe.txt",
            ExternalKind::Explorer,
            None,
            &ExternalPreferences::default(),
        )
        .unwrap_err();
        assert_eq!(err_missing.code, "PATH_INVALID");

        let err_terminal = open_file_in(
            &repo,
            "archivo.txt",
            ExternalKind::Terminal,
            None,
            &ExternalPreferences::default(),
        )
        .unwrap_err();
        assert_eq!(err_terminal.code, "INVALID_KIND");
    }

    #[test]
    fn launch_styles_build_directory_commands_for_editors_and_terminals() {
        let fixture = Fixture::new();
        let repo_dir = fixture.0.join("mi proyecto #1 ñ");
        fs::create_dir_all(&repo_dir).unwrap();
        let repo_str = repo_dir.to_string_lossy();
        let encoded = encode_uri_path(&repo_dir);
        assert!(encoded.contains("mi%20proyecto%20%231%20%C3%B1"));

        let styles = [
            LaunchStyle::PassPath,
            LaunchStyle::FlagAndPath(&["start", "--cwd"]),
            LaunchStyle::PrefixedPath("--working-directory="),
            LaunchStyle::UriPath("warp://action/new_window?path="),
            LaunchStyle::CurrentDir(&["-NoExit"]),
        ];

        for style in styles {
            for macos_bundle in [true, false] {
                let cmd = build_styled_command(
                    &repo_dir,
                    "/Applications/CustomApp.app",
                    style,
                    macos_bundle,
                    true,
                );
                assert_eq!(cmd.get_current_dir(), Some(repo_dir.as_path()));
                let args: Vec<String> = cmd
                    .get_args()
                    .map(|arg| arg.to_string_lossy().into_owned())
                    .collect();
                if macos_bundle {
                    assert_eq!(cmd.get_program(), "open");
                    assert!(args.windows(2).any(|p| p[0] == "-a"));
                    if args.iter().any(|arg| arg == "--args") {
                        assert!(args.iter().any(|arg| arg == "-n"));
                    }
                } else {
                    assert_eq!(cmd.get_program(), "/Applications/CustomApp.app");
                }
                if !matches!(style, LaunchStyle::CurrentDir(_)) {
                    assert!(
                        args.iter()
                            .any(|arg| arg.contains(repo_str.as_ref()) || arg.contains(&encoded)),
                        "missing path for {style:?} (bundle={macos_bundle}): {args:?}"
                    );
                }
            }
        }

        let editor = ExternalApp {
            id: "vscode".into(),
            name: "Visual Studio Code".into(),
            kind: ExternalKind::Editor,
            command: "code".into(),
            custom: false,
        };
        assert_eq!(launch_style_for(&editor), LaunchStyle::PassPath);
        assert_eq!(build_command(&repo_dir, &editor).get_current_dir(), None);

        let terminal = ExternalApp {
            id: "wezterm".into(),
            name: "WezTerm".into(),
            kind: ExternalKind::Terminal,
            command: "wezterm".into(),
            custom: false,
        };
        assert_eq!(
            launch_style_for(&terminal),
            LaunchStyle::FlagAndPath(&["start", "--cwd"])
        );
        assert_eq!(
            build_command(&repo_dir, &terminal).get_current_dir(),
            Some(repo_dir.as_path())
        );
    }
}
