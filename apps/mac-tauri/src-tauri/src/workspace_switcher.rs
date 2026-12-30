//! 多 CCCC 主机窗口协调器：负责窗口池保活秒切、LRU 驱逐、独立新窗口与主机管理弹窗。

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::webview::PageLoadEvent;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_opener::OpenerExt;

use crate::AppState;
use crate::config::web_ui_url_for;
use crate::host_manager_ui::{HOST_MANAGER_ADD_URL, HOST_MANAGER_URL};
use crate::hosts::{
    HOST_MANAGER_WINDOW_LABEL, HostSource, LOCAL_HOST_ID, ParsedHostInput, WorkspaceHost,
    build_host_list, custom_workspace_id, is_allowed_host_url, new_custom_host_entry,
    paired_workspace_id, parse_host_input, pool_window_label_for_host, profile_id, stable_id,
};
use crate::window_chrome;

const DEFAULT_WINDOW_WIDTH: f64 = 1280.0;
const DEFAULT_WINDOW_HEIGHT: f64 = 840.0;
const MIN_WINDOW_WIDTH: f64 = 900.0;
const MIN_WINDOW_HEIGHT: f64 = 620.0;
const DETACHED_WINDOW_OFFSET: f64 = 36.0;

/// 生成当前完整的多主机视图（单主机仅返回本机 CCCC）。
pub(crate) fn current_workspace_hosts(state: &AppState) -> Vec<WorkspaceHost> {
    let persisted = state
        .config
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .persisted
        .clone();
    let local_status = state.sidecar.status();
    let local_host_id = state.local_host_id();
    let paired_hosts = state.bridge.list_hosts().unwrap_or_default();
    let needs_you = state.current_needs_you();
    let pool = state.pool();
    let mut hosts = build_host_list(
        &persisted,
        &local_status,
        local_host_id.as_deref(),
        &paired_hosts,
        &needs_you,
        pool.active_host_id(),
    );
    for host in &mut hosts {
        if host.source == HostSource::Custom {
            host.urgent_count = pool.badge(&host.id);
        }
        host.stage_hidden = persisted.host_stage_hidden.contains(&host.id);
    }
    hosts
}

/// 复用 Web 已经计算的 App Badge。仅接收本窗口自身的数字，不复制登录态或开放远端 IPC。
pub(crate) fn sync_custom_badges(app: &AppHandle, state: &AppState) {
    let ids = state.pool().custom_windows();
    for id in ids {
        let Some(window) = app.get_webview_window(&pool_window_label_for_host(&id)) else {
            continue;
        };
        let handle = app.clone();
        let shared = state.clone();
        let _ = window.eval_with_callback(
            "Number.isSafeInteger(window.__ccccAppBadge) ? window.__ccccAppBadge : null",
            move |raw| {
                let Ok(count) = raw.parse::<usize>() else {
                    return;
                };
                let changed = shared.pool().set_badge(&id, count);
                if changed {
                    sync_hosts_ui(&handle, &shared);
                }
            },
        );
    }
}

/// 刷新原生顶栏「主机」菜单、托盘菜单以及当前活跃窗口标题。
pub(crate) fn sync_hosts_ui(app: &AppHandle, state: &AppState) -> Vec<WorkspaceHost> {
    let hosts = current_workspace_hosts(state);
    let handle = app.clone();
    let shared = state.clone();
    let entries = hosts.clone();
    let _ = app.run_on_main_thread(move || {
        if !shared.app_menu.sync(&handle, &entries) {
            return;
        }
        shared.tray.update_hosts(&entries);
        let windows = handle.webview_windows();
        for host in &entries {
            if let Some(window) = windows.get(&host.pool_window_label()) {
                window_chrome::sync_window_title(window, &host.label, entries.len() > 1);
            }
            let prefix = format!("detached-{}-", stable_id(&host.id));
            for (label, window) in &windows {
                if label.starts_with(&prefix) {
                    window_chrome::sync_window_title(window, &host.label, true);
                }
            }
        }
        crate::stage::sync(&handle, &shared, &entries);
        if let Some(manager) = windows.get(HOST_MANAGER_WINDOW_LABEL) {
            let _ = manager.eval("window.dispatchEvent(new Event('hosts-changed'))");
        }
    });
    hosts
}

#[derive(Clone, Copy, PartialEq)]
enum Opening {
    Switch,
    Detached,
    /// 在后台提前打开，不显示窗口。
    Preload,
}

fn focus(window: &WebviewWindow) -> Result<(), String> {
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    window
        .show()
        .and_then(|_| window.set_focus())
        .map_err(|_| "无法显示主机窗口".to_owned())
}

pub(crate) fn show_and_focus_active(app: &AppHandle, state: &AppState) {
    let label = state.pool().active_window_label();
    if let Some(window) = app.get_webview_window(&label) {
        let _ = focus(&window);
    }
}

pub(crate) fn toggle_active_window(app: &AppHandle, state: &AppState) {
    let label = state.pool().active_window_label();
    if let Some(window) = app.get_webview_window(&label) {
        if window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false) {
            let _ = window.hide();
        } else {
            let _ = focus(&window);
        }
    }
}

pub(crate) async fn switch_to_host(
    app: &AppHandle,
    state: &AppState,
    host_id: &str,
) -> Result<WorkspaceHost, String> {
    let _turn = crate::stage::Turn::new(app);
    let _operation = state.host_operations.lock().await;
    show_host(app, state, host_id, None, false).await
}

/// 在后台打开另一台主机，供缩略图显示真实页面，也让第一次切换不用等加载。
/// 返回窗口，以及它是否留在保活池里。
pub(crate) async fn preload_host(
    app: &AppHandle,
    state: &AppState,
    host_id: &str,
) -> Result<(WebviewWindow, bool), String> {
    let _operation = state.host_operations.lock().await;
    let target = current_workspace_hosts(state)
        .into_iter()
        .find(|host| host.id == host_id && !host.active)
        .ok_or("不需要提前打开")?;
    let label = target.pool_window_label();
    if let Some(window) = app.get_webview_window(&label) {
        return Ok((window, true));
    }
    let url = resolve_navigation_url(state, &target).await?;
    let handle = app.clone();
    let shared = state.clone();
    run_on_main_thread_async(app, move || {
        let geometry = handle
            .get_webview_window(&shared.pool().active_window_label())
            .as_ref()
            .and_then(capture_logical_geometry);
        let window = build_remote_host_window(
            &handle,
            &shared,
            &label,
            &target,
            url,
            geometry,
            Opening::Preload,
        )
        .map_err(|_| "无法创建主机窗口")?;
        let kept = shared.pool().keep_ready(&target.id);
        Ok((window, kept))
    })
    .await
}

/// 收回提前打开的窗口。用户已经切过去时不动它。
pub(crate) async fn discard_preload(app: &AppHandle, state: &AppState, host_id: &str) {
    let _operation = state.host_operations.lock().await;
    let mut pool = state.pool();
    if pool.active_host_id() == host_id {
        return;
    }
    pool.remove_host(host_id);
    drop(pool);
    if let Some(window) = app.get_webview_window(&pool_window_label_for_host(host_id)) {
        let _ = window.destroy();
    }
}

/// 只从主机列表重新解析可信地址，从不重放登录链接或窗口原网址。
pub(crate) async fn restore_after_update(
    app: &AppHandle,
    state: &AppState,
    host_id: &str,
    group_id: Option<&str>,
) -> Result<(), String> {
    let _operation = state.host_operations.lock().await;
    let target = current_workspace_hosts(state)
        .into_iter()
        .find(|host| host.id == host_id)
        .ok_or("原主机不可用")?;
    let mut url = resolve_navigation_url(state, &target).await?;
    if let Some(id) = group_id {
        url.query_pairs_mut().append_pair("group", id);
    }
    show_host(app, state, host_id, Some(url), false)
        .await
        .map(|_| ())
}

pub(crate) async fn open_host_in_new_window(
    app: &AppHandle,
    state: &AppState,
    host_id: &str,
) -> Result<(), String> {
    let _operation = state.host_operations.lock().await;
    show_host(app, state, host_id, None, true).await.map(|_| ())
}

/// 操作串行，网络探测在后台，实际切换和保活池提交同在主线程，避免连切后旧窗口抢回焦点。
async fn show_host(
    app: &AppHandle,
    state: &AppState,
    host_id: &str,
    login: Option<Url>,
    detached: bool,
) -> Result<WorkspaceHost, String> {
    let hosts = current_workspace_hosts(state);
    let multi = hosts.len() > 1;
    let target = hosts
        .into_iter()
        .find(|h| h.id == host_id)
        .ok_or("找不到这台主机")?;
    let label = if detached {
        state.pool().next_detached_label(host_id)
    } else {
        target.pool_window_label()
    };
    let url = if let Some(login) = login {
        if !is_allowed_host_url(&login, &collect_allowed_origins(&target)) {
            return Err("登录链接与主机不匹配".into());
        }
        Some(login)
    } else if app.get_webview_window(&label).is_none() {
        Some(resolve_navigation_url(state, &target).await?)
    } else {
        None
    };
    let (active_id, active_label) = {
        let pool = state.pool();
        (pool.active_host_id().to_owned(), pool.active_window_label())
    };
    let flight = match app.get_webview_window(&active_label) {
        Some(from) if !detached => {
            crate::stage::begin(app, state, &from, &active_id, &target.id).await
        }
        _ => None,
    };
    let animated = flight.is_some();
    let handle = app.clone();
    let shared = state.clone();
    let mut selected = target.clone();
    let switched = run_on_main_thread_async(app, move || {
        let prev_label = shared.pool().active_window_label();
        let prev = handle.get_webview_window(&prev_label);
        let changed = prev_label != label;
        let mut geometry = prev.as_ref().and_then(capture_logical_geometry);
        if detached && let Some((position, _)) = geometry.as_mut() {
            position.x += DETACHED_WINDOW_OFFSET;
            position.y += DETACHED_WINDOW_OFFSET;
        }

        let win = if let Some(win) = handle.get_webview_window(&label) {
            if let Some(url) = url {
                win.navigate(url).map_err(|_| "无法打开登录链接")?;
            }
            if changed && let Some((position, size)) = geometry {
                let _ = win.set_size(size);
                let _ = win.set_position(position);
            }
            window_chrome::sync_window_title(&win, &target.label, multi);
            focus(&win)?;
            if changed && multi && !animated {
                window_chrome::show_host_switch_toast(&win, &target.label);
            }
            win
        } else {
            let win = build_remote_host_window(
                &handle,
                &shared,
                &label,
                &target,
                url.ok_or("主机尚未就绪")?,
                geometry,
                if detached {
                    Opening::Detached
                } else {
                    Opening::Switch
                },
            )
            .map_err(|_| "无法创建主机窗口")?;
            if let Err(error) = focus(&win) {
                let _ = win.destroy();
                return Err(error);
            }
            win
        };
        if !detached {
            let evicted = shared.pool().activate(&target.id);
            if let Some(prev) = prev
                && prev.label() != win.label()
            {
                let _ = prev.hide();
            }
            if let Some(old) = evicted.and_then(|id| handle.get_webview_window(&id)) {
                let _ = old.destroy();
            }
        }
        Ok(())
    })
    .await;
    if !detached && switched.is_ok() {
        selected.active = true;
        sync_hosts_ui(app, state);
    }
    if let Some(flight) = flight {
        flight.land(switched.is_ok()).await;
    }
    switched?;
    Ok(selected)
}

/// 打开或聚焦内置「管理 CCCC 主机」弹窗（`focus_add = true` 时自动聚焦添加输入框）。
pub(crate) fn open_host_manager(app: &AppHandle, focus_add: bool) {
    let target_url = if focus_add {
        HOST_MANAGER_ADD_URL
    } else {
        HOST_MANAGER_URL
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let active = app.state::<AppState>().pool().active_window_label();
        let look = match app.get_webview_window(&active) {
            Some(window) => crate::look::read(&window).await.unwrap_or_default(),
            None => crate::look::Look::default(),
        };
        let app_handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            show_host_manager(&app_handle, target_url, focus_add, &look);
        });
    });
}

fn show_host_manager(app: &AppHandle, target_url: &str, focus_add: bool, look: &crate::look::Look) {
    let theme = Some(if look.dark {
        tauri::Theme::Dark
    } else {
        tauri::Theme::Light
    });
    if let Some(existing) = app.get_webview_window(HOST_MANAGER_WINDOW_LABEL) {
        let _ = existing.eval(format!("look({})", look.json()));
        let _ = existing.set_theme(theme);
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        if focus_add {
            let _ = existing.eval("document.getElementById('inputUrl')?.focus()");
        }
        return;
    }
    let Ok(parsed) = Url::parse(target_url) else {
        return;
    };
    let count = current_workspace_hosts(&app.state::<AppState>()).len();
    // 至少完整展示两行，避免添加第二台后出现半截滚动条。
    let height = 288.0 + 52.0 * (count.clamp(2, 6) as f64);
    let builder = WebviewWindowBuilder::new(
        app,
        HOST_MANAGER_WINDOW_LABEL,
        WebviewUrl::CustomProtocol(parsed),
    )
    .initialization_script(format!(
        "window.__look = {}; window.__lang = {:?};",
        look.json(),
        crate::i18n::ui_lang().as_code(),
    ))
    .on_navigation(|url| matches!(url.as_str(), HOST_MANAGER_URL | HOST_MANAGER_ADD_URL))
    .title(crate::i18n::pick("Hosts", "主机"))
    .theme(theme)
    .inner_size(520.0, height)
    .min_inner_size(440.0, 380.0)
    .resizable(true)
    .center();
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(LogicalPosition::new(
            window_chrome::TRAFFIC_LIGHT_X,
            window_chrome::TRAFFIC_LIGHT_Y,
        ));
    if let Ok(window) = builder.build() {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// 添加远端 CCCC 主机（支持普通 URL、一次性 Web 登录链接、`cccc://pair?...` 或配对 JSON）。
pub(crate) async fn add_workspace_host(
    app: &AppHandle,
    state: &AppState,
    raw_input: &str,
    custom_label: Option<String>,
    switch_immediately: bool,
) -> Result<WorkspaceHost, String> {
    let parsed = parse_host_input(raw_input)?;
    let label = custom_label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let _operation = state.host_operations.lock().await;
    let (id, login) = match parsed {
        ParsedHostInput::Pairing {
            qr_payload,
            suggested_label,
        } => {
            let name = label
                .map(str::to_owned)
                .or(suggested_label)
                .unwrap_or_default();
            let host = state
                .bridge
                .pair_host(None, qr_payload, "4C Mac".into(), name, None)
                .await
                .map_err(|_| "配对失败，请检查主机地址或重新生成配对链接")?;
            let id = paired_workspace_id(&host.host_id);
            if let Some(name) = label {
                rename_workspace_host(app, state, &id, name)?;
            }
            (id, None)
        }
        ParsedHostInput::WebUrl {
            base_url,
            one_time_login_url,
        } => {
            let existing = current_workspace_hosts(state).into_iter().find(|host| {
                host.base_url.as_deref() == Some(&base_url)
                    || host.lan_url.as_deref() == Some(&base_url)
            });
            let id = if let Some(existing) = existing {
                if let Some(name) = label
                    && existing.renamable
                {
                    rename_workspace_host(app, state, &existing.id, name)?;
                }
                existing.id
            } else {
                let new = new_custom_host_entry(label, base_url);
                let id = custom_workspace_id(&new.id);
                let mut cfg = state.config.lock().unwrap_or_else(|p| p.into_inner());
                cfg.update(|config| {
                    config.custom_hosts.push(new);
                    Ok(())
                })?;
                id
            };
            (id, one_time_login_url)
        }
    };
    state.refresh_notify.notify_one();
    if switch_immediately || login.is_some() {
        let result = show_host(app, state, &id, login, false).await;
        if result.is_err() {
            sync_hosts_ui(app, state);
        }
        return result;
    }
    sync_hosts_ui(app, state)
        .into_iter()
        .find(|h| h.id == id)
        .ok_or_else(|| "此主机与现有主机重复或没有网页地址".into())
}

/// 重命名远端主机（本机 CCCC 保持固定名称）。
pub(crate) fn rename_workspace_host(
    app: &AppHandle,
    state: &AppState,
    host_id: &str,
    new_label: &str,
) -> Result<(), String> {
    let trimmed = new_label.trim();
    if trimmed.is_empty() {
        return Err("主机名称不能为空".to_owned());
    }
    if host_id == LOCAL_HOST_ID {
        return Err("本机 CCCC 名称不可修改".to_owned());
    }

    let mut cfg = state.config.lock().unwrap_or_else(|p| p.into_inner());
    cfg.update(|config| {
        if let Some(paired_id) = host_id.strip_prefix("paired:") {
            config
                .host_label_overrides
                .insert(paired_id.to_owned(), trimmed.to_owned());
        } else if let Some(entry) = config
            .custom_hosts
            .iter_mut()
            .find(|item| custom_workspace_id(&item.id) == host_id)
        {
            entry.label = trimmed.to_owned();
        } else {
            return Err("找不到这台主机".into());
        }
        Ok(())
    })?;
    drop(cfg);
    sync_hosts_ui(app, state);
    Ok(())
}

/// 移除时先把窗口原位切回本机，再回收同一主机的所有窗口与 WebKit 会话。
pub(crate) async fn delete_workspace_host(
    app: &AppHandle,
    state: &AppState,
    host_id: &str,
) -> Result<(), String> {
    if host_id == LOCAL_HOST_ID {
        return Err("本机 CCCC 不可移除".into());
    }
    let _operation = state.host_operations.lock().await;
    if state.pool().active_host_id() == host_id {
        show_host(app, state, LOCAL_HOST_ID, None, false).await?;
    }
    let paired_id = host_id.strip_prefix("paired:");
    if let Some(id) = paired_id {
        state.bridge.remove_host(id.to_owned()).await?;
    }
    {
        let mut cfg = state.config.lock().unwrap_or_else(|p| p.into_inner());
        cfg.update(|config| {
            if let Some(id) = paired_id {
                config.host_label_overrides.remove(id);
            } else {
                let index = config
                    .custom_hosts
                    .iter()
                    .position(|h| custom_workspace_id(&h.id) == host_id)
                    .ok_or("找不到这台主机")?;
                config.custom_hosts.remove(index);
            }
            config.host_stage_hidden.remove(host_id);
            config.host_stage_order.retain(|id| id != host_id);
            Ok(())
        })?;
    }

    state.pool().remove_host(host_id);
    let label = pool_window_label_for_host(host_id);
    let prefix = format!("detached-{}-", stable_id(host_id));
    let handle = app.clone();
    let cleared = run_on_main_thread_async(app, move || {
        let mut cleared = false;
        for (key, window) in handle.webview_windows() {
            if key == label || key.starts_with(&prefix) {
                if !cleared && supports_profiles() {
                    // 只清理本主机的独立资料，绝不清理主窗口共享的默认资料。
                    cleared = window.clear_all_browsing_data().is_ok();
                }
                window.destroy().map_err(|_| "无法关闭主机窗口")?;
            }
        }
        Ok(cleared)
    })
    .await?;
    sync_hosts_ui(app, state);
    state.refresh_notify.notify_one();
    #[cfg(target_os = "macos")]
    if supports_profiles() {
        // 原生窗口关闭后，WebKit 还需要一次事件循环来释放资料。
        let id = profile_id(host_id);
        for delay in [80, 250, 600] {
            tokio::time::sleep(Duration::from_millis(delay)).await;
            if app.remove_profile(id).await.is_ok() {
                return Ok(());
            }
        }
        if !cleared {
            return Err("主机已移除，但系统未能清理这台主机的网页数据".into());
        }
    }
    Ok(())
}

async fn resolve_navigation_url(state: &AppState, target: &WorkspaceHost) -> Result<Url, String> {
    // 换过网络后局域网 IP 可能已分配给另一台机器。仅在身份相符时才打开。
    let mut address = target.web_url.clone();
    if let (Some(lan), Some(expected)) = (&target.lan_url, &target.paired_host_id) {
        let found = tokio::time::timeout(
            Duration::from_millis(800),
            state.bridge.fetch_local_host_id(lan),
        )
        .await
        .ok()
        .flatten();
        if found.as_ref() == Some(expected) {
            address = Some(web_ui_url_for(lan));
        } else if target.base_url.is_none() {
            return Err("局域网内找不到这台主机，请检查网络".into());
        }
    }
    Url::parse(&address.ok_or("主机尚未就绪")?).map_err(|_| "主机地址无效".to_owned())
}

fn collect_allowed_origins(target: &WorkspaceHost) -> Vec<String> {
    let mut origins = Vec::new();
    if let Some(ref base) = target.base_url {
        origins.push(base.clone());
    }
    if let Some(ref lan) = target.lan_url
        && !origins.contains(lan)
    {
        origins.push(lan.clone());
    }
    origins
}

/// macOS 13 不支持按标识选择 WebKit 资料。对远端使用临时会话，避免不同端口共用登录。
fn supports_profiles() -> bool {
    static AVAILABLE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        std::process::Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output()
            .ok()
            .and_then(|v| String::from_utf8(v.stdout).ok())
            .and_then(|v| v.trim().split('.').next()?.parse::<u32>().ok())
            .is_some_and(|major| major >= 14)
    })
}

fn build_remote_host_window(
    app: &AppHandle,
    state: &AppState,
    label: &str,
    target: &WorkspaceHost,
    url: Url,
    geometry: Option<(LogicalPosition<f64>, LogicalSize<f64>)>,
    opening: Opening,
) -> tauri::Result<WebviewWindow> {
    let detached = opening == Opening::Detached;
    let opener_app = app.clone();
    let title = format!("4C — {}", target.label);
    let allowed_origins = collect_allowed_origins(target);
    let (width, height) = geometry
        .map(|(_, size)| {
            (
                size.width.max(MIN_WINDOW_WIDTH),
                size.height.max(MIN_WINDOW_HEIGHT),
            )
        })
        .unwrap_or((DEFAULT_WINDOW_WIDTH, DEFAULT_WINDOW_HEIGHT));

    let toast_pending = AtomicBool::new(opening == Opening::Switch);
    let toast_label = target.label.clone();
    let menu_label = label.to_owned();

    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .title(title)
        .inner_size(width, height)
        .min_inner_size(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)
        .resizable(true)
        .visible(false)
        // 交由网页 HTML5 drag/drop 处理聊天、Chet 与工作区的文件拖入
        .disable_drag_drop_handler()
        .on_navigation(move |nav_url| {
            if nav_url.as_str() == window_chrome::HOST_MENU_URL {
                crate::hosts_menu::toggle(&opener_app, &menu_label);
                return false;
            }
            if is_allowed_host_url(nav_url, &allowed_origins) {
                return true;
            }
            if matches!(nav_url.scheme(), "http" | "https" | "mailto")
                && nav_url.username().is_empty()
                && nav_url.password().is_none()
                && nav_url.path() != "/api/v1/web_access/exchange"
            {
                let _ = opener_app.opener().open_url(nav_url.as_str(), None::<&str>);
            }
            false
        })
        .on_page_load(move |win, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished)
                && toast_pending.swap(false, Ordering::SeqCst)
            {
                window_chrome::show_host_switch_toast(&win, &toast_label);
            }
        });

    if target.source == HostSource::Custom && !detached {
        builder = builder.initialization_script(window_chrome::CUSTOM_HOST_BADGE_SCRIPT);
    }
    if target.source != HostSource::Local {
        builder = if supports_profiles() {
            builder.profile_identifier(profile_id(&target.id))
        } else {
            builder.incognito(true)
        };
    }
    if let Some((pos, _)) = geometry {
        builder = builder.position(pos.x, pos.y);
    }

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(
                window_chrome::TRAFFIC_LIGHT_X,
                window_chrome::TRAFFIC_LIGHT_Y,
            ))
            .initialization_script(window_chrome::MACOS_CHROME_INIT_SCRIPT);
    }

    let window = builder.build()?;

    bind_workspace_events(&window, state, !detached);
    Ok(window)
}

pub(crate) fn bind_workspace_events(window: &WebviewWindow, state: &AppState, in_pool: bool) {
    let event_state = state.clone();
    let event_window = window.clone();
    #[cfg(target_os = "macos")]
    let last_fullscreen = AtomicBool::new(false);
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. }
            if in_pool && !event_state.quitting.load(Ordering::SeqCst) =>
        {
            api.prevent_close();
            if event_state.keep_in_tray_on_close() {
                let _ = event_window.hide();
            } else {
                event_state.quitting.store(true, Ordering::SeqCst);
                event_window.app_handle().exit(0);
            }
        }
        #[cfg(target_os = "macos")]
        WindowEvent::Resized(_) => {
            if let Ok(is_fs) = event_window.is_fullscreen()
                && last_fullscreen.swap(is_fs, Ordering::SeqCst) != is_fs
            {
                window_chrome::sync_fullscreen_attr(&event_window, is_fs);
            }
        }
        _ => {}
    });
}

pub(crate) fn capture_logical_geometry(
    window: &WebviewWindow,
) -> Option<(LogicalPosition<f64>, LogicalSize<f64>)> {
    let scale = window
        .scale_factor()
        .ok()
        .filter(|s| *s > 0.0)
        .unwrap_or(1.0);
    let pos = window.outer_position().ok()?.to_logical::<f64>(scale);
    let size = window.inner_size().ok()?.to_logical::<f64>(scale);
    Some((pos, size))
}

async fn run_on_main_thread_async<F, T>(app: &AppHandle, task: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(task());
    })
    .map_err(|err| format!("调度主线程操作失败: {err}"))?;
    rx.await.map_err(|_| "主线程窗口操作已取消".to_owned())?
}
