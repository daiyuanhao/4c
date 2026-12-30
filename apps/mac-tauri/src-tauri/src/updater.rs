//! Mac 桌面应用更新。只有原生菜单与用户确认可以安装，网页命令只查询版本。
mod backend;
mod card;
mod restart;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::menu::{CheckMenuItem, MenuItem};
use tauri::{AppHandle, Emitter, Manager, Url, Webview, Wry};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

use crate::AppState;
use crate::client_bridge::EVENT_UPDATE_AVAILABLE;
use crate::config::PersistedShellConfig;
use crate::tray::{MENU_CHECK_UPDATES, MENU_UPDATE_NOTIFICATIONS};
pub(crate) use card::LABEL_PREFIX as CARD_LABEL_PREFIX;
use card::{Offered, View};
pub(crate) use restart::{Workspace, restore_workspace};

const INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
pub(super) fn check_menu_label() -> &'static str {
    crate::i18n::pick("Check for Updates…", "检查更新…")
}

fn auto_update_menu_label() -> &'static str {
    crate::i18n::pick("Check for Updates Automatically", "自动检查更新")
}
const UNCONFIGURED: &str = "此版本未启用自动更新。请从 4C 官网下载新版。";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct UpdateCheckResult {
    pub configured: bool,
    pub available: bool,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub message: String,
}

pub(crate) struct Updates {
    pub check: MenuItem<Wry>,
    pub notifications: CheckMenuItem<Wry>,
    // 串行化定时检查、手动检查、确认和安装。菜单与托盘共用同一个实例。
    ready: Mutex<Option<Update>>,
    backend: std::sync::Mutex<Option<backend::Offer>>,
    card: std::sync::Mutex<card::Card>,
    /// 重新打开自动更新时立即检查一次。
    wake: tokio::sync::Notify,
    waiting: AtomicBool,
    cancel: tokio::sync::Notify,
}

impl Updates {
    pub fn new(app: &AppHandle, config: &PersistedShellConfig) -> tauri::Result<Self> {
        Ok(Self {
            check: MenuItem::with_id(
                app,
                MENU_CHECK_UPDATES,
                check_menu_label(),
                true,
                None::<&str>,
            )?,
            notifications: CheckMenuItem::with_id(
                app,
                MENU_UPDATE_NOTIFICATIONS,
                auto_update_menu_label(),
                true,
                config.update_notifications_enabled,
                None::<&str>,
            )?,
            ready: Mutex::default(),
            backend: std::sync::Mutex::default(),
            card: std::sync::Mutex::default(),
            wake: tokio::sync::Notify::new(),
            waiting: AtomicBool::new(false),
            cancel: tokio::sync::Notify::new(),
        })
    }

    fn backend(&self) -> std::sync::MutexGuard<'_, Option<backend::Offer>> {
        self.backend.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn card(&self) -> std::sync::MutexGuard<'_, card::Card> {
        self.card.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn menu(&self, title: &str, enabled: bool) {
        let _ = self.check.set_text(title);
        let _ = self.check.set_enabled(enabled);
    }
}

fn configured(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|cfg| cfg.get("pubkey"))
        .and_then(|value| value.as_str())
        .is_some_and(|key| !key.trim().is_empty() && !key.trim().starts_with("PLACEHOLDER"))
}

async fn fetch(app: &AppHandle) -> Result<Option<Update>, &'static str> {
    if !configured(app) {
        return Err(UNCONFIGURED);
    }
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|_| "无法启动更新检查。")?;
    let result = tokio::time::timeout(Duration::from_secs(20), updater.check())
        .await
        .map_err(|_| "检查更新超时，请稍后再试。")?
        .map_err(|_| "无法检查更新，请稍后再试。")?;
    if let Some(update) = &result
        && (update.download_url.scheme() != "https" || update.signature.is_empty())
    {
        return Err("更新包缺少安全下载地址或签名。");
    }
    Ok(result)
}

pub async fn check_for_updates(app: &AppHandle) -> UpdateCheckResult {
    let checked = fetch(app).await;
    let latest = checked
        .as_ref()
        .ok()
        .and_then(|v| v.as_ref())
        .map(|v| v.version.clone());
    let result = UpdateCheckResult {
        configured: configured(app),
        current_version: app.package_info().version.to_string(),
        available: latest.is_some(),
        latest_version: latest,
        message: match checked {
            Ok(Some(update)) => format!("发现新版本 v{}", update.version),
            Ok(None) => "当前已是最新版本。".into(),
            Err(reason) => reason.into(),
        },
    };
    if result.available
        && app
            .state::<Updates>()
            .notifications
            .is_checked()
            .unwrap_or(false)
    {
        let _ = app.emit(EVENT_UPDATE_AVAILABLE, &result);
    }
    result
}

fn bundle_path(app: &AppHandle) -> Result<PathBuf, &'static str> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join("4C-update.app.tar.gz"))
        .map_err(|_| "无法访问更新缓存。")
}

/// 同一版本跨启动复用缓存，也必须按本次检查的签名和版本重新验证。
async fn prepare(app: &AppHandle, update: &Update) -> Result<(), &'static str> {
    let path = bundle_path(app)?;
    if let Ok(cached) = std::fs::read(&path)
        && update.verify(&cached).is_ok()
    {
        return Ok(());
    }
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|_| "下载或签名验证失败，当前版本没有更改。")?;
    let dir = path.parent().ok_or("无法访问更新缓存。")?;
    std::fs::create_dir_all(dir).map_err(|_| "无法创建更新缓存。")?;
    let temp = path.with_extension("part");
    std::fs::write(&temp, bytes)
        .and_then(|_| std::fs::rename(&temp, &path))
        .map_err(|_| "无法保存更新包，请检查可用空间。")
}

pub fn start(app: AppHandle) {
    backend::watch(app.clone());
    if !configured(&app) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let updates = app.state::<Updates>();
        let mut interval = tokio::time::interval(INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                _ = interval.tick() => {}
                _ = updates.wake.notified() => {}
            }
            if app.state::<AppState>().quitting.load(Ordering::SeqCst) {
                return;
            }
            if automatic(&app) {
                run(&app, Trigger::Scheduled).await;
            }
        }
    });
}

pub fn manual_check(app: &AppHandle) {
    let updates = app.state::<Updates>();
    if updates.waiting.swap(false, Ordering::SeqCst) {
        updates.menu(crate::i18n::pick("Wait Cancelled", "已取消等待"), false);
        updates.cancel.notify_one();
        return;
    }
    crate::workspace_switcher::show_and_focus_active(app, &app.state::<AppState>());
    let handle = app.clone();
    tauri::async_runtime::spawn(async move { run(&handle, Trigger::Manual).await });
}

/// 用户在卡片上点了更新。
fn accept(app: &AppHandle, what: Offered) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move { run(&handle, Trigger::Accepted(what)).await });
}

/// 「稍后」只针对这个版本，更新的版本仍会提醒。
fn postpone(app: &AppHandle, what: Offered) {
    let state = app.state::<AppState>();
    let mut cfg = state.config.lock().unwrap_or_else(|p| p.into_inner());
    match what {
        Offered::App(version, _) => cfg.persisted.last_update_notice = Some(version),
        Offered::Backend(key) => cfg.persisted.last_backend_notice = Some(key),
    }
    let _ = cfg.save();
}

fn automatic(app: &AppHandle) -> bool {
    app.state::<AppState>()
        .config
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .persisted
        .update_notifications_enabled
}

pub fn toggle_automatic(app: &AppHandle) {
    set_automatic(app, !automatic(app));
}

/// 关闭后不再自动检查、下载或提醒，仍可从菜单手动检查。
fn set_automatic(app: &AppHandle, enabled: bool) {
    let updates = app.state::<Updates>();
    let saved = {
        let state = app.state::<AppState>();
        let mut cfg = state.config.lock().unwrap_or_else(|p| p.into_inner());
        cfg.update(|prefs| {
            prefs.update_notifications_enabled = enabled;
            if enabled {
                prefs.last_update_notice = None;
                prefs.last_backend_notice = None;
            }
            Ok(())
        })
    };
    let enabled = automatic(app);
    let _ = updates.notifications.set_checked(enabled);
    if saved.is_err() {
        card::message(app, "没有保存成功", "请检查 4C 配置目录的权限。");
        return;
    }
    for window in app.webview_windows().values() {
        let _ = window.eval(page_script(enabled, None));
    }
    if enabled {
        updates.wake.notify_waiters();
        return;
    }
    card::withdraw_offer(app);
    *updates.backend() = None;
    if !updates.waiting.load(Ordering::SeqCst) && updates.ready.try_lock().is_ok() {
        updates.menu(check_menu_label(), true);
    }
    card::brief(app, "已关闭自动更新".into(), "可在「4C」菜单中重新打开。");
}

/// 让网页自己的更新卡片跟随这里的开关。本机后台的新版由 4C 提醒，网页不再重复。
fn page_script(enabled: bool, mac_version: Option<&str>) -> String {
    let value = if enabled { "on" } else { "off" };
    let mut script = format!(
        "document.documentElement && (document.documentElement.dataset.updateNotices = '{value}');"
    );
    if let Some(version) = mac_version {
        script.push_str(&format!(
            "if(document.documentElement){{ const d=document.documentElement.dataset; d.shellUpdates=''; d.macAppVersion={}; window.dispatchEvent(new Event('cccc-mac-version')); }}",
            serde_json::json!(version)
        ));
    }
    script
}

pub fn sync_page(webview: &Webview, url: &Url) {
    if webview.label().starts_with(CARD_LABEL_PREFIX) {
        return;
    }
    let local = webview.label() == crate::hosts::MAIN_WINDOW_LABEL
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    let app = webview.app_handle();
    let version = local.then(|| app.package_info().version.to_string());
    let _ = webview.eval(page_script(automatic(app), version.as_deref()));
}

fn reset_menu(updates: &Updates, ready: Option<&Update>) {
    if let Some(update) = ready {
        let label = if crate::i18n::is_zh() {
            format!("更新至 4C {}…", update.version)
        } else {
            format!("Update to 4C {}…", update.version)
        };
        updates.menu(&label, true);
    } else if let Some(offer) = updates.backend().as_ref() {
        let label = if crate::i18n::is_zh() {
            format!("更新 CCCC 至 {}…", offer.version)
        } else {
            format!("Update CCCC to {}…", offer.version)
        };
        updates.menu(&label, true);
    } else {
        updates.menu(check_menu_label(), true);
    }
}

#[derive(Clone, PartialEq)]
enum Trigger {
    Scheduled,
    Manual,
    Accepted(Offered),
}

fn should_notify(config: &PersistedShellConfig, version: &str) -> bool {
    config.update_notifications_enabled && config.last_update_notice.as_deref() != Some(version)
}

fn offer_text(paired: bool) -> (&'static str, &'static str) {
    if paired {
        (
            "同时更新 4C 和本机后台。智能体继续运行，页面会短暂断开，终端可能关闭。",
            "一起更新",
        )
    } else {
        ("更新 4C 并重新打开。单独运行的后台保持不变。", "更新 4C")
    }
}

async fn notify_ready(app: &AppHandle, state: &AppState, version: &str) {
    let wanted = {
        let cfg = state.config.lock().unwrap_or_else(|p| p.into_inner());
        should_notify(&cfg.persisted, version)
    };
    if wanted {
        let pair = backend::plan(app, version).await;
        if !automatic(app) || state.quitting.load(Ordering::SeqCst) {
            return;
        }
        let (body, button) = offer_text(pair.is_some());
        let view = View {
            title: format!("4C {version} 可以更新"),
            body: body.into(),
            yes: Some(button),
            ..Default::default()
        };
        card::offer(app, view, Offered::App(version.to_owned(), pair));
    }
}

async fn run(app: &AppHandle, trigger: Trigger) {
    let updates = app.state::<Updates>();
    // 已点过「更新」的不能因为后台正好在检查而丢掉。
    let mut ready = if matches!(trigger, Trigger::Accepted(_)) {
        updates.ready.lock().await
    } else {
        let Ok(ready) = updates.ready.try_lock() else {
            return;
        };
        ready
    };
    proceed(app, &updates, &mut ready, trigger).await;
    reset_menu(&updates, ready.as_ref());
    card::clear_busy(app);
}

async fn proceed(app: &AppHandle, updates: &Updates, ready: &mut Option<Update>, trigger: Trigger) {
    let state = app.state::<AppState>();
    let accepted = matches!(trigger, Trigger::Accepted(_));
    let manual = trigger != Trigger::Scheduled;
    if let Trigger::Accepted(Offered::Backend(key)) = &trigger {
        if !backend::update(app, Some(key)).await {
            card::message(app, "未找到这次后台更新", "请重新检查更新。");
        }
        return;
    }
    if manual && !accepted {
        card::busy(app, "正在检查更新…".into());
    }
    if let Trigger::Accepted(Offered::App(version, _)) = &trigger
        && ready.as_ref().is_none_or(|u| u.version != *version)
    {
        card::message(app, "更新版本已变化", "请重新检查更新。");
        return;
    }
    if manual && ready.is_none() && updates.backend().is_some() && backend::update(app, None).await
    {
        return;
    }
    if trigger == Trigger::Scheduled || ready.is_none() {
        updates.menu(
            crate::i18n::pick("Checking for Updates…", "正在检查更新…"),
            false,
        );
        match fetch(app).await {
            Ok(Some(update)) => {
                updates.menu(
                    crate::i18n::pick("Downloading Update…", "正在下载更新…"),
                    false,
                );
                if manual {
                    card::busy(app, format!("正在下载 4C {}…", update.version));
                }
                if let Err(error) = prepare(app, &update).await {
                    *ready = None;
                    if manual {
                        card::message(app, "没有下载成功", error);
                    }
                    return;
                }
                *ready = Some(update);
            }
            Ok(None) => {
                *ready = None;
                if let Ok(path) = bundle_path(app) {
                    let _ = std::fs::remove_file(path);
                }
                if manual && !backend::update(app, None).await {
                    let status = state.sidecar.status();
                    let shell = app.package_info().version.to_string();
                    let detail = match status.version {
                        Some(version) if version != shell => {
                            format!("当前后台为 {version}，请在「全部设置 → 更新」中单独检查。")
                        }
                        Some(_) => format!("4C 和当前后台均为 {shell}。"),
                        None => format!("4C {shell}。未确认后台版本。"),
                    };
                    card::brief(app, "4C 应用已是最新版本".into(), &detail);
                }
                return;
            }
            Err(error) => {
                if manual && !backend::update(app, None).await {
                    card::message(app, "没有检查成功", error);
                }
                return;
            }
        }
    }
    let Some(update) = ready.as_ref() else { return };
    if state.quitting.load(Ordering::SeqCst) {
        return;
    }
    if manual {
        updates.menu(crate::i18n::pick("Update Ready", "更新已就绪"), false);
        let pair = match trigger {
            Trigger::Accepted(Offered::App(_, pair)) => pair,
            _ => backend::plan(app, &update.version).await,
        };
        if let Err(reason) =
            restart::confirm_install(app, &state, updates, update, accepted, pair).await
        {
            card::message(app, "这次没有更新", reason);
            *ready = None;
        }
    } else if automatic(app) {
        notify_ready(app, &state, &update.version).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn consent_names_the_update_scope_and_only_local_pages_receive_the_app_version() {
        assert_eq!(offer_text(true).1, "一起更新");
        assert!(offer_text(true).0.contains("本机后台"));
        assert_eq!(offer_text(false).1, "更新 4C");
        assert!(!page_script(true, None).contains("macAppVersion"));
        let script = page_script(false, Some("1.2.3"));
        assert!(script.contains(r#"macAppVersion="1.2.3""#));
        assert!(script.contains("cccc-mac-version"));
        assert!(script.contains("updateNotices = 'off'"));
    }

    #[test]
    fn update_notices_are_independent_and_persisted() {
        let mut prefs: PersistedShellConfig =
            serde_json::from_str(r#"{"notifications_enabled":false}"#).expect("旧配置");
        assert!(should_notify(&prefs, "1.0.1"));
        prefs.notifications_enabled = true;
        prefs.update_notifications_enabled = false;
        let data = serde_json::to_string(&prefs).expect("保存");
        let restored = serde_json::from_str(&data).expect("重新加载");
        assert!(!should_notify(&restored, "1.0.1"));
        assert!(restored.notifications_enabled);
    }

    #[test]
    fn later_suppresses_only_the_announced_version() {
        let prefs = PersistedShellConfig {
            last_update_notice: Some("1.0.1".into()),
            ..Default::default()
        };
        assert!(!should_notify(&prefs, "1.0.1"));
        assert!(should_notify(&prefs, "1.0.2"));
    }
}
