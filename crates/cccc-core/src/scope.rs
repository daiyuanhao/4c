use sha2::{Digest, Sha256};
use std::ffi::OsStr;
use std::io;
use std::path::{Path, PathBuf};
#[cfg(test)]
use std::process::Command;

use crate::Scope;

pub fn detect(path: &Path) -> io::Result<Scope> {
    detect_with_env(path, &[])
}

/// The scope of a folder that is a project by itself, such as one CCCC made.
/// A repository around it, for example a versioned home directory, is not it.
pub fn detect_folder(path: &Path) -> io::Result<Scope> {
    let folder = path.canonicalize()?;
    let scope = detect(&folder)?;
    if Path::new(&scope.url) == folder {
        return Ok(scope);
    }
    Ok(at_root(&folder, String::new()))
}

fn detect_with_env(path: &Path, env: &[(&str, &OsStr)]) -> io::Result<Scope> {
    let absolute = path.canonicalize()?;
    let root = git_output(&absolute, &["rev-parse", "--show-toplevel"], env)
        .map(PathBuf::from)
        .unwrap_or_else(|| absolute.clone());
    // Scope keys also address persisted defaults and ledger history. Preserve
    // the established Git URL resolution when deriving their identity.
    let remote = git_output(&root, &["remote", "get-url", "origin"], env)
        .map(|value| normalize_remote(&value))
        .unwrap_or_default();
    Ok(at_root(&root, remote))
}

fn at_root(root: &Path, remote: String) -> Scope {
    let url = root.to_string_lossy().into_owned();
    let seed = if remote.is_empty() { &url } else { &remote };
    let digest = Sha256::digest(seed.as_bytes());
    Scope {
        scope_key: format!("s_{digest:x}")[..14].to_owned(),
        url,
        label: root
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("scope")
            .into(),
        git_remote: remote,
    }
}

/// Project a Git HTTP(S) remote for display or export. Never use this value
/// to calculate a scope key, to contact Git, or to replace the stored remote.
pub fn public_git_remote(remote: &str) -> String {
    let input = remote.trim();
    let Some((scheme, rest)) = input.split_once(':') else {
        return remote.to_owned();
    };
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return remote.to_owned();
    }
    // A malformed authority must not fall back to displaying credentials.
    if !rest.starts_with("//") || rest.contains('\\') || input.chars().any(char::is_control) {
        return String::new();
    }
    let Ok(mut url) = url::Url::parse(input) else {
        return String::new();
    };
    if !rest.contains(['@', '?', '#']) {
        return remote.to_owned();
    }
    if url.set_password(None).is_err() || url.set_username("").is_err() {
        return String::new();
    }
    url.set_query(None);
    url.set_fragment(None);
    url.into()
}

pub fn normalize_remote(value: &str) -> String {
    let value = value.trim();
    if value.is_empty() {
        return String::new();
    }
    if let Some((user_host, path)) = value.split_once(':')
        && let Some((user, host)) = user_host.split_once('@')
        && !user.is_empty()
        && !host.is_empty()
        && !host.contains('/')
        && !path.is_empty()
    {
        return format!(
            "https://{host}/{}",
            path.strip_suffix(".git").unwrap_or(path)
        );
    }
    if let Some(value) = value.strip_prefix("ssh://") {
        let value = value.replacen("git@", "", 1);
        if let Some((host, path)) = value.split_once('/') {
            return format!(
                "https://{host}/{}",
                path.strip_suffix(".git").unwrap_or(path)
            );
        }
    }
    if value.starts_with("http://") || value.starts_with("https://") {
        return value.strip_suffix(".git").unwrap_or(value).to_owned();
    }
    value.to_owned()
}

fn git_output(cwd: &Path, args: &[&str], env: &[(&str, &OsStr)]) -> Option<String> {
    let output = cccc_runtime::background_command("git")
        .args(args)
        .current_dir(cwd)
        .envs(env.iter().copied())
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_git_remote_removes_only_http_auth_and_parameters() {
        for (remote, expected) in [
            (
                "https://sample:fake%40value@code.invalid:8443/team/repo.git?ref=x#note",
                "https://code.invalid:8443/team/repo.git",
            ),
            ("HTTP://fixture@[::1]:8080/repo", "http://[::1]:8080/repo"),
            (
                "https://code.invalid/team/@project?key=sample",
                "https://code.invalid/team/@project",
            ),
            (
                "https://code.invalid/project#fragment",
                "https://code.invalid/project",
            ),
            ("https://sample@invalid host/repo", ""),
            ("http://sample@/repo", ""),
        ] {
            assert_eq!(public_git_remote(remote), expected);
        }
        for remote in [
            "",
            "https://EXAMPLE.invalid:443/repo",
            "git@code.invalid:team/repo.git",
            "ssh://git@code.invalid/team/repo",
            "/tmp/a?b@c#d",
            "file:///tmp/a#b",
            r"C:\work\name@example",
        ] {
            assert_eq!(public_git_remote(remote), remote);
        }
    }

    #[test]
    fn a_folder_inside_another_repository_is_its_own_project() {
        let temp = tempfile::tempdir().expect("tempdir");
        let root = temp.path().canonicalize().expect("root");
        let folder = root.join("made/project");
        std::fs::create_dir_all(&folder).expect("folder");
        let init = |at: &Path| {
            let status = Command::new("git")
                .args(["init", "--quiet"])
                .current_dir(at)
                .status()
                .expect("git");
            assert!(status.success());
        };
        init(&root);
        let around = detect(&folder).expect("surrounding project");
        let own = detect_folder(&folder).expect("own project");
        assert_eq!(Path::new(&own.url), folder);
        assert_ne!(own.scope_key, around.scope_key);
        // It keeps this identity once it becomes a repository itself.
        init(&folder);
        assert_eq!(detect_folder(&folder).expect("own repository"), own);
    }

    #[test]
    fn detected_scope_returns_the_normalized_remote_and_python_compatible_key() {
        let temp = tempfile::tempdir().expect("tempdir");
        let home = temp.path().join("home");
        std::fs::create_dir(&home).expect("home");
        // A hostile HOME config must not leak into the fixture repo.
        let hostile = concat!(
            "[url \"https://example.invalid/\"]\n\tinsteadOf = git@",
            "github.com:\n"
        );
        std::fs::write(home.join(".gitconfig"), hostile).expect("hostile gitconfig");
        let global = temp.path().join("gitconfig");
        std::fs::write(&global, "").expect("gitconfig");
        let config_home = home.join(".config");
        let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
        let env = [
            ("GIT_CONFIG_GLOBAL", global.as_os_str()),
            ("GIT_CONFIG_SYSTEM", OsStr::new(null)),
            ("GIT_CONFIG_COUNT", OsStr::new("0")),
            ("HOME", home.as_os_str()),
            ("XDG_CONFIG_HOME", config_home.as_os_str()),
        ];
        let git = |args: &[&str]| {
            let status = Command::new("git")
                .args(args)
                .current_dir(temp.path())
                .envs(env.iter().copied())
                .status()
                .expect("git");
            assert!(status.success(), "git {args:?}");
        };
        git(&["init", "--quiet"]);
        let origin = ["git@", "github.com", ":Acme/Repo.git"].concat();
        git(&["remote", "add", "origin", &origin]);

        let scope = detect_with_env(temp.path(), &env).expect("scope");

        assert_eq!(scope.git_remote, "https://github.com/Acme/Repo");
        assert_eq!(scope.scope_key, "s_3b1f782ba15e");
    }
}
