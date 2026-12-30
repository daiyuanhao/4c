//! macOS 菜单栏（Tray）：展示 `needs-you` 待处理计数、多主机快切、daemon 状态与高频快捷操作。
//!
//! 单主机零负担：只有本机 CCCC 时仅在菜单中放一个克制的「添加主机…」；
//! 一旦存在 ≥ 2 台主机，自动平铺全部主机（当前打勾 + 待处理数），点击即秒切并拉起窗口。

use std::sync::{Arc, Mutex};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

use crate::app_menu::format_host_menu_label;
use crate::client_bridge::NeedsYouSnapshot;
use crate::config::DaemonMode;
use crate::hosts::{MENU_ADD_HOST, MENU_MANAGE_HOSTS, WorkspaceHost, menu_id_for_host};
use crate::sidecar::{ConnectionState, DaemonStatus};
use crate::tray_icon::{detect_dark_menu_bar, render_tray_icon};

pub const TRAY_ID: &str = "cccc-main-tray";

pub const MENU_OPEN_MAIN: &str = "open_main";
pub const MENU_NEEDS_YOU: &str = "status_needs_you";
pub const MENU_DAEMON_STATUS: &str = "status_daemon";
pub const MENU_MODE_AUTO: &str = "mode_auto";
pub const MENU_MODE_EXTERNAL: &str = "mode_external";
pub const MENU_MODE_MANAGED: &str = "mode_managed";
pub const MENU_RESTART_DAEMON: &str = "restart_daemon";
pub const MENU_OPEN_LOGS: &str = "open_logs";
pub const MENU_TOGGLE_NOTIFICATIONS: &str = "toggle_notifications";
pub const MENU_TOGGLE_KEEP_IN_TRAY: &str = "toggle_keep_in_tray";
pub const MENU_TEST_NOTIFICATION: &str = "test_notification";
pub const MENU_HIDE_TRAY: &str = "hide_tray";
pub const MENU_CHECK_UPDATES: &str = "check_updates";
pub const MENU_UPDATE_NOTIFICATIONS: &str = "update_notifications";
pub const MENU_QUIT: &str = "quit_app";

struct TrayHandles {
    tray: TrayIcon<Wry>,
    app: AppHandle,
    status: DaemonStatus,
    needs_you: NeedsYouSnapshot,
    hosts: Vec<WorkspaceHost>,
    notifications_enabled: bool,
    keep_in_tray_on_close: bool,
    last_icon_state: Option<(usize, bool)>,
    last_menu_signature: String,
}

/// 菜单栏状态控制器，封装动态计数、多主机切换与状态文案刷新。
#[derive(Clone, Default)]
pub struct TrayController {
    handles: Arc<Mutex<Option<TrayHandles>>>,
}

impl TrayController {
    pub fn new() -> Self {
        Self::default()
    }

    /// 菜单动作已由应用统一监听，Tauri 托盘再次注册会让同一事件执行两次。
    pub fn setup<G>(
        &self,
        app: &AppHandle,
        initial_status: &DaemonStatus,
        initial_hosts: Vec<WorkspaceHost>,
        notifications_enabled: bool,
        keep_in_tray_on_close: bool,
        on_activate: G,
    ) -> tauri::Result<()>
    where
        G: Fn(&AppHandle) + Send + Sync + 'static,
    {
        let needs_you = NeedsYouSnapshot::default();
        let menu = build_tray_menu(
            app,
            initial_status,
            &needs_you,
            &initial_hosts,
            notifications_enabled,
            keep_in_tray_on_close,
        )?;
        let initial_signature = menu_signature(
            initial_status,
            &needs_you,
            &initial_hosts,
            notifications_enabled,
            keep_in_tray_on_close,
        );

        let initial_dark = detect_dark_menu_bar();
        let initial_icon = render_tray_icon(0, initial_dark);
        let tray = TrayIconBuilder::with_id(TRAY_ID)
            .icon_templated(initial_icon.image)
            .tooltip("4C")
            .menu(&menu)
            .show_menu_on_left_click(true)
            .on_tray_icon_event(move |tray, event| {
                if let TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                } = event
                {
                    on_activate(tray.app_handle());
                } else if let TrayIconEvent::Click {
                    button: MouseButton::Middle,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    on_activate(tray.app_handle());
                }
            })
            .build(app)?;

        let mut guard = self.lock();
        *guard = Some(TrayHandles {
            tray,
            app: app.clone(),
            status: initial_status.clone(),
            needs_you,
            hosts: initial_hosts,
            notifications_enabled,
            keep_in_tray_on_close,
            last_icon_state: Some((0, initial_dark)),
            last_menu_signature: initial_signature,
        });
        Ok(())
    }

    pub fn update_preferences(&self, notifications_enabled: bool, keep_in_tray_on_close: bool) {
        let mut guard = self.lock();
        let Some(handles) = guard.as_mut() else {
            return;
        };
        handles.notifications_enabled = notifications_enabled;
        handles.keep_in_tray_on_close = keep_in_tray_on_close;
        rebuild_menu_if_changed(handles);
    }

    /// 刷新托盘中的多主机平铺列表（仅在内容变化时重建菜单）。
    pub fn update_hosts(&self, hosts: &[WorkspaceHost]) {
        let mut guard = self.lock();
        let Some(handles) = guard.as_mut() else {
            return;
        };
        handles.hosts = hosts.to_vec();
        rebuild_menu_if_changed(handles);
    }

    /// 隐藏或重新显示顶部菜单栏图标（允许用户主动关闭菜单栏常驻）。
    pub fn set_visible(&self, visible: bool) {
        let guard = self.lock();
        if let Some(handles) = guard.as_ref() {
            let _ = handles.tray.set_visible(visible);
        }
    }

    /// 刷新菜单栏待处理角标计数与文案。
    pub fn update_needs_you(&self, snapshot: &NeedsYouSnapshot) {
        let mut guard = self.lock();
        let Some(handles) = guard.as_mut() else {
            return;
        };

        // 待处理数字直接渲染在 Chet 图标右上角蓝色圆形角标上，移除图标旁冗余纯文本数字
        let _ = handles.tray.set_title(Some(String::new()));
        let dark_menu_bar = if snapshot.urgent_count > 0 {
            detect_dark_menu_bar()
        } else {
            false
        };
        let next_icon_state = (snapshot.urgent_count, dark_menu_bar);
        if handles.last_icon_state != Some(next_icon_state) {
            let rendered = render_tray_icon(snapshot.urgent_count, dark_menu_bar);
            if rendered.is_template {
                let _ = handles.tray.set_icon_templated(Some(rendered.image));
            } else {
                let _ = handles.tray.set_icon(Some(rendered.image));
            }
            handles.last_icon_state = Some(next_icon_state);
        }

        let tooltip = format_tray_tooltip(snapshot, crate::i18n::ui_lang());
        let _ = handles.tray.set_tooltip(Some(tooltip));

        handles.needs_you = snapshot.clone();
        rebuild_menu_if_changed(handles);
    }

    /// 刷新菜单栏中的 daemon 连接状态与模式勾选状态。
    pub fn update_daemon_status(&self, status: &DaemonStatus) {
        let mut guard = self.lock();
        let Some(handles) = guard.as_mut() else {
            return;
        };
        handles.status = status.clone();
        rebuild_menu_if_changed(handles);
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<TrayHandles>> {
        match self.handles.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }
}

fn rebuild_menu_if_changed(handles: &mut TrayHandles) {
    let next_sig = menu_signature(
        &handles.status,
        &handles.needs_you,
        &handles.hosts,
        handles.notifications_enabled,
        handles.keep_in_tray_on_close,
    );
    if next_sig == handles.last_menu_signature {
        return;
    }
    if let Ok(menu) = build_tray_menu(
        &handles.app,
        &handles.status,
        &handles.needs_you,
        &handles.hosts,
        handles.notifications_enabled,
        handles.keep_in_tray_on_close,
    ) {
        let _ = handles.tray.set_menu(Some(menu));
        handles.last_menu_signature = next_sig;
    }
}

fn build_tray_menu(
    app: &AppHandle,
    status: &DaemonStatus,
    needs_you: &NeedsYouSnapshot,
    hosts: &[WorkspaceHost],
    notifications_enabled: bool,
    keep_in_tray_on_close: bool,
) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;

    let open_main = MenuItem::with_id(
        app,
        MENU_OPEN_MAIN,
        crate::i18n::pick("Open 4C Window", "打开 4C 主窗口"),
        true,
        Some("CommandOrControl+Shift+C"),
    )?;
    let needs_you_item = MenuItem::with_id(
        app,
        MENU_NEEDS_YOU,
        format_needs_you_summary(needs_you),
        true,
        None::<&str>,
    )?;
    let daemon_status_item = MenuItem::with_id(
        app,
        MENU_DAEMON_STATUS,
        daemon_status_text(status),
        false,
        None::<&str>,
    )?;

    menu.append(&open_main)?;
    menu.append(&needs_you_item)?;
    menu.append(&daemon_status_item)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;

    // 主机切换区：单主机仅提供克制的「添加主机…」；≥ 2 台直接平铺所有主机 + 「管理主机…」
    let multi_host = hosts.len() > 1;
    if multi_host {
        for host in hosts {
            let item = MenuItem::with_id(
                app,
                menu_id_for_host(&host.id),
                format_host_menu_label(host, true),
                true,
                None::<&str>,
            )?;
            menu.append(&item)?;
        }
    }
    menu.append(&MenuItem::with_id(
        app,
        MENU_ADD_HOST,
        crate::i18n::pick("Add Host…", "添加主机…"),
        true,
        None::<&str>,
    )?)?;
    if multi_host {
        menu.append(&MenuItem::with_id(
            app,
            MENU_MANAGE_HOSTS,
            crate::i18n::pick("Manage Hosts…", "管理主机…"),
            true,
            None::<&str>,
        )?)?;
    }

    menu.append(&PredefinedMenuItem::separator(app)?)?;

    let mode_auto_item = MenuItem::with_id(
        app,
        MENU_MODE_AUTO,
        mode_label(DaemonMode::Auto, status.mode),
        true,
        None::<&str>,
    )?;
    let mode_external_item = MenuItem::with_id(
        app,
        MENU_MODE_EXTERNAL,
        mode_label(DaemonMode::External, status.mode),
        true,
        None::<&str>,
    )?;
    let mode_managed_item = MenuItem::with_id(
        app,
        MENU_MODE_MANAGED,
        mode_label(DaemonMode::ManagedSidecar, status.mode),
        true,
        None::<&str>,
    )?;
    let mode_submenu = Submenu::with_items(
        app,
        crate::i18n::pick("Local Backend", "本机后台"),
        true,
        &[&mode_auto_item, &mode_external_item, &mode_managed_item],
    )?;

    let notifications_item = MenuItem::with_id(
        app,
        MENU_TOGGLE_NOTIFICATIONS,
        toggle_label(
            crate::i18n::pick("Desktop Notifications", "桌面通知"),
            notifications_enabled,
        ),
        true,
        None::<&str>,
    )?;
    let keep_in_tray_item = MenuItem::with_id(
        app,
        MENU_TOGGLE_KEEP_IN_TRAY,
        toggle_label(
            crate::i18n::pick("Keep in Menu Bar on Close", "关闭窗口时保留菜单栏"),
            keep_in_tray_on_close,
        ),
        true,
        None::<&str>,
    )?;
    let test_notification = MenuItem::with_id(
        app,
        MENU_TEST_NOTIFICATION,
        crate::i18n::pick("Send Test Notification", "发送测试通知"),
        true,
        None::<&str>,
    )?;
    let hide_tray = MenuItem::with_id(
        app,
        MENU_HIDE_TRAY,
        crate::i18n::pick("Hide Menu Bar Icon", "关闭菜单栏图标（不退出主窗口）"),
        true,
        None::<&str>,
    )?;
    let updates = app.state::<crate::updater::Updates>();
    let notify_submenu = Submenu::with_items(
        app,
        crate::i18n::pick("Notifications & Menu Bar", "通知与菜单栏"),
        true,
        &[
            &notifications_item,
            &updates.notifications,
            &keep_in_tray_item,
            &test_notification,
            &hide_tray,
        ],
    )?;

    let restart_item = MenuItem::with_id(
        app,
        MENU_RESTART_DAEMON,
        match status.mode {
            DaemonMode::ManagedSidecar => {
                crate::i18n::pick("Restart Standalone Backend", "重启独立后台")
            }
            _ => crate::i18n::pick("Reconnect Backend", "重新连接后台"),
        },
        status.mode != DaemonMode::External,
        None::<&str>,
    )?;
    let open_logs = MenuItem::with_id(
        app,
        MENU_OPEN_LOGS,
        crate::i18n::pick("Open Logs Folder", "打开日志目录"),
        true,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(
        app,
        MENU_QUIT,
        crate::i18n::pick("Quit 4C", "退出 4C"),
        true,
        Some("CommandOrControl+Q"),
    )?;

    menu.append(&notify_submenu)?;
    menu.append(&mode_submenu)?;
    menu.append(&restart_item)?;
    menu.append(&open_logs)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&updates.check)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&quit)?;

    Ok(menu)
}

fn menu_signature(
    status: &DaemonStatus,
    needs_you: &NeedsYouSnapshot,
    hosts: &[WorkspaceHost],
    notifications_enabled: bool,
    keep_in_tray_on_close: bool,
) -> String {
    let hosts_part = hosts
        .iter()
        .map(|h| {
            format!(
                "{}:{}:{}:{}:{}",
                h.id, h.label, h.active, h.online, h.urgent_count
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    format!(
        "{:?}|{:?}|{:?}|{}|{}|{}|{}|{}|{}|{}",
        status.mode,
        status.connection,
        status.base_url,
        needs_you.urgent_count,
        needs_you.waiting_approval,
        needs_you.waiting_reply,
        needs_you.member_error,
        needs_you.done_unread,
        notifications_enabled,
        keep_in_tray_on_close
    ) + "|"
        + &hosts_part
}

fn format_tray_tooltip(snapshot: &NeedsYouSnapshot, lang: crate::i18n::UiLang) -> String {
    if snapshot.urgent_count > 0 {
        match lang {
            crate::i18n::UiLang::En => format!("4C · {} needing you", snapshot.urgent_count),
            crate::i18n::UiLang::Zh => format!("4C · {} 项待处理", snapshot.urgent_count),
        }
    } else if snapshot.done_unread > 0 {
        match lang {
            crate::i18n::UiLang::En => format!("4C · {} completed unread", snapshot.done_unread),
            crate::i18n::UiLang::Zh => format!("4C · {} 项已完成未读", snapshot.done_unread),
        }
    } else {
        "4C".to_owned()
    }
}

fn format_needs_you_summary(snapshot: &NeedsYouSnapshot) -> String {
    format_needs_you_summary_for(snapshot, crate::i18n::ui_lang())
}

fn format_needs_you_summary_for(snapshot: &NeedsYouSnapshot, lang: crate::i18n::UiLang) -> String {
    if snapshot.urgent_count == 0 {
        if snapshot.done_unread > 0 {
            return match lang {
                crate::i18n::UiLang::En => {
                    format!(
                        "Needs you: None ({} completed unread)",
                        snapshot.done_unread
                    )
                }
                crate::i18n::UiLang::Zh => {
                    format!("待处理：暂无（已完成未读 {}）", snapshot.done_unread)
                }
            };
        }
        return crate::i18n::pick_for(lang, "Needs you: None", "待处理：暂无").to_owned();
    }

    let mut parts = Vec::new();
    if snapshot.waiting_approval > 0 {
        parts.push(match lang {
            crate::i18n::UiLang::En => format!("{} approvals", snapshot.waiting_approval),
            crate::i18n::UiLang::Zh => format!("审批 {}", snapshot.waiting_approval),
        });
    }
    if snapshot.waiting_reply > 0 {
        parts.push(match lang {
            crate::i18n::UiLang::En => format!("{} replies", snapshot.waiting_reply),
            crate::i18n::UiLang::Zh => format!("回复 {}", snapshot.waiting_reply),
        });
    }
    if snapshot.member_error > 0 {
        parts.push(match lang {
            crate::i18n::UiLang::En => format!("{} errors", snapshot.member_error),
            crate::i18n::UiLang::Zh => format!("异常 {}", snapshot.member_error),
        });
    }
    if parts.is_empty() {
        match lang {
            crate::i18n::UiLang::En => format!("Needs you: {}", snapshot.urgent_count),
            crate::i18n::UiLang::Zh => format!("待处理：{} 项", snapshot.urgent_count),
        }
    } else {
        match lang {
            crate::i18n::UiLang::En => {
                format!(
                    "Needs you: {} ({})",
                    snapshot.urgent_count,
                    parts.join(" · ")
                )
            }
            crate::i18n::UiLang::Zh => format!(
                "待处理：{} 项（{}）",
                snapshot.urgent_count,
                parts.join(" · ")
            ),
        }
    }
}

fn daemon_status_text(status: &DaemonStatus) -> String {
    daemon_status_text_for(status, crate::i18n::ui_lang())
}

fn daemon_status_text_for(status: &DaemonStatus, lang: crate::i18n::UiLang) -> String {
    let addr = status
        .base_url
        .as_deref()
        .map(|url| {
            url.trim_start_matches("http://")
                .trim_start_matches("https://")
        })
        .unwrap_or_else(|| crate::i18n::pick_for(lang, "disconnected", "未连接"));
    match (lang, status.connection) {
        (crate::i18n::UiLang::En, ConnectionState::ConnectedExternal) => {
            format!("Status: Connected ({addr})")
        }
        (crate::i18n::UiLang::En, ConnectionState::RunningManaged) => {
            format!("Status: Standalone ({addr})")
        }
        (crate::i18n::UiLang::En, ConnectionState::Starting) => {
            "Status: Starting backend…".to_owned()
        }
        (crate::i18n::UiLang::En, ConnectionState::Disconnected) => {
            "Status: Backend disconnected".to_owned()
        }
        (crate::i18n::UiLang::En, ConnectionState::Error) => {
            "Status: Backend failed (see logs)".to_owned()
        }
        (crate::i18n::UiLang::Zh, ConnectionState::ConnectedExternal) => {
            format!("状态：已连接（{addr}）")
        }
        (crate::i18n::UiLang::Zh, ConnectionState::RunningManaged) => {
            format!("状态：独立空间（{addr}）")
        }
        (crate::i18n::UiLang::Zh, ConnectionState::Starting) => "状态：正在启动后台…".to_owned(),
        (crate::i18n::UiLang::Zh, ConnectionState::Disconnected) => "状态：后台未连接".to_owned(),
        (crate::i18n::UiLang::Zh, ConnectionState::Error) => {
            "状态：后台启动失败（可查看日志）".to_owned()
        }
    }
}

fn toggle_label(label: &str, enabled: bool) -> String {
    let prefix = if enabled { "✓ " } else { "   " };
    format!("{prefix}{label}")
}

fn mode_label(item_mode: DaemonMode, current_mode: DaemonMode) -> String {
    let prefix = if item_mode == current_mode {
        "✓ "
    } else {
        "   "
    };
    format!("{prefix}{}", item_mode.as_label())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::i18n::UiLang;

    #[test]
    fn formats_tray_summaries_and_status_in_english_and_chinese() {
        let empty = NeedsYouSnapshot::default();
        assert_eq!(
            format_needs_you_summary_for(&empty, UiLang::En),
            "Needs you: None"
        );
        assert_eq!(
            format_needs_you_summary_for(&empty, UiLang::Zh),
            "待处理：暂无"
        );

        let busy = NeedsYouSnapshot {
            urgent_count: 3,
            waiting_approval: 1,
            waiting_reply: 2,
            ..Default::default()
        };
        assert_eq!(
            format_needs_you_summary_for(&busy, UiLang::En),
            "Needs you: 3 (1 approvals · 2 replies)"
        );
        assert_eq!(
            format_needs_you_summary_for(&busy, UiLang::Zh),
            "待处理：3 项（审批 1 · 回复 2）"
        );

        let status = DaemonStatus {
            mode: DaemonMode::ManagedSidecar,
            connection: ConnectionState::RunningManaged,
            base_url: Some("http://127.0.0.1:18848".into()),
            web_ui_url: None,
            version: None,
            managed_pid: None,
            managed_port: None,
            sidecar_path: None,
            sidecar_log_path: String::new(),
            logs_dir: String::new(),
            wake_shortcut: String::new(),
            last_error: None,
        };
        assert_eq!(
            daemon_status_text_for(&status, UiLang::En),
            "Status: Standalone (127.0.0.1:18848)"
        );
        assert_eq!(
            daemon_status_text_for(&status, UiLang::Zh),
            "状态：独立空间（127.0.0.1:18848）"
        );
        assert_eq!(
            DaemonMode::ManagedSidecar.label_for(UiLang::En),
            "Standalone Space (Legacy Data)"
        );
        assert_eq!(
            DaemonMode::ManagedSidecar.label_for(UiLang::Zh),
            "独立空间（旧版数据）"
        );
    }
}
