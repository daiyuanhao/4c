//! Mac 桌面应用更新。只有原生菜单与用户确认可以安装，网页命令只查询版本。
mod restart;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::menu::{CheckMenuItem, MenuItem};
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::{Mutex, oneshot};

use crate::AppState;
use crate::client_bridge::EVENT_UPDATE_AVAILABLE;
use crate::config::PersistedShellConfig;
use crate::tray::{MENU_CHECK_UPDATES, MENU_UPDATE_NOTIFICATIONS};
pub(crate) use restart::{Workspace, restore_workspace};

pub const NOTIFICATION_ID: i32 = 0x3443_5550;
const INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
const CHECK: &str = "检查更新…";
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
    waiting: AtomicBool,
    cancel: tokio::sync::Notify,
}

impl Updates {
    pub fn new(app: &AppHandle, config: &PersistedShellConfig) -> tauri::Result<Self> {
        Ok(Self {
            check: MenuItem::with_id(app, MENU_CHECK_UPDATES, CHECK, true, None::<&str>)?,
            notifications: CheckMenuItem::with_id(
                app,
                MENU_UPDATE_NOTIFICATIONS,
                "更新通知",
                true,
                config.update_notifications_enabled,
                None::<&str>,
            )?,
            ready: Mutex::default(),
            waiting: AtomicBool::new(false),
            cancel: tokio::sync::Notify::new(),
        })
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
    if !configured(&app) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            if app.state::<AppState>().quitting.load(Ordering::SeqCst) {
                return;
            }
            run(&app, Trigger::Scheduled).await;
        }
    });
}

pub fn manual_check(app: &AppHandle) {
    let updates = app.state::<Updates>();
    if updates.waiting.swap(false, Ordering::SeqCst) {
        updates.menu("已取消等待", false);
        updates.cancel.notify_one();
        return;
    }
    open_update(app, &app.state::<AppState>());
}

pub fn open_update(app: &AppHandle, state: &AppState) {
    crate::workspace_switcher::show_and_focus_active(app, state);
    // 旧通知不应取消已确认的等待，也不能代替安装确认。
    if !app.state::<Updates>().waiting.load(Ordering::SeqCst) {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move { run(&handle, Trigger::Manual).await });
    }
}

pub fn toggle_notifications(app: &AppHandle, state: &AppState) {
    let updates = app.state::<Updates>();
    let (enabled, saved) = {
        let mut cfg = state.config.lock().unwrap_or_else(|p| p.into_inner());
        let next = !cfg.persisted.update_notifications_enabled;
        let saved = cfg.update(|prefs| {
            prefs.update_notifications_enabled = next;
            Ok(())
        });
        (cfg.persisted.update_notifications_enabled, saved)
    };
    if saved.is_err() {
        message(app, "无法保存更新通知设置，请检查配置目录权限。");
    }
    let _ = updates.notifications.set_checked(enabled);
    if !updates.waiting.load(Ordering::SeqCst)
        && let Ok(ready) = updates.ready.try_lock()
    {
        reset_menu(&updates, ready.as_ref(), enabled);
    }
}

fn reset_menu(updates: &Updates, ready: Option<&Update>, enabled: bool) {
    if let Some(update) = ready.filter(|_| enabled) {
        updates.menu(&format!("更新至 4C {}…", update.version), true);
    } else {
        updates.menu(CHECK, true);
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Trigger {
    Scheduled,
    Manual,
}

fn should_notify(config: &PersistedShellConfig, version: &str) -> bool {
    config.update_notifications_enabled && config.last_update_notice.as_deref() != Some(version)
}

fn notify_ready(app: &AppHandle, state: &AppState, version: &str) {
    let mut cfg = state.config.lock().unwrap_or_else(|p| p.into_inner());
    if !should_notify(&cfg.persisted, version) {
        return;
    }
    // 不自动弹出可由回车确认的模态框。点击通知后才进入原生安装确认。
    let notice = app
        .notification()
        .builder()
        .id(NOTIFICATION_ID)
        .title(format!("4C {version} 已下载"))
        .body("点按查看更新，或稍后从 4C 菜单重启并更新。")
        .show();
    if notice.is_ok() {
        cfg.persisted.last_update_notice = Some(version.to_owned());
        let _ = cfg.save();
    }
}

async fn run(app: &AppHandle, trigger: Trigger) {
    let updates = app.state::<Updates>();
    let Ok(mut ready) = updates.ready.try_lock() else {
        return;
    };
    let state = app.state::<AppState>();
    let manual = trigger == Trigger::Manual;
    if trigger == Trigger::Scheduled || ready.is_none() {
        updates.menu("正在检查更新…", false);
        match fetch(app).await {
            Ok(Some(update)) => {
                updates.menu("正在下载更新…", false);
                if let Err(error) = prepare(app, &update).await {
                    *ready = None;
                    if manual {
                        message(app, error);
                    }
                    updates.menu(CHECK, true);
                    return;
                }
                *ready = Some(update);
            }
            Ok(None) => {
                *ready = None;
                if let Ok(path) = bundle_path(app) {
                    let _ = std::fs::remove_file(path);
                }
                if manual {
                    message(
                        app,
                        &format!("4C {} 已是最新版本。", app.package_info().version),
                    );
                }
                updates.menu(CHECK, true);
                return;
            }
            Err(error) => {
                if manual {
                    message(app, error);
                }
                reset_menu(
                    &updates,
                    ready.as_ref(),
                    updates.notifications.is_checked().unwrap_or(false),
                );
                return;
            }
        }
    }
    let Some(update) = ready.as_ref() else { return };
    if state.quitting.load(Ordering::SeqCst) {
        return;
    }
    if manual {
        updates.menu("更新已就绪", false);
        if let Err(reason) = restart::confirm_install(app, &state, &updates, update).await {
            message(app, reason);
            *ready = None;
        }
    } else {
        notify_ready(app, &state, &update.version);
    }
    let enabled = state
        .config
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .persisted
        .update_notifications_enabled;
    reset_menu(&updates, ready.as_ref(), enabled);
}

fn show_dialog(
    app: &AppHandle,
    title: String,
    text: &str,
    buttons: MessageDialogButtons,
    reply: impl FnOnce(bool) + Send + 'static,
) {
    let handle = app.clone();
    let text = text.to_owned();
    let _ = app.run_on_main_thread(move || {
        let state = handle.state::<AppState>();
        let label = state.pool().active_window_label();
        let Some(parent) = handle.get_webview_window(&label) else {
            return;
        };
        if !parent.is_visible().unwrap_or(false) {
            crate::workspace_switcher::show_and_focus_active(&handle, &state);
        }
        handle
            .dialog()
            .message(text)
            .title(title)
            .parent(&parent)
            .buttons(buttons)
            .show(reply);
    });
}

fn message(app: &AppHandle, text: &str) {
    show_dialog(
        app,
        "4C 更新".into(),
        text,
        MessageDialogButtons::OkCustom("好".into()),
        |_| {},
    );
}

async fn confirm(app: &AppHandle, title: String, body: &str, action: &str) -> bool {
    let (tx, rx) = oneshot::channel();
    show_dialog(
        app,
        title,
        body,
        MessageDialogButtons::OkCancelCustom(action.into(), "稍后".into()),
        move |ok| {
            let _ = tx.send(ok);
        },
    );
    rx.await.unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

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
