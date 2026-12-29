//! Finder and the Dock start apps with a minimal PATH. Agent CLIs live in directories
//! that only the user's shell profile adds, so the backend must be started with that PATH.

use std::env;
use std::ffi::{OsStr, OsString};
use std::io::{BufRead, BufReader};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

use directories::BaseDirs;

const SHELL_TIMEOUT: Duration = Duration::from_secs(5);
const MARKER: &str = "__4C_LOGIN_PATH__";

/// The PATH for a new backend. A slow or broken profile only costs the shell's entries.
pub(super) async fn backend_path() -> OsString {
    tokio::task::spawn_blocking(|| {
        let shell = env::var_os("SHELL")
            .map(PathBuf::from)
            .filter(|shell| shell.is_absolute())
            .unwrap_or_else(|| PathBuf::from("/bin/zsh"));
        let home = BaseDirs::new().map(|base| base.home_dir().to_owned());
        merge(
            login_shell_path(&shell, SHELL_TIMEOUT).as_deref(),
            &env::var_os("PATH").unwrap_or_default(),
            &common_dirs(home.as_deref()),
        )
    })
    .await
    .unwrap_or_else(|_| env::var_os("PATH").unwrap_or_default())
}

/// Reads PATH, and nothing else, from an interactive login shell. Interactive matters:
/// nvm and most installers write to `.zshrc` or `.bashrc`.
fn login_shell_path(shell: &Path, timeout: Duration) -> Option<String> {
    let script =
        format!("/bin/echo; /bin/echo {MARKER}; /usr/bin/printenv PATH; /bin/echo {MARKER}");
    let mut child = Command::new(shell)
        .args(["-i", "-l", "-c", &script])
        // Profiles must not wait for an update prompt or move into tmux.
        .env("DISABLE_AUTO_UPDATE", "true")
        .env("ZSH_TMUX_AUTOSTART", "false")
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let (sender, receiver) = mpsc::channel();
    // Stop at the marker: a program left behind by the profile can keep the pipe open.
    std::thread::spawn(move || {
        let mut lines = BufReader::new(stdout)
            .split(b'\n')
            .map_while(Result::ok)
            .map(|line| String::from_utf8_lossy(&line).into_owned());
        let found = lines
            .by_ref()
            .any(|line| line == MARKER)
            .then(|| lines.next())
            .flatten()
            .filter(|line| line != MARKER);
        let _ = sender.send(found);
    });
    let path = receiver.recv_timeout(timeout).ok().flatten();
    let _ = child.kill();
    let _ = child.wait();
    path
}

/// Covers a shell that failed, and installers whose PATH step was skipped.
fn common_dirs(home: Option<&Path>) -> Vec<PathBuf> {
    let in_home = [".local/bin", ".cargo/bin", ".bun/bin", ".npm-global/bin"];
    home.into_iter()
        .flat_map(|home| in_home.map(|dir| home.join(dir)))
        .chain(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from))
        .filter(|dir| dir.is_dir())
        .collect()
}

/// Keeps the shell's order first. Relative entries would depend on the backend's directory.
fn merge(shell: Option<&str>, current: &OsStr, common: &[PathBuf]) -> OsString {
    let mut dirs: Vec<PathBuf> = Vec::new();
    for dir in env::split_paths(shell.unwrap_or_default())
        .chain(env::split_paths(current))
        .chain(common.iter().cloned())
    {
        if dir.is_absolute() && !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    env::join_paths(dirs).unwrap_or_else(|_| current.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::time::Instant;

    fn fake_shell(name: &str, body: &str) -> PathBuf {
        let path = env::temp_dir().join(format!("4c-shell-{}-{name}", std::process::id()));
        fs::write(&path, format!("#!/bin/sh\n{body}\n")).expect("shell");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).expect("mode");
        path
    }

    #[test]
    fn reads_the_profile_path_past_noise_and_leftover_programs() {
        let shell = fake_shell(
            "noisy",
            "printf 'Welcome'; sleep 8 &\nexport PATH=/profile/bin:/usr/bin\neval \"$4\"",
        );
        let started = Instant::now();
        let path = login_shell_path(&shell, SHELL_TIMEOUT);
        fs::remove_file(shell).expect("cleanup");
        assert_eq!(path.as_deref(), Some("/profile/bin:/usr/bin"));
        assert!(started.elapsed() < SHELL_TIMEOUT);
    }

    #[test]
    fn a_stuck_profile_does_not_block_startup() {
        let shell = fake_shell("stuck", "exec sleep 30");
        let started = Instant::now();
        let path = login_shell_path(&shell, Duration::from_millis(300));
        fs::remove_file(shell).expect("cleanup");
        assert_eq!(path, None);
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn merge_keeps_shell_order_and_drops_repeats_and_relative_entries() {
        let common = [PathBuf::from("/a"), PathBuf::from("/opt/x")];
        assert_eq!(
            merge(Some("/a:.:/b::/a"), OsStr::new("/usr/bin:/b"), &common),
            "/a:/b:/usr/bin:/opt/x"
        );
        assert_eq!(
            merge(None, OsStr::new("/usr/bin"), &common),
            "/usr/bin:/a:/opt/x"
        );
    }
}
