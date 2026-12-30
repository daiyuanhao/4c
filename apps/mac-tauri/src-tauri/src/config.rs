//! 桌面壳配置与路径解析。
//!
//! 设计原则：
//! - 外部 daemon 探测只读读取 `<CCCC_HOME>/daemon/web_runtime.json` 与环境变量，不修改外部目录。
//! - 自动模式沿用 CLI 的本机目录。仅在用户选择独立空间后使用桌面版旧目录与隔离端口。

use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use directories::BaseDirs;
use serde::{Deserialize, Serialize};

pub const APP_IDENTIFIER: &str = "ai.dweb.4c.mac";
pub const DEFAULT_WEB_HOST: &str = "127.0.0.1";
pub const DEFAULT_EXTERNAL_PORT: u16 = 8848;
pub const DEFAULT_MANAGED_PORT_START: u16 = 18848;
pub const DEFAULT_MANAGED_PORT_END: u16 = 18898;
pub const DEFAULT_WAKE_SHORTCUT: &str = "CommandOrControl+Shift+C";

/// Daemon 连接与托管策略。
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DaemonMode {
    /// 复用命令行的本机后台，没有运行时启动同一份服务。
    #[default]
    Auto,
    /// 仅连接外部 daemon（兼容 CLI / PWA / 远端），绝不拉起或停止 daemon。
    External,
    /// 强制使用本壳托管的隔离 sidecar（独立目录与空闲端口）。
    ManagedSidecar,
}

impl DaemonMode {
    pub fn as_label(self) -> &'static str {
        self.label_for(crate::i18n::ui_lang())
    }

    pub fn label_for(self, lang: crate::i18n::UiLang) -> &'static str {
        match self {
            Self::Auto => {
                crate::i18n::pick_for(lang, "Automatic (Shared with CLI)", "自动（与命令行共用）")
            }
            Self::External => crate::i18n::pick_for(lang, "External Only", "仅连接已有后台"),
            Self::ManagedSidecar => crate::i18n::pick_for(
                lang,
                "Standalone Space (Legacy Data)",
                "独立空间（旧版数据）",
            ),
        }
    }
}

/// 用户手动添加的远端 CCCC 主机配置（仅持久化规范化地址，绝不存一次性登录 code 或令牌）。
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct CustomHostEntry {
    pub id: String,
    pub label: String,
    pub base_url: String,
}

/// 持久化在用户应用配置目录中的壳配置。
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PersistedShellConfig {
    #[serde(default)]
    pub mode: DaemonMode,
    #[serde(default)]
    pub external_url: Option<String>,
    #[serde(default)]
    pub managed_port: Option<u16>,
    #[serde(default = "default_wake_shortcut")]
    pub wake_shortcut: String,
    #[serde(default = "default_true")]
    pub notifications_enabled: bool,
    #[serde(default = "default_true")]
    pub update_notifications_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_update_notice: Option<String>,
    /// 已提醒过的后台新构建。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_backend_notice: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after_update: Option<crate::updater::Workspace>,
    #[serde(default = "default_true")]
    pub keep_in_tray_on_close: bool,
    /// 在窗口左侧显示其他主机的缩略图。
    #[serde(default = "default_true")]
    pub host_stage_enabled: bool,
    /// 单独从窗口左侧隐藏的主机。
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub host_stage_hidden: BTreeSet<String>,
    /// 拖动排好的缩略图顺序。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub host_stage_order: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub custom_hosts: Vec<CustomHostEntry>,
    /// 为 `ClientCore` 已配对主机（以 `host_id` 为键）保存桌面侧自定义显示名称。
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub host_label_overrides: BTreeMap<String, String>,
}

fn default_wake_shortcut() -> String {
    DEFAULT_WAKE_SHORTCUT.to_owned()
}

fn default_true() -> bool {
    true
}

impl Default for PersistedShellConfig {
    fn default() -> Self {
        Self {
            mode: DaemonMode::Auto,
            external_url: None,
            managed_port: None,
            wake_shortcut: default_wake_shortcut(),
            notifications_enabled: true,
            update_notifications_enabled: true,
            last_update_notice: None,
            last_backend_notice: None,
            after_update: None,
            keep_in_tray_on_close: true,
            host_stage_enabled: true,
            host_stage_hidden: BTreeSet::new(),
            host_stage_order: Vec::new(),
            custom_hosts: Vec::new(),
            host_label_overrides: BTreeMap::new(),
        }
    }
}

/// 运行时生效的完整配置。
#[derive(Clone, Debug)]
pub struct ShellConfig {
    pub persisted: PersistedShellConfig,
    pub config_path: PathBuf,
    pub client_db_path: PathBuf,
    pub local_home: Option<PathBuf>,
    pub managed_home: PathBuf,
    pub logs_dir: PathBuf,
    pub sidecar_log_path: PathBuf,
}

impl ShellConfig {
    /// 从磁盘和环境变量加载配置；磁盘缺失或损坏时安全回退默认值。
    pub fn load() -> Self {
        let (app_support, logs_dir) = resolve_macos_app_dirs();
        let config_path = env::var_os("CCCC_TAURI_CONFIG")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| app_support.join("shell-config.json"));

        let mut persisted = fs::read_to_string(&config_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<PersistedShellConfig>(&raw).ok())
            .unwrap_or_default();

        // 允许环境变量临时覆盖（便于开发、测试与隔离调试）
        if let Ok(raw_mode) = env::var("CCCC_TAURI_MODE") {
            match raw_mode.trim().to_ascii_lowercase().as_str() {
                "auto" => persisted.mode = DaemonMode::Auto,
                "external" => persisted.mode = DaemonMode::External,
                "managed" | "sidecar" | "managed_sidecar" => {
                    persisted.mode = DaemonMode::ManagedSidecar;
                }
                _ => {}
            }
        }
        if let Ok(url) = env::var("CCCC_DESKTOP_URL") {
            let trimmed = normalize_base_url(&url);
            if !trimmed.is_empty() {
                persisted.external_url = Some(trimmed);
            }
        }
        if let Some(port) = parse_env_port("CCCC_TAURI_PORT") {
            persisted.managed_port = Some(port);
        }
        if let Ok(shortcut) = env::var("CCCC_TAURI_SHORTCUT") {
            let trimmed = shortcut.trim();
            if !trimmed.is_empty() {
                persisted.wake_shortcut = trimmed.to_owned();
            }
        }

        let managed_home = env::var_os("CCCC_TAURI_HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| app_support.join("cccc-home"));
        let client_db_path = env::var_os("CCCC_TAURI_CLIENT_DB")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| app_support.join("client-core.sqlite3"));
        let sidecar_log_path = logs_dir.join("sidecar.log");

        Self {
            persisted,
            config_path,
            client_db_path,
            local_home: resolve_external_cccc_home(),
            managed_home,
            logs_dir,
            sidecar_log_path,
        }
    }

    /// 仅在写入成功后提交配置变更。
    pub fn update(
        &mut self,
        edit: impl FnOnce(&mut PersistedShellConfig) -> Result<(), String>,
    ) -> Result<(), String> {
        let mut next = self.persisted.clone();
        edit(&mut next)?;
        self.save_config(&next)?;
        self.persisted = next;
        Ok(())
    }

    /// 将当前持久化字段写入应用配置目录。
    pub fn save(&self) -> Result<(), String> {
        self.save_config(&self.persisted)
    }

    fn save_config(&self, config: &PersistedShellConfig) -> Result<(), String> {
        if let Some(parent) = self.config_path.parent() {
            fs::create_dir_all(parent).map_err(|err| format!("创建配置目录失败: {err}"))?;
        }
        let body =
            serde_json::to_string_pretty(config).map_err(|err| format!("序列化配置失败: {err}"))?;
        fs::write(&self.config_path, body).map_err(|err| format!("写入配置失败: {err}"))
    }

    /// 推导外部 daemon 的候选地址列表（按优先级去重）。
    pub fn external_candidates(&self) -> Vec<ExternalCandidate> {
        let mut candidates = Vec::new();
        let mut push_unique = |cand: ExternalCandidate| {
            if !candidates
                .iter()
                .any(|item: &ExternalCandidate| item.base_url == cand.base_url)
            {
                candidates.push(cand);
            }
        };

        // 1. 显式配置的外部 URL
        if let Some(url) = self.persisted.external_url.as_deref() {
            let normalized = normalize_base_url(url);
            if !normalized.is_empty() {
                push_unique(ExternalCandidate {
                    base_url: normalized,
                    version: None,
                });
                return candidates;
            }
        }

        // 2. 只读解析 `<CCCC_HOME>/daemon/web_runtime.json`
        if let Some(live) = self.local_home.as_deref().and_then(read_web_runtime) {
            push_unique(live.endpoint);
        }

        // 3. 环境变量 CCCC_WEB_HOST / CCCC_WEB_PORT 或默认 127.0.0.1:8848
        let env_host = env::var("CCCC_WEB_HOST")
            .ok()
            .and_then(|value| normalize_bind_host(&value))
            .unwrap_or_else(|| DEFAULT_WEB_HOST.to_owned());
        let env_port = parse_env_port("CCCC_WEB_PORT").unwrap_or(DEFAULT_EXTERNAL_PORT);
        push_unique(ExternalCandidate {
            base_url: format_http_origin(&env_host, env_port),
            version: None,
        });

        candidates
    }
}

/// 外部 daemon 的探测候选目标。
#[derive(Clone, Debug)]
pub struct ExternalCandidate {
    pub base_url: String,
    pub version: Option<String>,
}

/// 解析 macOS 标准的 Application Support 与 Logs 目录。
fn resolve_macos_app_dirs() -> (PathBuf, PathBuf) {
    if let Some(base) = BaseDirs::new() {
        let home = base.home_dir();
        let app_support = home
            .join("Library")
            .join("Application Support")
            .join(APP_IDENTIFIER);
        let logs = home.join("Library").join("Logs").join(APP_IDENTIFIER);
        return (app_support, logs);
    }
    let fallback = env::temp_dir().join(APP_IDENTIFIER);
    (fallback.join("support"), fallback.join("logs"))
}

/// Local proof material must never be included in the shell status, logs or WebView.
pub(crate) struct WebRuntime {
    pub endpoint: ExternalCandidate,
    pub pid: Option<u32>,
    pub runtime_id: String,
    pub proof_key: String,
}

pub(crate) fn read_web_runtime(home: &Path) -> Option<WebRuntime> {
    let bytes = fs::read(home.join("daemon/web_runtime.json")).ok()?;
    let runtime: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    let port = u16::try_from(runtime["port"].as_u64()?)
        .ok()
        .filter(|p| *p > 0)?;
    let host = normalize_bind_host(runtime["host"].as_str()?)?;
    Some(WebRuntime {
        pid: runtime["pid"]
            .as_u64()
            .and_then(|id| u32::try_from(id).ok())
            .filter(|id| *id > 0),
        endpoint: ExternalCandidate {
            base_url: format_http_origin(&host, port),
            version: runtime["version"].as_str().map(str::to_owned),
        },
        runtime_id: runtime["runtime_id"]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
        proof_key: runtime["runtime_proof_key"]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
    })
}

fn resolve_external_cccc_home() -> Option<PathBuf> {
    let user_home = BaseDirs::new()?.home_dir().to_owned();
    let configured = env::var_os("CCCC_HOME")
        .filter(|v| !v.is_empty() && v != "$CCCC_HOME" && v != "${env:CCCC_HOME}");
    let path = configured
        .map(PathBuf::from)
        .unwrap_or_else(|| user_home.join(".cccc"));
    let expanded = match path.strip_prefix("~") {
        Ok(rest) => user_home.join(rest),
        Err(_) => path,
    };
    std::path::absolute(expanded).ok()
}

fn parse_env_port(key: &str) -> Option<u16> {
    env::var(key)
        .ok()
        .and_then(|raw| raw.trim().parse::<u16>().ok())
        .filter(|port| *port > 0)
}

/// 将 daemon 监听地址（含通配符 `0.0.0.0` / `::`）规范化为可连接的客户端主机。
pub fn normalize_bind_host(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches('[').trim_end_matches(']');
    let host = match trimmed {
        "" | "0.0.0.0" | "localhost" => DEFAULT_WEB_HOST,
        "::" => "::1",
        other => other,
    };
    if host
        .chars()
        .any(|ch| ch.is_whitespace() || ch == '/' || ch == '@')
    {
        return None;
    }
    Some(host.to_owned())
}

pub fn format_http_origin(host: &str, port: u16) -> String {
    if host.contains(':') {
        format!("http://[{host}]:{port}")
    } else {
        format!("http://{host}:{port}")
    }
}

pub fn normalize_base_url(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_owned()
    } else {
        format!("http://{trimmed}")
    }
}

pub fn web_ui_url_for(base_url: &str) -> String {
    format!("{}/ui/", base_url.trim_end_matches('/'))
}

/// 读取日志文件尾部若干字节，用于在 sidecar 启动失败时提供精准报错。
pub fn read_log_tail(path: &Path, max_bytes: usize) -> Option<String> {
    let bytes = fs::read(path).ok()?;
    if bytes.is_empty() {
        return None;
    }
    let start = bytes.len().saturating_sub(max_bytes);
    let text = String::from_utf8_lossy(&bytes[start..]).trim().to_owned();
    if text.is_empty() { None } else { Some(text) }
}
