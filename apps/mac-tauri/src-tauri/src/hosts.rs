//! 多 CCCC 主机统一注册表、链接解析与 LRU 保活窗口池管理。
//!
//! 职责边界：
//! - 统一聚合三类主机来源：本机 CCCC（始终第一位）、`ClientCore` 已配对远端主机、自定义远端主机；
//! - 解析用户粘贴的普通 URL、一次性 Web 登录链接、`cccc://pair?...` 深链与二维码 JSON，
//!   严格确保一次性登录 code 仅留内存消费一次，绝不写入 `shell-config.json`；
//! - 管理最多 `MAX_KEPT_ALIVE_WINDOWS`（4 台）保活窗口的 LRU 驱逐、活跃主机追踪与安全同源校验。

use std::collections::{HashMap, HashSet, VecDeque};
use std::net::IpAddr;
use std::time::{SystemTime, UNIX_EPOCH};

use cccc_client_core::PairingQr;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::Url;

use crate::client_bridge::{HostViewDto, NeedsYouSnapshot, is_urgent_kind};
use crate::client_dto::HostStatusDto;
use crate::config::{CustomHostEntry, PersistedShellConfig, web_ui_url_for};
use crate::sidecar::{ConnectionState, DaemonStatus};

pub const LOCAL_HOST_ID: &str = "local";
pub const LOCAL_HOST_LABEL: &str = "本机 CCCC";

pub fn local_host_label() -> &'static str {
    crate::i18n::pick("This Mac", LOCAL_HOST_LABEL)
}
pub const MAIN_WINDOW_LABEL: &str = "main";
pub const HOST_MANAGER_WINDOW_LABEL: &str = "host-manager";

/// 同位保活窗口池上限（含本机 `"main"`），超出时按 LRU 回收最久未使用的非活跃远端窗口。
pub const MAX_KEPT_ALIVE_WINDOWS: usize = 4;

/// 菜单快捷键可绑定的最大主机槽位数（⌘1~⌘9）。
pub const MAX_HOST_SHORTCUTS: usize = 9;

pub const MENU_HOST_PREFIX: &str = "switch_host::";
pub const MENU_ADD_HOST: &str = "hosts_add";
pub const MENU_TOGGLE_STAGE: &str = "toggle_host_stage";
pub const MENU_MANAGE_HOSTS: &str = "hosts_manage";
pub const MENU_OPEN_ACTIVE_NEW_WINDOW: &str = "hosts_open_new_window";

/// 主机来源分类。
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HostSource {
    Local,
    Paired,
    Custom,
}

/// 面向菜单、托盘与主机管理界面的统一主机视图。
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct WorkspaceHost {
    pub id: String,
    pub source: HostSource,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lan_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paired_host_id: Option<String>,
    pub online: bool,
    pub urgent_count: usize,
    pub active: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shortcut_index: Option<usize>,
    pub removable: bool,
    pub renamable: bool,
    /// 不出现在窗口左侧。
    #[serde(default)]
    pub stage_hidden: bool,
}

impl WorkspaceHost {
    /// 用于同位切换池的确定性 Tauri 窗口 label（本机始终固定为 `"main"`）。
    pub fn pool_window_label(&self) -> String {
        pool_window_label_for_host(&self.id)
    }
}

/// 为任意主机 ID 推导符合 Tauri label 约束的确定性窗口 label。
pub fn pool_window_label_for_host(host_id: &str) -> String {
    if host_id == LOCAL_HOST_ID {
        return MAIN_WINDOW_LABEL.to_owned();
    }
    format!("workspace-{}", stable_id(host_id))
}

/// 为「在新窗口打开」构造独立窗口 label（不参与单窗互相隐藏池）。
pub fn detached_window_label_for_host(host_id: &str, seq: u64) -> String {
    format!("detached-{}-{seq}", stable_id(host_id))
}

/// 菜单项 ID 编码 / 解码。
pub fn menu_id_for_host(host_id: &str) -> String {
    format!("{MENU_HOST_PREFIX}{host_id}")
}

pub fn host_id_from_menu_id(menu_id: &str) -> Option<&str> {
    menu_id.strip_prefix(MENU_HOST_PREFIX)
}

pub fn paired_workspace_id(paired_host_id: &str) -> String {
    format!("paired:{paired_host_id}")
}

pub fn custom_workspace_id(raw_id: &str) -> String {
    if raw_id.starts_with("custom:") {
        raw_id.to_owned()
    } else {
        format!("custom:{raw_id}")
    }
}

/// 含一次性登录和配对信息，不实现 Debug 或 Serialize。
pub enum ParsedHostInput {
    Pairing {
        qr_payload: String,
        suggested_label: Option<String>,
    },
    WebUrl {
        base_url: String,
        one_time_login_url: Option<Url>,
    },
}

const LOGIN_PATH: &str = "/api/v1/web_access/exchange";

pub fn parse_host_input(raw: &str) -> Result<ParsedHostInput, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err("请输入 CCCC 地址或配对链接".into());
    }
    if raw.starts_with('{') {
        let json = serde_json::from_str(raw).map_err(|_| "配对信息格式无效")?;
        return parse_pairing(json);
    }
    let address = if raw.contains("://") {
        raw.to_owned()
    } else {
        format!("http://{raw}")
    };
    let url = Url::parse(&address).map_err(|_| "请检查主机地址和端口")?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err("请勿在主机地址中包含账号密码".into());
    }
    if url.scheme() == "cccc" {
        if url.host_str() != Some("pair") || !matches!(url.path(), "" | "/") || url.port().is_some()
        {
            return Err("请使用 cccc://pair 配对链接".into());
        }
        let mut params = serde_json::Map::new();
        for (key, value) in url.query_pairs() {
            let key = match key.as_ref() {
                "host" => "base_url",
                "id" => "pairing_id",
                "code" => "pairing_code",
                key => key,
            };
            if !value.trim().is_empty() {
                params.insert(key.into(), value.trim().into());
            }
        }
        let version = params.get("v").and_then(|v| v.as_str()).unwrap_or("1");
        if version != "1" {
            return Err("此配对链接的版本不受支持".into());
        }
        params.insert("v".into(), 1.into());
        return parse_pairing(params.into());
    }
    let base_url = origin(&url).ok_or("仅支持 HTTP、HTTPS 或 CCCC 配对链接")?;
    let one_time_login_url = if url.path() == LOGIN_PATH {
        let mut codes = url.query_pairs().filter(|(k, _)| k == "code");
        let (_, code) = codes
            .next()
            .filter(|(_, v)| !v.trim().is_empty())
            .ok_or("登录链接缺少登录码")?;
        if codes.next().is_some() {
            return Err("请粘贴一条完整的登录链接".into());
        }
        // 只保留交换登录码所需的参数。主机配置和页面标题仅使用 origin。
        let mut login = url.clone();
        login.set_fragment(None);
        login.set_query(None);
        login.query_pairs_mut().append_pair("code", &code);
        Some(login)
    } else {
        if url.query_pairs().any(|(k, _)| k == "code") {
            return Err("一次性登录链接的路径无效".into());
        }
        None
    };
    Ok(ParsedHostInput::WebUrl {
        base_url,
        one_time_login_url,
    })
}

fn parse_pairing(mut json: serde_json::Value) -> Result<ParsedHostInput, String> {
    // 与手机共用协议校验，避免桌面端接受过期或缺少字段的配对码。
    let qr = PairingQr::parse(&json.to_string()).map_err(|_| "配对信息无效或已过期，请重新生成")?;
    let lan = qr.lan_url.as_deref().and_then(lan_origin);
    let base = qr
        .base_url
        .as_deref()
        .and_then(|raw| {
            let url = Url::parse(raw).ok()?;
            let host = url.host_str()?.trim_end_matches('.');
            if host == "localhost"
                || host.ends_with(".localhost")
                || host
                    .trim_matches(['[', ']'])
                    .parse::<IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback() || ip.is_unspecified())
            {
                return None;
            }
            plain_origin(&url)
        })
        .or_else(|| lan.clone())
        .ok_or("此配对码没有可用的网页地址，请提供局域网或 HTTPS 地址")?;
    let suggested_label = json
        .get("label")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
        .or_else(|| label_from_url_str(&base));
    json["base_url"] = base.into();
    json["lan_url"] = lan.into();
    Ok(ParsedHostInput::Pairing {
        qr_payload: json.to_string(),
        suggested_label,
    })
}

fn origin(url: &Url) -> Option<String> {
    (matches!(url.scheme(), "http" | "https")
        && url.has_host()
        && url.host_str() != Some("relay.invalid")
        && url.port() != Some(0)
        && url.username().is_empty()
        && url.password().is_none())
    .then(|| url.origin().ascii_serialization())
}

fn plain_origin(url: &Url) -> Option<String> {
    if url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
        return None;
    }
    origin(url)
}

// 与 ClientCore 的 LAN 限制一致，不把远端提供的回环或公网地址当作本地网络。
fn lan_origin(raw: &str) -> Option<String> {
    let url = Url::parse(raw).ok()?;
    let host = url.host_str()?.trim_matches(['[', ']']);
    let local = match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => ip.is_private() || ip.is_link_local(),
        Ok(IpAddr::V6(ip)) => ip.is_unique_local() || ip.is_unicast_link_local(),
        Err(_) => host.trim_end_matches('.').ends_with(".local") && host.len() > 6,
    };
    if !local {
        return None;
    }
    plain_origin(&url)
}

/// 组装当前完整的多主机视图（单主机时仅返回本机 CCCC，shortcut_index 为 None）。
pub fn build_host_list(
    persisted: &PersistedShellConfig,
    local_status: &DaemonStatus,
    local_host_id: Option<&str>,
    paired_hosts: &[HostViewDto],
    needs_you: &NeedsYouSnapshot,
    active_host_id: &str,
) -> Vec<WorkspaceHost> {
    let mut urgent_by_paired_host: HashMap<&str, usize> = HashMap::new();
    let mut local_urgent = 0usize;
    for item in &needs_you.items {
        if !is_urgent_kind(item.kind) {
            continue;
        }
        match item.host_id.as_deref() {
            Some(hid) if local_host_id.is_some_and(|local_id| local_id == hid) => {
                local_urgent = local_urgent.saturating_add(1);
            }
            Some(hid) => {
                *urgent_by_paired_host.entry(hid).or_insert(0) += 1;
            }
            None => {
                local_urgent = local_urgent.saturating_add(1);
            }
        }
    }

    let local_base = local_status
        .base_url
        .as_deref()
        .and_then(normalize_optional_origin);
    let local_online = matches!(
        local_status.connection,
        ConnectionState::ConnectedExternal | ConnectionState::RunningManaged
    );

    let mut hosts = Vec::new();
    let mut seen_origins: HashSet<String> = HashSet::new();
    if let Some(ref origin) = local_base {
        seen_origins.insert(origin.clone());
    }

    hosts.push(WorkspaceHost {
        id: LOCAL_HOST_ID.to_owned(),
        source: HostSource::Local,
        label: local_host_label().to_owned(),
        base_url: local_base.clone(),
        lan_url: None,
        web_url: local_status
            .web_ui_url
            .clone()
            .or_else(|| local_base.as_deref().map(web_ui_url_for)),
        paired_host_id: local_host_id.map(str::to_owned),
        online: local_online,
        urgent_count: local_urgent,
        active: false,
        shortcut_index: None,
        removable: false,
        renamable: false,
        stage_hidden: false,
    });

    // 合并 ClientCore 已配对远端主机（跳过与本机同 host_id 的重复项；仅纳管可 Web 访问的主机）
    for paired in paired_hosts {
        if paired.status == HostStatusDto::Revoked
            || local_host_id.is_some_and(|lid| lid == paired.host_id)
        {
            continue;
        }
        let base_url = normalize_optional_origin(&paired.base_url);
        let lan_url = paired.lan_url.as_deref().and_then(lan_origin);
        let Some(origin) = base_url.as_ref().or(lan_url.as_ref()) else {
            continue;
        };
        // 同一局域网地址在不同网络可能属于不同的主机，不能用它覆盖另一个独立的公网地址。
        if !seen_origins.insert(origin.clone()) {
            continue;
        }
        let label = persisted
            .host_label_overrides
            .get(&paired.host_id)
            .map(String::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or_else(|| {
                let raw = paired.label.trim();
                (!raw.is_empty()).then(|| raw.to_owned())
            })
            .or_else(|| label_from_url_str(origin))
            .unwrap_or_else(|| paired.host_id.clone());
        let urgent_count = urgent_by_paired_host
            .get(paired.host_id.as_str())
            .copied()
            .unwrap_or(0);
        hosts.push(WorkspaceHost {
            id: paired_workspace_id(&paired.host_id),
            source: HostSource::Paired,
            label,
            web_url: Some(web_ui_url_for(origin)),
            base_url,
            lan_url,
            paired_host_id: Some(paired.host_id.clone()),
            online: paired.status == HostStatusDto::Online,
            urgent_count,
            active: false,
            shortcut_index: None,
            removable: true,
            renamable: true,
            stage_hidden: false,
        });
    }

    // 局域网别名也参与与自定义主机的去重。
    seen_origins.extend(hosts.iter().filter_map(|host| host.lan_url.clone()));
    for custom in &persisted.custom_hosts {
        let Some(origin) = normalize_optional_origin(&custom.base_url) else {
            continue;
        };
        if !seen_origins.insert(origin.clone()) {
            continue;
        }
        let label = if custom.label.trim().is_empty() {
            label_from_url_str(&origin).unwrap_or_else(|| origin.clone())
        } else {
            custom.label.trim().to_owned()
        };
        hosts.push(WorkspaceHost {
            id: custom_workspace_id(&custom.id),
            source: HostSource::Custom,
            label,
            base_url: Some(origin.clone()),
            lan_url: None,
            web_url: Some(web_ui_url_for(&origin)),
            paired_host_id: None,
            online: true,
            urgent_count: 0,
            active: false,
            shortcut_index: None,
            removable: true,
            renamable: true,
            stage_hidden: false,
        });
    }

    // 确定激活项：若 active_host_id 已不存在，则安全回落到本机 CCCC
    let has_active = hosts.iter().any(|h| h.id == active_host_id);
    let effective_active = if has_active {
        active_host_id
    } else {
        LOCAL_HOST_ID
    };
    let multi_host = hosts.len() > 1;
    for (idx, host) in hosts.iter_mut().enumerate() {
        host.active = host.id == effective_active;
        if multi_host && idx < MAX_HOST_SHORTCUTS {
            host.shortcut_index = Some(idx + 1);
        }
    }

    hosts
}

/// 生成新的自定义主机条目（带唯一 ID）。
pub fn new_custom_host_entry(label: Option<&str>, base_url: String) -> CustomHostEntry {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let suffix = stable_id(&format!("{base_url}:{nanos}"));
    let final_label = label
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| label_from_url_str(&base_url))
        .unwrap_or_else(|| base_url.clone());
    CustomHostEntry {
        id: format!("c_{suffix}"),
        label: final_label,
        base_url,
    }
}

/// 队尾为活跃主机。窗口名从主机 ID 推导，一次性链接从不进入保活池。
pub struct HostWindowPool {
    lru: VecDeque<String>,
    badges: HashMap<String, usize>,
    detached_seq: u64,
}

impl Default for HostWindowPool {
    fn default() -> Self {
        Self {
            lru: VecDeque::from([LOCAL_HOST_ID.to_owned()]),
            detached_seq: 0,
            badges: HashMap::new(),
        }
    }
}

impl HostWindowPool {
    pub fn active_host_id(&self) -> &str {
        self.lru.back().map(String::as_str).unwrap_or(LOCAL_HOST_ID)
    }

    pub fn active_window_label(&self) -> String {
        pool_window_label_for_host(self.active_host_id())
    }

    pub fn custom_windows(&self) -> Vec<String> {
        self.lru
            .iter()
            .filter(|id| id.starts_with("custom:"))
            .cloned()
            .collect()
    }

    pub fn badge(&self, id: &str) -> usize {
        self.badges.get(id).copied().unwrap_or(0)
    }

    pub fn set_badge(&mut self, id: &str, value: usize) -> bool {
        if self.badge(id) == value || !self.lru.iter().any(|item| item == id) {
            return false;
        }
        self.badges.insert(id.to_owned(), value);
        true
    }

    pub fn next_detached_label(&mut self, host_id: &str) -> String {
        self.detached_seq += 1;
        detached_window_label_for_host(host_id, self.detached_seq)
    }

    /// 窗口成功显示后再提交状态。始终保留本机，最多另外保留三台。
    pub fn activate(&mut self, host_id: &str) -> Option<String> {
        self.lru.retain(|id| id != host_id);
        self.lru.push_back(host_id.to_owned());
        if self.lru.len() <= MAX_KEPT_ALIVE_WINDOWS {
            return None;
        }
        let index = self.lru.iter().position(|id| id != LOCAL_HOST_ID)?;
        let id = self.lru.remove(index)?;
        self.badges.remove(&id);
        Some(pool_window_label_for_host(&id))
    }

    pub fn contains(&self, host_id: &str) -> bool {
        self.lru.iter().any(|id| id == host_id)
    }

    /// 提前打开的主机排在队首，最先被回收，不影响当前主机。没有空位时返回 `false`。
    pub fn keep_ready(&mut self, host_id: &str) -> bool {
        if self.contains(host_id) {
            return true;
        }
        if self.lru.len() >= MAX_KEPT_ALIVE_WINDOWS {
            return false;
        }
        self.lru.push_front(host_id.to_owned());
        true
    }

    pub fn remove_host(&mut self, host_id: &str) {
        if host_id != LOCAL_HOST_ID {
            self.badges.remove(host_id);
            self.lru.retain(|id| id != host_id);
        }
    }
}

pub fn is_allowed_host_url(url: &Url, allowed_origins: &[String]) -> bool {
    origin(url).is_some_and(|base| allowed_origins.contains(&base))
}

fn normalize_optional_origin(raw: &str) -> Option<String> {
    origin(&Url::parse(raw.trim()).ok()?)
}

fn label_from_url_str(raw: &str) -> Option<String> {
    let parsed = Url::parse(raw).ok()?;
    let host = parsed.host_str()?;
    if let Some(port) = parsed.port()
        && port != 8848
    {
        return Some(format!("{host}:{port}"));
    }
    Some(host.to_owned())
}

/// 稳定、无路径字符的 WebKit 资料标识，同一主机的独立窗口共享资料。
pub fn profile_id(host_id: &str) -> [u8; 16] {
    let digest = Sha256::digest(host_id.as_bytes());
    let mut id = [0u8; 16];
    id.copy_from_slice(&digest[..16]);
    id
}

pub fn stable_id(input: &str) -> String {
    let id = u128::from_be_bytes(profile_id(input));
    format!("{id:032x}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::client_dto::TransportModeDto;
    use crate::config::DaemonMode;

    #[test]
    fn parses_plain_urls_and_strips_one_time_exchange_code_from_persisted_origin() {
        let ParsedHostInput::WebUrl {
            base_url,
            one_time_login_url,
        } = parse_host_input("192.168.1.50:8848/ui/").expect("plain lan")
        else {
            panic!("web URL");
        };
        assert_eq!(base_url, "http://192.168.1.50:8848");
        assert!(one_time_login_url.is_none());
        let ParsedHostInput::WebUrl {
            base_url,
            one_time_login_url,
        } = parse_host_input(
            "https://studio.example:443/api/v1/web_access/exchange?code=test&extra=omit#fragment",
        )
        .expect("exchange")
        else {
            panic!("login URL");
        };
        assert_eq!(base_url, "https://studio.example");
        assert_eq!(
            one_time_login_url.expect("first navigation").query(),
            Some("code=test")
        );
        let config = new_custom_host_entry(None, base_url);
        let public_fields = serde_json::to_string(&config).expect("serialize");
        assert!(!public_fields.contains("code="));
        for invalid in [
            "javascript:alert(1)",
            "https://user:pass@example.com",
            "https://studio.example/other/web_access/exchange?code=x",
            "https://studio.example/api/v1/web_access/exchange?code=",
        ] {
            assert!(parse_host_input(invalid).is_err());
        }
    }

    #[test]
    fn pairing_uses_core_validation_and_never_trusts_a_public_lan_override() {
        let link = "cccc://pair?v=1&host_id=h_studio&pairing_id=p_1&pairing_code=c_9&base_url=https://studio.example&lan_url=http://192.168.1.9:8848&label=Mac+Studio&expires_at=2999-01-01T00:00:00Z";
        let ParsedHostInput::Pairing {
            qr_payload,
            suggested_label,
        } = parse_host_input(link).expect("deeplink")
        else {
            panic!("pairing");
        };
        let qr = PairingQr::parse(&qr_payload).expect("core accepts converted link");
        assert_eq!(qr.lan_url.as_deref(), Some("http://192.168.1.9:8848"));
        assert_eq!(suggested_label.as_deref(), Some("Mac Studio"));
        assert!(parse_host_input(&link.replace("2999", "2000")).is_err());
        assert!(parse_host_input(&link.replace("pair?", "pair-other?")).is_err());
        assert!(lan_origin("http://127.0.0.1:8848").is_none());
        assert!(lan_origin("https://public.example").is_none());
        let allowed = vec!["https://studio.example".to_owned()];
        for wrong in [
            "ccccshell://localhost/hosts.html",
            "tauri://localhost",
            "https://studio.example:444",
            "http://studio.example",
        ] {
            assert!(!is_allowed_host_url(
                &Url::parse(wrong).expect("URL"),
                &allowed
            ));
        }
    }

    #[test]
    fn build_host_list_keeps_single_host_clean_and_assigns_shortcuts_when_multi_host() {
        let mut cfg = PersistedShellConfig::default();
        let status = DaemonStatus {
            mode: DaemonMode::Auto,
            connection: ConnectionState::ConnectedExternal,
            base_url: Some("http://127.0.0.1:8848".into()),
            web_ui_url: Some("http://127.0.0.1:8848/ui/".into()),
            version: None,
            managed_pid: None,
            managed_port: None,
            sidecar_path: None,
            sidecar_log_path: String::new(),
            wake_shortcut: String::new(),
            last_error: None,
            logs_dir: "/tmp".into(),
        };
        let empty_needs = NeedsYouSnapshot::default();

        // 单主机：仅 1 项且不分配快捷键编号
        let single = build_host_list(&cfg, &status, Some("h_local"), &[], &empty_needs, "local");
        assert_eq!(single.len(), 1);
        assert_eq!(single[0].id, LOCAL_HOST_ID);
        assert!(single[0].active);
        assert_eq!(single[0].shortcut_index, None);

        // 加入重复的本机配对项 + 1 台远端配对 + 1 台自定义主机
        let paired = vec![
            HostViewDto {
                host_id: "h_local".into(),
                base_url: "http://127.0.0.1:8848".into(),
                lan_url: None,
                label: "Local Dup".into(),
                device_id: "d1".into(),
                scopes: vec![],
                status: HostStatusDto::Online,
                synced_at: None,
                relay_url: None,
                e2ee_fingerprint: None,
                transport_mode: TransportModeDto::Direct,
            },
            HostViewDto {
                host_id: "h_office".into(),
                base_url: "https://office.cccc.foo".into(),
                lan_url: Some("http://192.168.1.11:8848".into()),
                label: "Office Mac".into(),
                device_id: "d2".into(),
                scopes: vec![],
                status: HostStatusDto::Online,
                synced_at: None,
                relay_url: None,
                e2ee_fingerprint: None,
                transport_mode: TransportModeDto::Direct,
            },
        ];
        cfg.custom_hosts.push(CustomHostEntry {
            id: "c_lab".into(),
            label: "Lab Server".into(),
            base_url: "http://192.168.1.88:8848".into(),
        });

        cfg.custom_hosts.push(new_custom_host_entry(
            None,
            "http://192.168.1.11:8848".into(),
        ));
        let multi = build_host_list(
            &cfg,
            &status,
            Some("h_local"),
            &paired,
            &empty_needs,
            "paired:h_office",
        );
        assert_eq!(multi.len(), 3);
        assert_eq!(multi[0].id, LOCAL_HOST_ID);
        assert_eq!(multi[0].shortcut_index, Some(1));
        assert!(!multi[0].active);
        assert_eq!(multi[1].id, "paired:h_office");
        assert_eq!(multi[1].shortcut_index, Some(2));
        assert!(multi[1].active);
        assert_eq!(multi[2].id, "custom:c_lab");
        assert_eq!(multi[2].shortcut_index, Some(3));
        assert_eq!(
            multi[1].lan_url.as_deref(),
            Some("http://192.168.1.11:8848")
        );
        for port in 9000..9008 {
            cfg.custom_hosts.push(new_custom_host_entry(
                None,
                format!("http://127.0.0.1:{port}"),
            ));
        }
        let more = build_host_list(
            &cfg,
            &status,
            Some("h_local"),
            &paired,
            &empty_needs,
            "missing",
        );
        assert!(more[0].active);
        assert_eq!(more[8].shortcut_index, Some(9));
        assert_eq!(more[9].shortcut_index, None);
    }

    #[test]
    fn preloaded_hosts_never_replace_the_active_one() {
        let mut pool = HostWindowPool::default();
        pool.activate("custom:a");
        assert!(pool.keep_ready("custom:b"));
        assert!(pool.keep_ready("custom:c"));
        assert_eq!(pool.active_host_id(), "custom:a");
        assert!(!pool.keep_ready("custom:d"));
        assert!(!pool.contains("custom:d"));
        assert!(pool.keep_ready("custom:b"));
        assert_eq!(
            pool.activate("custom:d"),
            Some(pool_window_label_for_host("custom:c"))
        );
    }

    #[test]
    fn host_window_pool_evicts_least_recently_used_remote_above_cap_and_never_evicts_main() {
        let mut pool = HostWindowPool::default();
        for id in ["h1", "h2", "h3", "h1"] {
            assert!(pool.activate(id).is_none());
        }
        assert!(pool.set_badge("h2", 4));
        assert_eq!(pool.activate("h4"), Some(pool_window_label_for_host("h2")));
        assert_eq!(pool.badge("h2"), 0);
        assert!(!pool.set_badge("h2", 5));
        assert!(pool.lru.iter().any(|id| id == LOCAL_HOST_ID));
        assert_eq!(pool.active_host_id(), "h4");
    }
}
