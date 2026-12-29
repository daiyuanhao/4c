//! 默认与命令行共用本机后台。桌面退出只停止明确选择的旧版独立实例。
//! 共用后台由 CLI 管理目录、端口、单实例锁和退出，桌面只负责启动及连接。

mod local;
mod login_path;

use std::env;
use std::ffi::OsStr;
use std::fs::{self, File};
use std::net::TcpListener;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use directories::BaseDirs;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::config::{
    DEFAULT_MANAGED_PORT_END, DEFAULT_MANAGED_PORT_START, DEFAULT_WEB_HOST, DaemonMode,
    ShellConfig, format_http_origin, normalize_base_url, read_log_tail, web_ui_url_for,
};

const PROBE_TIMEOUT: Duration = Duration::from_millis(900);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(20);
const STARTUP_POLL_INTERVAL: Duration = Duration::from_millis(250);
const LOG_TAIL_LIMIT: usize = 2048;

/// 当前与 daemon 的连接状态。
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionState {
    ConnectedExternal,
    RunningManaged,
    Starting,
    Disconnected,
    Error,
}

/// 暴露给托盘菜单和前端桥接层的只读状态快照。
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DaemonStatus {
    pub mode: DaemonMode,
    pub connection: ConnectionState,
    pub base_url: Option<String>,
    pub web_ui_url: Option<String>,
    pub version: Option<String>,
    pub managed_pid: Option<u32>,
    pub managed_port: Option<u16>,
    pub sidecar_path: Option<String>,
    pub sidecar_log_path: String,
    pub logs_dir: String,
    pub wake_shortcut: String,
    pub last_error: Option<String>,
}

/// 正在运行的内置 sidecar 句柄。
struct ManagedProcess {
    child: Child,
    base_url: String,
}

struct ManagerInner {
    // Retain the child only to reap it. Never signal this process on mode switch or quit.
    local: Option<Child>,
    managed: Option<ManagedProcess>,
    status: DaemonStatus,
    resource_dir: Option<PathBuf>,
}

/// 线程安全的 Daemon / Sidecar 生命周期管理器。
/// 与 `AppState` 共享同一份 `Arc<Mutex<ShellConfig>>`，避免多副本覆写 `shell-config.json`。
#[derive(Clone)]
pub struct SidecarManager {
    config: Arc<Mutex<ShellConfig>>,
    inner: Arc<Mutex<ManagerInner>>,
    http: Client,
    transition: Arc<tokio::sync::Mutex<()>>,
}

impl SidecarManager {
    pub fn new(config: Arc<Mutex<ShellConfig>>, resource_dir: Option<PathBuf>) -> Self {
        let sidecar_path =
            discover_sidecar_binary(resource_dir.as_deref()).map(|p| p.display().to_string());
        let (mode, sidecar_log_path, logs_dir, wake_shortcut) = {
            let cfg = config
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            (
                cfg.persisted.mode,
                cfg.sidecar_log_path.display().to_string(),
                cfg.logs_dir.display().to_string(),
                cfg.persisted.wake_shortcut.clone(),
            )
        };
        let status = DaemonStatus {
            mode,
            connection: ConnectionState::Disconnected,
            base_url: None,
            web_ui_url: None,
            version: None,
            managed_pid: None,
            managed_port: None,
            sidecar_path,
            sidecar_log_path,
            logs_dir,
            wake_shortcut,
            last_error: None,
        };
        let http = Client::builder()
            .timeout(PROBE_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .unwrap_or_else(|_| Client::new());

        Self {
            config,
            transition: Arc::default(),
            inner: Arc::new(Mutex::new(ManagerInner {
                local: None,
                managed: None,
                status,
                resource_dir,
            })),
            http,
        }
    }

    fn lock_config(&self) -> std::sync::MutexGuard<'_, ShellConfig> {
        match self.config.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    /// 返回当前状态快照。
    pub fn status(&self) -> DaemonStatus {
        let guard = self.lock();
        guard.status.clone()
    }

    /// 返回当前可用的 daemon base_url（如 `http://127.0.0.1:8848`）。
    pub fn active_base_url(&self) -> Option<String> {
        let guard = self.lock();
        guard.status.base_url.clone()
    }

    /// 返回当前配置中的日志目录，并在缺失时自动创建。
    pub fn ensure_logs_dir(&self) -> Result<PathBuf, String> {
        let logs_dir = self.lock_config().logs_dir.clone();
        fs::create_dir_all(&logs_dir).map_err(|err| format!("创建日志目录失败: {err}"))?;
        Ok(logs_dir)
    }

    /// Serialize startup, reconnects and mode changes. Never hold the status lock over I/O.
    pub async fn ensure_ready(&self) -> DaemonStatus {
        let _guard = self.transition.lock().await;
        self.connect().await
    }

    async fn connect(&self) -> DaemonStatus {
        let (mode, custom) = self.mode();
        if mode == DaemonMode::ManagedSidecar {
            return self.ensure_managed_running().await;
        }
        self.stop_managed();
        if mode == DaemonMode::Auto && !custom {
            return self.connect_local(true).await;
        }
        let candidates = self.lock_config().external_candidates();
        self.probe_external_or_disconnect(&candidates).await
    }

    fn mode(&self) -> (DaemonMode, bool) {
        let cfg = self.lock_config();
        (cfg.persisted.mode, cfg.persisted.external_url.is_some())
    }

    /// 切换运行模式并立即重连，同时持久化用户选择。
    pub async fn switch_mode(
        &self,
        mode: DaemonMode,
        external_url: Option<String>,
    ) -> Result<DaemonStatus, String> {
        let _guard = self.transition.lock().await;
        {
            let mut cfg = self.lock_config();
            cfg.persisted.mode = mode;
            if let Some(raw_url) = external_url {
                let normalized = normalize_base_url(&raw_url);
                cfg.persisted.external_url = if normalized.is_empty() {
                    None
                } else {
                    Some(normalized)
                };
            }
            cfg.save()?;
        }
        {
            let mut guard = self.lock();
            guard.status.mode = mode;
            guard.status.last_error = None;
        }
        Ok(self.connect().await)
    }

    /// Only the isolated instance belongs to the shell. In Auto this action reconnects.
    pub async fn restart_managed(&self) -> Result<DaemonStatus, String> {
        let _guard = self.transition.lock().await;
        match self.mode().0 {
            DaemonMode::External => Err("仅连接模式不能重启外部后台。".to_owned()),
            DaemonMode::Auto => Ok(self.connect().await),
            DaemonMode::ManagedSidecar => {
                self.stop_managed();
                Ok(self.ensure_managed_running().await)
            }
        }
    }

    /// 仅停止本壳自己拉起的 sidecar 子进程，绝不影响外部 daemon。
    pub fn stop_managed(&self) {
        let mut guard = self.lock();
        if let Some(mut managed) = guard.managed.take() {
            terminate_child(&mut managed.child);
        }
        guard.status.managed_pid = None;
        guard.status.managed_port = None;
        if guard.status.connection == ConnectionState::RunningManaged {
            guard.status.connection = ConnectionState::Disconnected;
            guard.status.base_url = None;
            guard.status.web_ui_url = None;
        }
    }

    /// 轻量健康刷新：供后台定时循环检查当前连接是否依然存活。
    pub async fn refresh_health(&self) -> DaemonStatus {
        let _guard = self.transition.lock().await;
        self.reap_local();
        if self.mode() == (DaemonMode::Auto, false) {
            // An update may rebind the port. Never start a second backend on a health tick.
            return self.connect_local(false).await;
        }
        let snapshot = self.status();
        if let Some(base_url) = snapshot.base_url.as_deref()
            && let Some(probe) = self.probe_daemon(base_url).await
        {
            let mut guard = self.lock();
            if probe.version.is_some() {
                guard.status.version = probe.version;
            }
            if lost_external(&guard.status) {
                guard.status.connection = ConnectionState::ConnectedExternal;
            }
            guard.status.last_error = None;
            return guard.status.clone();
        }
        // 外部后台重启时会短暂离线。只等它回来，不另起一个空的内置后台把窗口带走。
        if snapshot.connection == ConnectionState::ConnectedExternal || lost_external(&snapshot) {
            let candidates = self.lock_config().external_candidates();
            if let Some(status) = self.try_connect_external(&candidates).await {
                return status;
            }
            let mut guard = self.lock();
            guard.status.connection = ConnectionState::Disconnected;
            guard.status.last_error = Some("CCCC 后台暂时离线，正在等它恢复。".to_owned());
            return guard.status.clone();
        }
        // 连接断开后自动走一次策略恢复
        self.connect().await
    }

    async fn check_existing_managed(&self) -> Option<DaemonStatus> {
        let maybe_url = {
            let mut guard = self.lock();
            let managed = guard.managed.as_mut()?;
            match managed.child.try_wait() {
                Ok(Some(_)) | Err(_) => {
                    guard.managed = None;
                    guard.status.managed_pid = None;
                    guard.status.managed_port = None;
                    return None;
                }
                Ok(None) => Some(managed.base_url.clone()),
            }
        };

        let base_url = maybe_url?;
        let probe = self.probe_daemon(&base_url).await?;
        let mut guard = self.lock();
        guard.status.connection = ConnectionState::RunningManaged;
        guard.status.base_url = Some(base_url.clone());
        guard.status.web_ui_url = Some(web_ui_url_for(&base_url));
        if probe.version.is_some() {
            guard.status.version = probe.version;
        }
        guard.status.last_error = None;
        Some(guard.status.clone())
    }

    async fn try_connect_external(
        &self,
        candidates: &[crate::config::ExternalCandidate],
    ) -> Option<DaemonStatus> {
        for cand in candidates {
            if let Some(probe) = self.probe_daemon(&cand.base_url).await {
                return Some(self.connected(cand, probe.version));
            }
        }
        None
    }

    fn connected(
        &self,
        endpoint: &crate::config::ExternalCandidate,
        version: Option<String>,
    ) -> DaemonStatus {
        let mut guard = self.lock();
        guard.status.connection = ConnectionState::ConnectedExternal;
        guard.status.base_url = Some(endpoint.base_url.clone());
        guard.status.web_ui_url = Some(web_ui_url_for(&endpoint.base_url));
        guard.status.version = version.or_else(|| endpoint.version.clone());
        guard.status.managed_pid = None;
        guard.status.managed_port = None;
        guard.status.last_error = None;
        guard.status.clone()
    }

    async fn probe_external_or_disconnect(
        &self,
        candidates: &[crate::config::ExternalCandidate],
    ) -> DaemonStatus {
        if let Some(connected) = self.try_connect_external(candidates).await {
            return connected;
        }
        let tried = candidates
            .iter()
            .map(|c| c.base_url.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        let mut guard = self.lock();
        guard.status.connection = ConnectionState::Disconnected;
        guard.status.base_url = None;
        guard.status.web_ui_url = None;
        guard.status.version = None;
        guard.status.last_error = Some(format!(
            "未连接到后台（已探测：{tried}）。请检查主机地址，或选择自动模式。"
        ));
        guard.status.clone()
    }

    async fn ensure_managed_running(&self) -> DaemonStatus {
        if let Some(running) = self.check_existing_managed().await {
            return running;
        }

        let resource_dir = {
            let mut guard = self.lock();
            guard.status.connection = ConnectionState::Starting;
            guard.status.last_error = None;
            guard.resource_dir.clone()
        };
        let (preferred_port, managed_home, sidecar_log_path) = {
            let cfg = self.lock_config();
            (
                cfg.persisted.managed_port,
                cfg.managed_home.clone(),
                cfg.sidecar_log_path.clone(),
            )
        };

        let Some(binary_path) = discover_sidecar_binary(resource_dir.as_deref()) else {
            let mut guard = self.lock();
            guard.status.connection = ConnectionState::Error;
            guard.status.sidecar_path = None;
            guard.status.last_error = Some(
                "未找到 `cccc` 可执行文件。请放入 bundle sidecar、设置 `CCCC_BIN`，或安装到 PATH 后重试。"
                    .to_owned(),
            );
            return guard.status.clone();
        };

        let path = login_path::backend_path().await;
        let port = match pick_available_port(preferred_port) {
            Ok(port) => port,
            Err(err) => {
                let mut guard = self.lock();
                guard.status.connection = ConnectionState::Error;
                guard.status.last_error = Some(err);
                return guard.status.clone();
            }
        };

        let base_url = format_http_origin(DEFAULT_WEB_HOST, port);
        let child = match spawn_sidecar(&binary_path, port, &managed_home, &sidecar_log_path, &path)
        {
            Ok(child) => child,
            Err(err) => {
                let mut guard = self.lock();
                guard.status.connection = ConnectionState::Error;
                guard.status.sidecar_path = Some(binary_path.display().to_string());
                guard.status.last_error = Some(err);
                return guard.status.clone();
            }
        };

        let pid = child.id();
        {
            let mut guard = self.lock();
            guard.managed = Some(ManagedProcess {
                child,
                base_url: base_url.clone(),
            });
            guard.status.sidecar_path = Some(binary_path.display().to_string());
            guard.status.managed_pid = Some(pid);
            guard.status.managed_port = Some(port);
        }

        // 轮询 `/api/v1/ready` 等待就绪；如子进程提前退出则立即 fail-fast
        let deadline = Instant::now() + STARTUP_TIMEOUT;
        while Instant::now() < deadline {
            if let Some(probe) = self.probe_daemon(&base_url).await {
                let mut guard = self.lock();
                guard.status.connection = ConnectionState::RunningManaged;
                guard.status.base_url = Some(base_url.clone());
                guard.status.web_ui_url = Some(web_ui_url_for(&base_url));
                guard.status.version = probe.version;
                guard.status.last_error = None;
                return guard.status.clone();
            }

            let exited = {
                let mut guard = self.lock();
                if let Some(managed) = guard.managed.as_mut() {
                    match managed.child.try_wait() {
                        Ok(Some(exit)) => {
                            guard.managed = None;
                            Some(format!("退出状态 {exit}"))
                        }
                        Err(err) => {
                            guard.managed = None;
                            Some(format!("读取进程状态失败: {err}"))
                        }
                        Ok(None) => None,
                    }
                } else {
                    Some("进程已被取消".to_owned())
                }
            };

            if let Some(reason) = exited {
                let tail = read_log_tail(&sidecar_log_path, LOG_TAIL_LIMIT)
                    .map(|text| format!("\n最近日志：\n{text}"))
                    .unwrap_or_default();
                let mut guard = self.lock();
                guard.status.connection = ConnectionState::Error;
                guard.status.managed_pid = None;
                guard.status.managed_port = None;
                guard.status.last_error =
                    Some(format!("内置 sidecar 启动失败（{reason}）。{tail}"));
                return guard.status.clone();
            }

            tokio::time::sleep(STARTUP_POLL_INTERVAL).await;
        }

        // 超时后清理未就绪的子进程，避免悬空进程占用端口
        self.stop_managed();
        let tail = read_log_tail(&sidecar_log_path, LOG_TAIL_LIMIT)
            .map(|text| format!("\n最近日志：\n{text}"))
            .unwrap_or_default();
        let mut guard = self.lock();
        guard.status.connection = ConnectionState::Error;
        guard.status.last_error = Some(format!(
            "内置 sidecar 在 {} 秒内未就绪（{base_url}）。{tail}",
            STARTUP_TIMEOUT.as_secs()
        ));
        guard.status.clone()
    }

    /// 探活 daemon：优先校验 `/api/v1/ready` 标准结构，再补充读取 `/api/v1/health` 版本信息。
    async fn probe_daemon(&self, base_url: &str) -> Option<ProbeResult> {
        let ready_url = format!("{}/api/v1/ready", base_url.trim_end_matches('/'));
        let response = self.http.get(&ready_url).send().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        let body: Value = response.json().await.ok()?;
        let is_ready = body.get("ok").and_then(Value::as_bool) == Some(true)
            && body
                .get("result")
                .and_then(|r| r.get("web"))
                .and_then(Value::as_str)
                == Some("ready");
        if !is_ready {
            return None;
        }

        // 顺带尝试拉取 `/api/v1/health` 获取版本（非阻断）
        let version = self.fetch_health_version(base_url).await;
        Some(ProbeResult { version })
    }

    async fn fetch_health_version(&self, base_url: &str) -> Option<String> {
        let health_url = format!("{}/api/v1/health", base_url.trim_end_matches('/'));
        let response = self.http.get(&health_url).send().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        let body: Value = response.json().await.ok()?;
        body.get("result")
            .and_then(|result| result.get("version"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, ManagerInner> {
        match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }
}

struct ProbeResult {
    version: Option<String>,
}

/// 端口冲突处理：优先尝试用户配置端口，冲突时在隔离端口段自动寻找可用端口。
fn pick_available_port(preferred: Option<u16>) -> Result<u16, String> {
    if let Some(port) = preferred
        && is_loopback_port_free(port)
    {
        return Ok(port);
    }
    for port in DEFAULT_MANAGED_PORT_START..=DEFAULT_MANAGED_PORT_END {
        if is_loopback_port_free(port) {
            return Ok(port);
        }
    }
    // 兜底由操作系统分配任意可用临时端口
    let listener = TcpListener::bind((DEFAULT_WEB_HOST, 0))
        .map_err(|err| format!("无法分配可用本地端口: {err}"))?;
    listener
        .local_addr()
        .map(|addr| addr.port())
        .map_err(|err| format!("读取本地分配端口失败: {err}"))
}

fn is_loopback_port_free(port: u16) -> bool {
    port > 0 && TcpListener::bind((DEFAULT_WEB_HOST, port)).is_ok()
}

/// 曾连上外部后台、现在离线：保留原地址等待恢复。
fn lost_external(status: &DaemonStatus) -> bool {
    status.connection == ConnectionState::Disconnected
        && status.base_url.is_some()
        && status.managed_pid.is_none()
}

/// 拉起隔离配置的 `cccc --headless` sidecar 子进程。
fn spawn_sidecar(
    binary: &Path,
    port: u16,
    managed_home: &Path,
    log_path: &Path,
    path: &OsStr,
) -> Result<Child, String> {
    fs::create_dir_all(managed_home).map_err(|err| format!("创建隔离数据目录失败: {err}"))?;
    if let Some(parent) = log_path.parent() {
        fs::create_dir_all(parent).map_err(|err| format!("创建日志目录失败: {err}"))?;
    }

    let (stdout, stderr) = match File::create(log_path) {
        Ok(file) => match file.try_clone() {
            Ok(cloned) => (Stdio::from(file), Stdio::from(cloned)),
            Err(_) => (Stdio::from(file), Stdio::null()),
        },
        Err(_) => (Stdio::null(), Stdio::null()),
    };

    Command::new(binary)
        .arg("--headless")
        .env("CCCC_HOME", managed_home)
        .env("PATH", path)
        .env("CCCC_WEB_HOST", DEFAULT_WEB_HOST)
        .env("CCCC_WEB_PORT", port.to_string())
        .stdin(Stdio::null())
        .stdout(stdout)
        .stderr(stderr)
        .spawn()
        .map_err(|err| format!("启动 sidecar `{}` 失败: {err}", binary.display()))
}

fn terminate_child(child: &mut Child) {
    if matches!(child.try_wait(), Ok(Some(_))) {
        return;
    }
    // 优先发送 SIGTERM 让 cccc --headless 优雅清理其拉起的子 daemon，避免直接 SIGKILL 遗留孤儿进程。
    #[cfg(unix)]
    {
        let pid = child.id().to_string();
        let _ = Command::new("/bin/kill")
            .args(["-TERM", &pid])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let deadline = std::time::Instant::now() + Duration::from_millis(2500);
        while std::time::Instant::now() < deadline {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// 按优先级发现 `cccc` 可执行文件。
pub fn discover_sidecar_binary(resource_dir: Option<&Path>) -> Option<PathBuf> {
    // 1. 显式环境变量 CCCC_BIN
    if let Some(raw) = env::var_os("CCCC_BIN").filter(|v| !v.is_empty()) {
        let candidate = PathBuf::from(raw);
        if is_executable(&candidate) {
            return Some(candidate);
        }
    }

    let triple_names = [
        "cccc",
        "cccc-aarch64-apple-darwin",
        "cccc-x86_64-apple-darwin",
        "cccc-universal-apple-darwin",
    ];

    // 2. 当前 .app bundle 的 MacOS 目录（Tauri externalBin 标准输出位置）
    if let Ok(exe) = env::current_exe()
        && let Some(exe_dir) = exe.parent()
    {
        for name in triple_names {
            let candidate = exe_dir.join(name);
            if is_executable(&candidate) {
                return Some(candidate);
            }
        }
    }

    // 3. Tauri Resource 目录下的 binaries/
    if let Some(res_dir) = resource_dir {
        for name in triple_names {
            let candidate = res_dir.join("binaries").join(name);
            if is_executable(&candidate) {
                return Some(candidate);
            }
        }
    }

    // 4. 用户目录 ~/.local/bin/cccc 与 ~/.cargo/bin/cccc
    if let Some(base) = BaseDirs::new() {
        for rel in [".local/bin/cccc", ".cargo/bin/cccc"] {
            let candidate = base.home_dir().join(rel);
            if is_executable(&candidate) {
                return Some(candidate);
            }
        }
    }

    // 5. PATH 环境变量
    if let Some(path_env) = env::var_os("PATH") {
        for dir in env::split_paths(&path_env) {
            if !dir.is_absolute() {
                continue;
            }
            let candidate = dir.join("cccc");
            if is_executable(&candidate) {
                return Some(candidate);
            }
        }
    }

    None
}

fn is_executable(path: &Path) -> bool {
    fs::metadata(path)
        .map(|meta| meta.is_file() && (meta.permissions().mode() & 0o111 != 0))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::PersistedShellConfig;

    fn fixture() -> (PathBuf, SidecarManager) {
        let dir = env::temp_dir().join(format!(
            "4c-home-{}",
            cccc_contracts::web_runtime_proof::challenge()
        ));
        let config = Arc::new(Mutex::new(ShellConfig {
            persisted: PersistedShellConfig::default(),
            config_path: dir.join("shell-config.json"),
            client_db_path: dir.join("client.sqlite3"),
            local_home: Some(dir.join("local")),
            managed_home: dir.join("legacy"),
            logs_dir: dir.join("logs"),
            sidecar_log_path: dir.join("logs/sidecar.log"),
        }));
        let manager = SidecarManager::new(config, None);
        // No test may launch a program found on the developer's machine.
        manager.lock().status.sidecar_path = None;
        (dir, manager)
    }

    #[test]
    fn local_start_uses_cli_home_and_leaves_the_binding_to_the_cli() {
        let (dir, manager) = fixture();
        fs::create_dir_all(&dir).expect("fixture");
        let home = dir.join("local");
        let probe = dir.join("launch");
        // Write only non-sensitive arguments to the private fixture log.
        fs::write(
            &probe,
            r#"#!/bin/sh
printf '%s\n' "$CCCC_HOME" "$PATH" "$@"
"#,
        )
        .expect("launcher");
        fs::set_permissions(&probe, fs::Permissions::from_mode(0o700)).expect("mode");
        let log = dir.join("logs/local.log");
        let mut child =
            local::start(&probe, &home, &log, OsStr::new("/profile/bin")).expect("start");
        assert!(child.wait().expect("wait").success());
        let output = fs::read_to_string(log).expect("log");
        assert_eq!(
            output,
            format!("{}\n/profile/bin\n--headless\n", home.display())
        );
        assert!(!home.exists());
        assert!(!manager.lock_config().managed_home.exists());
        fs::remove_dir_all(dir).expect("cleanup");
    }

    #[tokio::test]
    async fn only_the_current_homes_verified_host_can_be_reused() {
        use cccc_contracts::web_runtime_proof;
        use std::io::{BufRead, BufReader, Write};

        let (dir, manager) = fixture();
        let daemon = dir.join("local/daemon");
        fs::create_dir_all(&daemon).expect("fixture");
        let legacy = dir.join("legacy");
        fs::create_dir_all(&legacy).expect("private space");
        fs::write(legacy.join("draft"), "keep").expect("existing draft");
        let proof_key = web_runtime_proof::challenge();
        for matches_home in [true, false, true] {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
            let port = listener.local_addr().expect("address").port();
            let runtime = serde_json::json!({
                "runtime_id": "live", "runtime_proof_key": proof_key,
                "host": "0.0.0.0", "port": port,
            });
            fs::write(daemon.join("web_runtime.json"), runtime.to_string()).expect("receipt");
            let key = if matches_home {
                proof_key.clone()
            } else {
                web_runtime_proof::challenge()
            };
            let host = std::thread::spawn(move || {
                let (mut conn, _) = listener.accept().expect("probe");
                let mut line = String::new();
                BufReader::new(&conn)
                    .read_line(&mut line)
                    .expect("read request");
                let challenge = line
                    .split_whitespace()
                    .nth(1)
                    .and_then(|s| s.strip_prefix("/api/v1/ready?challenge="))
                    .expect("challenge");
                let response = serde_json::json!({"ok":true,"result":{
                    "web":"ready", "runtime_id":"live",
                    "proof":web_runtime_proof::sign(&key,challenge)
                }})
                .to_string();
                write!(
                    conn,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    response.len(),
                    response
                )
                .expect("reply");
            });
            let status = if manager.status().base_url.is_none() && matches_home {
                manager.ensure_ready().await
            } else {
                manager.refresh_health().await
            };
            host.join().expect("host");
            if matches_home {
                assert_eq!(status.connection, ConnectionState::ConnectedExternal);
                assert_eq!(status.base_url, Some(format!("http://127.0.0.1:{port}")));
            } else {
                assert_eq!(status.connection, ConnectionState::Disconnected);
                assert!(status.base_url.is_none());
            }
            assert!(status.managed_pid.is_none());
        }
        assert_eq!(
            fs::read_to_string(legacy.join("draft")).expect("draft"),
            "keep"
        );
        fs::remove_dir_all(dir).expect("cleanup");
    }

    #[tokio::test]
    async fn shared_config_prevents_mode_and_preference_saves_from_overwriting_each_other() {
        let (dir, manager) = fixture();
        let shared = manager.config.clone();
        let config_path = dir.join("shell-config.json");

        // 1. Switch mode through SidecarManager -> persists `External`.
        let _ = manager
            .switch_mode(DaemonMode::External, Some("http://127.0.0.1:1".into()))
            .await
            .expect("switch mode");

        // 2. Toggle notification & tray preferences on the shared config -> persists both.
        {
            let mut cfg = shared.lock().expect("lock shared config for preferences");
            cfg.persisted.notifications_enabled = false;
            cfg.persisted.keep_in_tray_on_close = false;
            cfg.save().expect("save prefs");
        }

        let reloaded: PersistedShellConfig =
            serde_json::from_str(&fs::read_to_string(&config_path).expect("read saved config"))
                .expect("parse config");
        assert_eq!(reloaded.mode, DaemonMode::External);
        assert!(!reloaded.notifications_enabled);
        assert!(!reloaded.keep_in_tray_on_close);

        let _ = fs::remove_dir_all(&dir);
    }
}
