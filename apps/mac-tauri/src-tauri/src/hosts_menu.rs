//! 点左上角名称弹出的主机菜单。它是 4C 自己的小窗口，主机页面读不到里面的内容。

use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{
    AppHandle, LogicalSize, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};

use crate::AppState;
use crate::host_manager_ui::HOSTS_MENU_URL;
use crate::hosts::stable_id;
use crate::workspace_switcher::{current_workspace_hosts, open_host_manager, switch_to_host};

pub(crate) const LABEL: &str = "hosts-menu";
const WIDTH: f64 = 256.0;
/// 四周留给阴影的透明边。
const PAD: f64 = 24.0;

/// 上次收起的时间。菜单打开时再点名称，应当收起而不是重新弹出。
#[derive(Default)]
pub(crate) struct HostsMenu(Mutex<Option<Instant>>);

pub(crate) fn toggle(app: &AppHandle, parent: &str) {
    let app = app.clone();
    let parent = parent.to_owned();
    // 正在页面导航回调里，等它返回再处理。
    tauri::async_runtime::spawn(async move {
        let just_closed = app
            .state::<HostsMenu>()
            .0
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .is_some_and(|at| at.elapsed() < Duration::from_millis(300));
        if just_closed || app.get_webview_window(LABEL).is_some() {
            close(&app);
            return;
        }
        let Some(parent) = app.get_webview_window(&parent) else {
            return;
        };
        let look = crate::look::read(&parent).await.unwrap_or_default();
        let main = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Err(err) = build(&main, &parent, &look) {
                eprintln!("[4c-mac-tauri] 无法弹出主机菜单: {err}");
            }
        });
    });
}

fn build(app: &AppHandle, parent: &WebviewWindow, look: &crate::look::Look) -> tauri::Result<()> {
    let state = app.state::<AppState>();
    let hosts: Vec<_> = current_workspace_hosts(&state)
        .iter()
        .map(|host| {
            serde_json::json!({
                "key": stable_id(&host.id),
                "name": host.label,
                "count": host.urgent_count,
                "online": host.online,
                "active": host.active,
                "shortcut": host.shortcut_index,
            })
        })
        .collect();
    let view = serde_json::json!({ "hosts": hosts, "stage": crate::stage::enabled(&state) });
    let url = Url::parse(HOSTS_MENU_URL).map_err(|_| tauri::Error::WebviewNotFound)?;
    let handle = app.clone();
    let scale = parent.scale_factor()?;
    let at = parent.outer_position()?.to_logical::<f64>(scale);
    let left = if parent.is_fullscreen().unwrap_or(false) {
        10.0
    } else {
        80.0
    };
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::CustomProtocol(url))
        .initialization_script(format!(
            "window.__menu = {view}; window.__look = {}; window.__lang = {:?};",
            look.json(),
            crate::i18n::ui_lang().as_code(),
        ))
        .on_navigation(move |url| {
            if url.scheme() == "cccc-shell" {
                let app = handle.clone();
                let url = url.clone();
                tauri::async_runtime::spawn(async move { receive(&app, &url).await });
                return false;
            }
            url.as_str() == HOSTS_MENU_URL
        })
        .title(crate::i18n::pick("Hosts", "主机"))
        .inner_size(WIDTH + PAD * 2.0, 200.0)
        .position(at.x + left - PAD, at.y + 42.0 - PAD)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .visible(false)
        .parent(parent)?
        .build()?;
    let app = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Focused(false)) {
            close(&app);
        }
    });
    Ok(())
}

/// 淡出后移除。
fn close(app: &AppHandle) {
    let Some(window) = app.get_webview_window(LABEL) else {
        return;
    };
    let menu = app.state::<HostsMenu>();
    let mut closed = menu.0.lock().unwrap_or_else(|p| p.into_inner());
    if closed.is_some_and(|at| at.elapsed() < Duration::from_millis(300)) {
        return;
    }
    *closed = Some(Instant::now());
    let _ = window.eval("leave()");
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(110)).await;
        let _ = window.destroy();
    });
}

async fn receive(app: &AppHandle, url: &Url) {
    if url.host_str() != Some("menu") {
        return;
    }
    let state = app.state::<AppState>().inner().clone();
    let query = |key: &str| {
        url.query_pairs()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.into_owned())
    };
    match url.path() {
        "/size" => {
            let height = query("h")
                .and_then(|v| v.parse::<f64>().ok())
                .filter(|v| (40.0..=700.0).contains(v));
            if let (Some(height), Some(window)) = (height, app.get_webview_window(LABEL)) {
                let _ = window.set_size(LogicalSize::new(WIDTH + PAD * 2.0, height + PAD * 2.0));
                let _ = window.show();
                let _ = window.set_focus();
                let _ = window.eval("enter()");
            }
        }
        "/open" => {
            close(app);
            let target = query("key").and_then(|key| {
                current_workspace_hosts(&state)
                    .into_iter()
                    .find(|host| stable_id(&host.id) == key)
            });
            let Some(target) = target.filter(|host| !host.active) else {
                return;
            };
            if let Err(err) = switch_to_host(app, &state, &target.id).await {
                let label = state.pool().active_window_label();
                if let Some(window) = app.get_webview_window(&label) {
                    crate::window_chrome::show_host_switch_error(&window, &err);
                }
            }
        }
        // 开关留在原处，方便看到左侧的变化。
        "/stage" => crate::stage::set_enabled(app, &state, query("on").as_deref() == Some("1")),
        "/add" => {
            close(app);
            open_host_manager(app, true);
        }
        "/manage" => {
            close(app);
            open_host_manager(app, false);
        }
        "/close" => close(app),
        _ => {}
    }
}
