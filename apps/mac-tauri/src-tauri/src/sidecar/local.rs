//! The default desktop connection uses the same Web host and Home as the CLI.
//! Only the CLI initializes the directory, resolves saved bindings and owns the lock.

use std::ffi::OsStr;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::os::unix::{fs::OpenOptionsExt, process::CommandExt};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::Instant;

use cccc_contracts::web_runtime_proof;

use super::{
    ConnectionState, DaemonStatus, STARTUP_POLL_INTERVAL, STARTUP_TIMEOUT, SidecarManager,
    login_path,
};
use crate::config::{DaemonMode, WebRuntime, read_web_runtime};

impl SidecarManager {
    /// Only a positive readiness proof for this Home can select a local WebView origin.
    /// Port 8848 may belong to a different CCCC_HOME, another app or an old process.
    async fn probe_local(&self, home: &Path) -> Option<DaemonStatus> {
        let runtime = self.verified_runtime(home).await?;
        Some(self.connected(&runtime.endpoint, None))
    }

    /// A combined update must still reach the same verified local installation.
    /// An explicit URL (even a loopback tunnel) has its own update policy.
    pub(crate) async fn update_runtime(&self) -> Option<WebRuntime> {
        if self.mode() != (DaemonMode::Auto, false) {
            return None;
        }
        let home = self.lock_config().local_home.clone()?;
        let runtime = self.verified_runtime(&home).await?;
        (self.mode() == (DaemonMode::Auto, false)
            && self.status().base_url.as_deref() == Some(runtime.endpoint.base_url.as_str()))
        .then_some(runtime)
    }

    async fn verified_runtime(&self, home: &Path) -> Option<WebRuntime> {
        let runtime = read_web_runtime(home)?;
        if runtime.runtime_id.is_empty() || runtime.proof_key.is_empty() {
            return None;
        }
        let challenge = web_runtime_proof::challenge();
        let url = format!("{}/api/v1/ready", runtime.endpoint.base_url);
        let reply = self
            .http
            .get(url)
            .query(&[("challenge", &challenge)])
            .send()
            .await
            .ok()?;
        if !reply.status().is_success() {
            return None;
        }
        let payload: serde_json::Value = reply.json().await.ok()?;
        let result = &payload["result"];
        if payload["ok"] != true
            || result["web"] != "ready"
            || result["runtime_id"] != runtime.runtime_id
            || !web_runtime_proof::verify(&runtime.proof_key, &challenge, result["proof"].as_str()?)
        {
            return None;
        }
        Some(runtime)
    }

    pub(super) fn reap_local(&self) -> bool {
        let mut inner = self.lock();
        let Some(child) = inner.local.as_mut() else {
            return false;
        };
        if matches!(child.try_wait(), Ok(None)) {
            return true;
        }
        inner.local = None;
        false
    }

    fn local_unavailable(&self, state: ConnectionState, reason: &str) -> DaemonStatus {
        let mut guard = self.lock();
        let status = &mut guard.status;
        status.connection = state;
        status.base_url = None;
        status.web_ui_url = None;
        status.version = None;
        status.last_error = Some(reason.to_owned());
        status.clone()
    }

    pub(super) async fn connect_local(&self, launch: bool) -> DaemonStatus {
        let (home, log) = {
            let cfg = self.lock_config();
            (cfg.local_home.clone(), cfg.logs_dir.join("local.log"))
        };
        let Some(home) = home else {
            return self.local_unavailable(ConnectionState::Error, "无法确定本机数据目录。");
        };
        if let Some(status) = self.probe_local(&home).await {
            return status;
        }
        if !launch {
            return self.local_unavailable(
                ConnectionState::Disconnected,
                "正在等待本机后台恢复。也可以从菜单选择「重新连接后台」。",
            );
        }

        self.lock().status.connection = ConnectionState::Starting;
        let path = login_path::backend_path().await;
        let deadline = Instant::now() + STARTUP_TIMEOUT;
        let mut attempted = false;
        loop {
            // A competing CLI may own the lock before it publishes its endpoint.
            // A failed spawn or a slow probe never warrants switching Homes or killing a host.
            if !self.reap_local() && !web_lock_held(&home) {
                if attempted {
                    break;
                }
                let Some(binary) = self.status().sidecar_path else {
                    return self
                        .local_unavailable(ConnectionState::Error, "找不到本机 4C 后台程序。");
                };
                match start(Path::new(&binary), &home, &log, &path) {
                    Ok(child) => self.lock().local = Some(child),
                    Err(_) => {
                        return self.local_unavailable(
                            ConnectionState::Error,
                            "无法启动本机后台，请检查程序和日志目录的权限。",
                        );
                    }
                }
                attempted = true;
            }
            tokio::time::sleep(STARTUP_POLL_INTERVAL).await;
            if let Some(status) = self.probe_local(&home).await {
                return status;
            }
            if Instant::now() >= deadline {
                break;
            }
        }
        self.local_unavailable(
            ConnectionState::Error,
            "未能连接本机后台，请检查端口和 local.log。不会切换到其他数据目录。",
        )
    }
}

fn web_lock_held(home: &Path) -> bool {
    let Ok(file) = File::open(home.join("daemon/cccc-web.lock")) else {
        return false;
    };
    matches!(file.try_lock_shared(), Err(TryLockError::WouldBlock))
}

pub(super) fn start(
    binary: &Path,
    home: &Path,
    log: &Path,
    path: &OsStr,
) -> std::io::Result<Child> {
    if let Some(dir) = log.parent() {
        fs::create_dir_all(dir)?;
    }
    let output = OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(log)?;
    Command::new(binary)
        .arg("--headless")
        .env("CCCC_HOME", home)
        .env("PATH", path)
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(output.try_clone()?)
        .stderr(output)
        .spawn()
}
