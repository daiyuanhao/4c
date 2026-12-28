//! macOS 原生应用顶栏菜单控制器（在标准系统菜单基础上注入「主机」菜单与 ⌘1~⌘9 秒切）。

use std::sync::{Arc, Mutex};

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, LogicalPosition, Manager, Wry};

use crate::hosts::{
    MENU_ADD_HOST, MENU_MANAGE_HOSTS, MENU_OPEN_ACTIVE_NEW_WINDOW, MENU_TOGGLE_STAGE,
    WorkspaceHost, menu_id_for_host,
};

#[derive(Clone, Default)]
pub struct AppMenuController {
    last_hosts: Arc<Mutex<Vec<WorkspaceHost>>>,
}

impl AppMenuController {
    pub fn new() -> Self {
        Self::default()
    }

    /// 菜单里的勾选变化后，下次同步时重建。
    pub fn invalidate(&self) {
        self.last_hosts
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clear();
    }

    /// 按当前主机列表刷新应用顶栏菜单（签名未变化时跳过，避免无谓重绘）。
    pub fn sync(&self, app: &AppHandle, hosts: &[WorkspaceHost]) -> bool {
        let mut last = self.last_hosts.lock().unwrap_or_else(|p| p.into_inner());
        if last.as_slice() == hosts {
            return false;
        }
        match build_app_menu(app, hosts).and_then(|menu| app.set_menu(menu)) {
            Ok(_) => *last = hosts.to_vec(),
            Err(err) => eprintln!("[4c-mac-tauri] 无法更新主机菜单: {err}"),
        }
        true
    }
}

/// 在指定窗口左上角的名称下方弹出主机菜单，内容与顶栏「主机」一致。
pub(crate) fn popup_hosts_menu(app: &AppHandle, window_label: &str) {
    let handle = app.clone();
    let label = window_label.to_owned();
    // 弹出菜单会阻塞主线程，先让发起它的页面导航回调返回。
    tauri::async_runtime::spawn(async move {
        let app = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            let Some(window) = app.get_webview_window(&label) else {
                return;
            };
            let hosts =
                crate::workspace_switcher::current_workspace_hosts(&app.state::<crate::AppState>());
            let x = if window.is_fullscreen().unwrap_or(false) {
                12.0
            } else {
                84.0
            };
            let shown = build_hosts_submenu(&app, &hosts)
                .and_then(|menu| window.popup_menu_at(&menu, LogicalPosition::new(x, 40.0)));
            if let Err(err) = shown {
                eprintln!("[4c-mac-tauri] 无法弹出主机菜单: {err}");
            }
        });
    });
}

fn build_app_menu(app: &AppHandle, hosts: &[WorkspaceHost]) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::default(app)?;
    if let Some(application) = menu.items()?.first().and_then(|item| item.as_submenu()) {
        let updates = app.state::<crate::updater::Updates>();
        application.insert(&updates.check, 1)?;
        application.insert(&updates.notifications, 2)?;
    }
    let hosts_submenu = build_hosts_submenu(app, hosts)?;
    // macOS 默认顺序：0=4C, 1=File, 2=Edit, 3=View, 4=Window, 5=Help；插在 Edit 后最顺手。
    let insert_pos = menu.items().map(|items| items.len().min(3)).unwrap_or(0);
    menu.insert(&hosts_submenu, insert_pos)?;
    Ok(menu)
}

fn build_hosts_submenu(app: &AppHandle, hosts: &[WorkspaceHost]) -> tauri::Result<Submenu<Wry>> {
    let submenu = Submenu::new(app, "主机", true)?;
    let multi_host = hosts.len() > 1;

    for host in hosts {
        let accelerator = host
            .shortcut_index
            .map(|idx| format!("CommandOrControl+{idx}"));
        let item = MenuItem::with_id(
            app,
            menu_id_for_host(&host.id),
            format_host_menu_label(host, multi_host),
            true,
            accelerator.as_deref(),
        )?;
        submenu.append(&item)?;
    }

    submenu.append(&PredefinedMenuItem::separator(app)?)?;

    if multi_host {
        let open_new = MenuItem::with_id(
            app,
            MENU_OPEN_ACTIVE_NEW_WINDOW,
            "在新窗口打开当前主机",
            true,
            None::<&str>,
        )?;
        submenu.append(&open_new)?;
        let thumbnails = CheckMenuItem::with_id(
            app,
            MENU_TOGGLE_STAGE,
            "在窗口左侧显示其他主机",
            true,
            crate::stage::enabled(&app.state::<crate::AppState>()),
            None::<&str>,
        )?;
        submenu.append(&thumbnails)?;
    }

    let add_host = MenuItem::with_id(
        app,
        MENU_ADD_HOST,
        "添加 CCCC 主机…",
        true,
        Some("CommandOrControl+Shift+N"),
    )?;
    submenu.append(&add_host)?;

    let manage_hosts = MenuItem::with_id(
        app,
        MENU_MANAGE_HOSTS,
        "管理主机…",
        true,
        Some("CommandOrControl+Shift+H"),
    )?;
    submenu.append(&manage_hosts)?;

    Ok(submenu)
}

pub(crate) fn format_host_menu_label(host: &WorkspaceHost, multi_host: bool) -> String {
    let prefix = if host.active { "✓ " } else { "   " };
    let mut text = format!("{prefix}{}", host.label);
    if host.urgent_count > 0 {
        text.push_str(&format!(" · {}", host.urgent_count));
    } else if multi_host && !host.online {
        text.push_str("（离线）");
    }
    text
}
