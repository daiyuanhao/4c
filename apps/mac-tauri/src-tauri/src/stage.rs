//! 台前调度式主机切换：窗口左侧排着其他主机的缩略图，点一下就换到前面。
//!
//! - 缩略图栏是当前窗口的子窗口，跟着移动、隐藏和最小化。左边放不下时收起，鼠标移到边缘再滑出。
//! - 缩略图是离开那台主机时的画面，只留在内存里，不写入磁盘。
//! - 动画由一层不接收点击的透明窗口播放，任何一步失败都直接切换，不影响使用。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use base64::Engine as _;
use serde::Serialize;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tokio::sync::{mpsc, oneshot};

use crate::AppState;
use crate::host_manager_ui::STAGE_URL;
use crate::hosts::WorkspaceHost;

pub(crate) const LABEL_PREFIX: &str = "stage-";
const PLAY_LABEL: &str = "stage-play";

const RAIL_WIDTH: f64 = 190.0;
const LEFT: f64 = 18.0;
const THUMB_WIDTH: f64 = 148.0;
const MIN_THUMB_WIDTH: f64 = 72.0;
/// 名称和上下间隔。
const CAPTION: f64 = 46.0;
/// 动画层四周留给阴影的空间。
const PAD: f64 = 48.0;
const CORNER: f64 = 16.0;
const FLIGHT: Duration = Duration::from_millis(400);
const STEP_TIMEOUT: Duration = Duration::from_millis(600);

#[derive(Clone, Default)]
struct Shot {
    full: Option<Arc<str>>,
    small: Option<Arc<str>>,
}

struct Rail {
    label: String,
    parent: String,
    /// 左边放得下，常驻显示。
    docked: bool,
    shown: bool,
}

#[derive(Default)]
struct Inner {
    slots: Vec<String>,
    hosts: Vec<WorkspaceHost>,
    shots: HashMap<String, Shot>,
    rail: Option<Rail>,
    rev: u64,
    /// 页面上次收到的内容。
    last: serde_json::Value,
}

#[derive(Default)]
pub(crate) struct Stage {
    inner: Mutex<Inner>,
    /// 动画层的回复。
    reply: Mutex<Option<(u64, mpsc::Sender<bool>)>>,
    following: AtomicBool,
    waiting: AtomicUsize,
}

impl Stage {
    fn data(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }
}

/// 连续切换时只为最后一次播放动画。
pub(crate) struct Turn(AppHandle);

impl Turn {
    pub(crate) fn new(app: &AppHandle) -> Self {
        app.state::<Stage>().waiting.fetch_add(1, Ordering::SeqCst);
        Self(app.clone())
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        self.0
            .state::<Stage>()
            .waiting
            .fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
struct Boxes {
    tw: f64,
    th: f64,
    pitch: f64,
    top: f64,
    left: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Serialize)]
struct Item<'a> {
    name: &'a str,
    count: usize,
    online: bool,
    shot: Option<&'a str>,
}

/// 点中的位置让给刚离开的主机，其余位置不动，避免每次切换都重新找。
fn arrange(slots: &[String], others: &[String], active: &str) -> Vec<String> {
    let mut fresh = others.iter().filter(|id| !slots.contains(id));
    let mut next: Vec<String> = slots
        .iter()
        .filter_map(|id| {
            if id == active {
                fresh.next().cloned()
            } else {
                others.contains(id).then(|| id.clone())
            }
        })
        .collect();
    next.extend(fresh.cloned());
    next
}

/// 按窗口高度排缩略图，放不下时一起缩小。
fn boxes(count: usize, window: Rect) -> Boxes {
    let ratio = (window.h / window.w).clamp(0.5, 1.2);
    let count = count.max(1) as f64;
    let room = (window.h / count - CAPTION) / ratio;
    let tw = THUMB_WIDTH.min(room).max(MIN_THUMB_WIDTH).round();
    let th = (tw * ratio).round();
    let pitch = th + CAPTION;
    Boxes {
        tw,
        th,
        pitch,
        top: ((window.h - count * pitch + CAPTION - 30.0) / 2.0)
            .max(0.0)
            .round(),
        left: LEFT,
    }
}

/// 缩略图栏的横坐标，以及窗口左边是否放得下。
fn dock(window: Rect, screen_left: f64) -> (f64, bool) {
    let x = window.x - RAIL_WIDTH;
    (x.max(screen_left), x >= screen_left)
}

fn frame(window: &WebviewWindow) -> Option<Rect> {
    let scale = window.scale_factor().ok().filter(|s| *s > 0.0)?;
    let at = window.outer_position().ok()?.to_logical::<f64>(scale);
    let size = window.outer_size().ok()?.to_logical::<f64>(scale);
    (size.width > 0.0 && size.height > 0.0).then_some(Rect {
        x: at.x,
        y: at.y,
        w: size.width,
        h: size.height,
    })
}

fn screen_left(window: &WebviewWindow) -> f64 {
    window
        .current_monitor()
        .ok()
        .flatten()
        .map(|m| m.position().to_logical::<f64>(m.scale_factor()).x)
        .unwrap_or(0.0)
}

fn payload(inner: &Inner, layout: Boxes) -> serde_json::Value {
    let hosts: Vec<_> = inner
        .slots
        .iter()
        .filter_map(|id| inner.hosts.iter().find(|h| h.id == *id))
        .map(|host| Item {
            name: &host.label,
            count: host.urgent_count,
            online: host.online,
            shot: inner.shots.get(&host.id).and_then(|s| s.small.as_deref()),
        })
        .collect();
    serde_json::json!({ "rev": inner.rev, "hosts": hosts, "box": layout })
}

pub(crate) fn enabled(state: &AppState) -> bool {
    state
        .config
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .persisted
        .host_stage_enabled
}

/// 主机列表、待办数或当前主机变化后刷新。只在主线程调用。
pub(crate) fn sync(app: &AppHandle, state: &AppState, hosts: &[WorkspaceHost]) {
    let stage = app.state::<Stage>();
    let show = enabled(state) && hosts.len() > 1;
    {
        let mut inner = stage.data();
        let active = hosts.iter().find(|h| h.active).map(|h| h.id.as_str());
        let others: Vec<String> = hosts
            .iter()
            .filter(|h| !h.active)
            .map(|h| h.id.clone())
            .collect();
        inner.slots = arrange(&inner.slots, &others, active.unwrap_or_default());
        inner
            .shots
            .retain(|id, _| show && hosts.iter().any(|h| h.id == *id));
        inner.hosts = hosts.to_vec();
    }
    if !show {
        let rail = stage.data().rail.take();
        for label in rail.map(|r| r.label).into_iter().chain([PLAY_LABEL.into()]) {
            if let Some(window) = app.get_webview_window(&label) {
                let _ = window.destroy();
            }
        }
        return;
    }
    let label = state.pool().active_window_label();
    if let Some(parent) = app.get_webview_window(&label) {
        attach(app, &parent);
    }
    if app.get_webview_window(PLAY_LABEL).is_none()
        && let Err(err) = build(app, PLAY_LABEL, None, "")
            .and_then(|window| window.set_ignore_cursor_events(true).map(|()| window))
    {
        eprintln!("[4c-mac-tauri] 无法准备切换动画: {err}");
    }
    if !stage.following.swap(true, Ordering::SeqCst) {
        tauri::async_runtime::spawn(follow(app.clone()));
    }
}

fn build(
    app: &AppHandle,
    label: &str,
    parent: Option<&WebviewWindow>,
    script: &str,
) -> tauri::Result<WebviewWindow> {
    let url = Url::parse(STAGE_URL).map_err(|_| tauri::Error::WebviewNotFound)?;
    let handle = app.clone();
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::CustomProtocol(url))
        .initialization_script(script)
        .on_navigation(move |url| {
            if url.scheme() == "cccc-shell" {
                receive(&handle, url);
                return false;
            }
            url.as_str() == STAGE_URL
        })
        .title("4C 主机")
        .inner_size(RAIL_WIDTH, 200.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .focusable(false)
        .focused(false)
        .accept_first_mouse(true)
        .skip_taskbar(true)
        .visible(false);
    builder = match parent {
        Some(parent) => builder.parent(parent)?,
        None => builder.always_on_top(true),
    };
    builder.build()
}

/// 让缩略图栏跟着当前窗口。换了窗口就新建一个，旧的随后移除。
fn attach(app: &AppHandle, parent: &WebviewWindow) {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let Some(window) = frame(parent) else { return };
    let stage = app.state::<Stage>();
    let (same, stale) = {
        let mut inner = stage.data();
        let same = inner
            .rail
            .as_ref()
            .is_some_and(|r| r.parent == parent.label());
        (same, if same { None } else { inner.rail.take() })
    };
    if let Some(old) = stale.and_then(|r| app.get_webview_window(&r.label)) {
        let _ = old.destroy();
    }
    if same {
        place(app, parent);
        return;
    }
    let (x, docked) = dock(window, screen_left(parent));
    let (label, script) = {
        let mut inner = stage.data();
        inner.rev += 1;
        let mut view = payload(&inner, boxes(inner.slots.len(), window));
        inner.last = view.clone();
        view["away"] = (!docked).into();
        (
            format!("{LABEL_PREFIX}{}", NEXT.fetch_add(1, Ordering::Relaxed)),
            format!("window.__stage = {view};"),
        )
    };
    let rail = match build(app, &label, Some(parent), &script) {
        Ok(rail) => rail,
        Err(err) => {
            eprintln!("[4c-mac-tauri] 无法显示主机缩略图: {err}");
            return;
        }
    };
    let _ = rail.set_size(LogicalSize::new(RAIL_WIDTH, window.h));
    let _ = rail.set_position(LogicalPosition::new(x, window.y));
    if docked {
        let _ = rail.show();
    }
    stage.data().rail = Some(Rail {
        label: label.clone(),
        parent: parent.label().to_owned(),
        docked,
        shown: docked,
    });
    let handle = app.clone();
    let owner = parent.clone();
    parent.on_window_event(move |event| {
        if matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_)) {
            // 移动窗口可能在同一线程再次触发事件，等本次回调返回后再处理。
            let app = handle.clone();
            let owner = owner.clone();
            let mine = label.clone();
            tauri::async_runtime::spawn(async move {
                let main = app.clone();
                let _ = app.run_on_main_thread(move || {
                    let current = main
                        .state::<Stage>()
                        .data()
                        .rail
                        .as_ref()
                        .is_some_and(|r| r.label == mine);
                    if current {
                        place(&main, &owner);
                    }
                });
            });
        }
    });
}

fn place(app: &AppHandle, parent: &WebviewWindow) {
    let Some(window) = frame(parent) else { return };
    let stage = app.state::<Stage>();
    let (x, docked) = dock(window, screen_left(parent));
    let (label, script, before) = {
        let mut inner = stage.data();
        let layout = boxes(inner.slots.len(), window);
        // 比较时不含版本号，内容没变就不打扰页面。
        let mut view = payload(&inner, layout);
        let changed = view != inner.last;
        if changed {
            inner.rev += 1;
            view["rev"] = inner.rev.into();
            inner.last = view.clone();
        }
        let Some(rail) = inner.rail.as_mut() else {
            return;
        };
        let before = rail.docked;
        rail.docked = docked;
        if docked != before {
            rail.shown = docked;
        }
        let script = changed.then(|| format!("render({view})"));
        (rail.label.clone(), script, before)
    };
    let Some(rail) = app.get_webview_window(&label) else {
        return;
    };
    if let Some(script) = script {
        let _ = rail.eval(script);
    }
    let now = frame(&rail);
    if now.is_none_or(|r| (r.h - window.h).abs() > 0.5) {
        let _ = rail.set_size(LogicalSize::new(RAIL_WIDTH, window.h));
    }
    if now.is_none_or(|r| (r.x - x).abs() > 0.5 || (r.y - window.y).abs() > 0.5) {
        let _ = rail.set_position(LogicalPosition::new(x, window.y));
    }
    if docked != before {
        reveal(app, &label, docked);
    }
}

fn reveal(app: &AppHandle, label: &str, on: bool) {
    let Some(rail) = app.get_webview_window(label) else {
        return;
    };
    if on {
        let _ = rail.show();
        let _ = rail.eval("reveal(true)");
        return;
    }
    let _ = rail.eval("reveal(false)");
    let app = app.clone();
    let label = label.to_owned();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(210)).await;
        let main = app.clone();
        let _ = app.run_on_main_thread(move || {
            let gone = main
                .state::<Stage>()
                .data()
                .rail
                .as_ref()
                .is_some_and(|r| r.label == label && !r.shown);
            if gone && let Some(rail) = main.get_webview_window(&label) {
                let _ = rail.hide();
            }
        });
    });
}

/// 悬停效果和边缘滑出。4C 不在最前面时只保持很低的检查频率。
async fn follow(app: AppHandle) {
    const NEAR: Duration = Duration::from_millis(60);
    const FAR: Duration = Duration::from_millis(200);
    const IDLE: Duration = Duration::from_millis(1000);
    let mut left_for = Duration::ZERO;
    let mut hovering = false;
    loop {
        let state = app.state::<AppState>().inner().clone();
        let rail = {
            let stage = app.state::<Stage>();
            let inner = stage.data();
            if inner.rail.is_none() || state.quitting.load(Ordering::SeqCst) {
                stage.following.store(false, Ordering::SeqCst);
                return;
            }
            inner
                .rail
                .as_ref()
                .map(|r| (r.label.clone(), r.parent.clone(), r.docked, r.shown))
        };
        let Some((label, parent, docked, shown)) = rail else {
            return;
        };
        let (Some(rail), Some(parent)) = (
            app.get_webview_window(&label),
            app.get_webview_window(&parent),
        ) else {
            tokio::time::sleep(IDLE).await;
            continue;
        };
        if !parent.is_focused().unwrap_or(false) {
            tokio::time::sleep(IDLE).await;
            continue;
        }
        let Some((point, area)) = pointer(&app).zip(frame(&rail)) else {
            tokio::time::sleep(IDLE).await;
            continue;
        };
        let (x, y) = (point.0 - area.x, point.1 - area.y);
        let inside = (0.0..area.w).contains(&x) && (0.0..area.h).contains(&y);
        if !docked {
            let wanted = if shown {
                left_for = if inside {
                    Duration::ZERO
                } else {
                    left_for + NEAR
                };
                left_for < Duration::from_millis(300)
            } else {
                left_for = Duration::ZERO;
                inside && x < 3.0
            };
            if wanted != shown {
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    {
                        let stage = handle.state::<Stage>();
                        let mut inner = stage.data();
                        match inner.rail.as_mut() {
                            Some(rail) if rail.label == label && !rail.docked => {
                                rail.shown = wanted;
                            }
                            _ => return,
                        }
                    }
                    reveal(&handle, &label, wanted);
                });
            }
        }
        if shown && (inside || hovering) {
            let _ = rail.eval(format!("hover({x}, {y})"));
        }
        hovering = shown && inside;
        let near = (-120.0..area.w + 120.0).contains(&x);
        tokio::time::sleep(if near || (shown && !docked) {
            NEAR
        } else {
            FAR
        })
        .await;
    }
}

/// 鼠标位置，和窗口位置使用同一套逻辑坐标。
fn pointer(app: &AppHandle) -> Option<(f64, f64)> {
    let scale = app.primary_monitor().ok().flatten()?.scale_factor();
    let at = app.cursor_position().ok()?.to_logical::<f64>(scale);
    Some((at.x, at.y))
}

fn receive(app: &AppHandle, url: &Url) {
    if url.host_str() != Some("stage") {
        return;
    }
    let query = |key: &str| {
        url.query_pairs()
            .find(|(name, _)| name == key)
            .and_then(|(_, value)| value.parse::<u64>().ok())
    };
    let Some(rev) = query("rev") else { return };
    let stage = app.state::<Stage>();
    match url.path() {
        "/open" => {
            let id = {
                let inner = stage.data();
                // 列表已经变化时，旧位置的点击不能打开别的主机。
                if inner.rev != rev {
                    return;
                }
                query("i").and_then(|i| inner.slots.get(i as usize).cloned())
            };
            let Some(id) = id else { return };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let state = app.state::<AppState>().inner().clone();
                if let Err(err) = crate::workspace_switcher::switch_to_host(&app, &state, &id).await
                {
                    eprintln!("[4c-mac-tauri] 切换主机失败: {err}");
                    if let Some(window) =
                        app.get_webview_window(&state.pool().active_window_label())
                    {
                        crate::window_chrome::show_host_switch_error(&window, &err);
                    }
                }
            });
        }
        path @ ("/ready" | "/skip") => {
            let reply = stage.reply.lock().unwrap_or_else(|p| p.into_inner());
            if let Some((wanted, tx)) = reply.as_ref()
                && *wanted == rev
            {
                let _ = tx.try_send(path == "/ready");
            }
        }
        _ => {}
    }
}

async fn snapshot(window: &WebviewWindow, width: Option<f64>) -> Option<Arc<str>> {
    let (tx, rx) = oneshot::channel();
    webview_snapshot::capture(window, width, move |jpeg| {
        let _ = tx.send(jpeg);
    })
    .ok()?;
    let jpeg = tokio::time::timeout(STEP_TIMEOUT, rx).await.ok()?.ok()??;
    let data = base64::engine::general_purpose::STANDARD.encode(jpeg);
    Some(format!("data:image/jpeg;base64,{data}").into())
}

/// 正在播放的切换动画。
pub(crate) struct Flight {
    app: AppHandle,
    from: WebviewWindow,
}

/// 记下离开时的画面并开始动画。返回 `None` 时直接切换即可。
pub(crate) async fn begin(
    app: &AppHandle,
    state: &AppState,
    from: &WebviewWindow,
    from_id: &str,
    to_id: &str,
) -> Option<Flight> {
    let stage = app.state::<Stage>();
    if from_id == to_id
        || !enabled(state)
        || !from.is_visible().unwrap_or(false)
        || from.is_minimized().unwrap_or(true)
    {
        return None;
    }
    let (full, small) = tokio::join!(
        snapshot(from, None),
        snapshot(from, Some(THUMB_WIDTH * 1.5))
    );
    if full.is_some() {
        stage
            .data()
            .shots
            .insert(from_id.to_owned(), Shot { full, small });
    }
    if from.is_fullscreen().unwrap_or(false) || stage.waiting.load(Ordering::SeqCst) > 1 {
        return None;
    }
    let window = frame(from)?;
    let play = app.get_webview_window(PLAY_LABEL)?;
    let (rail_x, _) = dock(window, screen_left(from));
    let origin = (rail_x.min(window.x) - PAD, window.y - PAD);
    let size = (window.x + window.w + PAD - origin.0, window.h + PAD * 2.0);
    let (rev, script) = {
        let mut inner = stage.data();
        let index = inner.slots.iter().position(|id| id == to_id)?;
        inner.rev += 1;
        let mut view = payload(&inner, boxes(inner.slots.len(), window));
        let side = |id: &str| {
            serde_json::json!({
                "name": inner.hosts.iter().find(|h| h.id == id).map(|h| h.label.as_str()).unwrap_or("4C"),
                "image": inner.shots.get(id).and_then(|s| s.full.as_deref()),
                "index": index,
            })
        };
        view["from"] = side(from_id);
        view["to"] = side(to_id);
        view["back"] = index.into();
        view["rail"] = serde_json::json!({ "x": rail_x - origin.0, "y": PAD });
        view["main"] = serde_json::json!({ "x": window.x - origin.0, "y": PAD, "w": window.w, "h": window.h, "r": CORNER });
        (inner.rev, format!("prepare({view})"))
    };
    let (tx, mut rx) = mpsc::channel(1);
    *stage.reply.lock().unwrap_or_else(|p| p.into_inner()) = Some((rev, tx));
    let _ = play.eval("clear()");
    let _ = play.set_size(LogicalSize::new(size.0, size.1));
    let _ = play.set_position(LogicalPosition::new(origin.0, origin.1));
    let _ = play.show();
    let _ = play.eval(script);
    let ready = tokio::time::timeout(STEP_TIMEOUT, rx.recv()).await;
    stage.reply.lock().unwrap_or_else(|p| p.into_inner()).take();
    if !matches!(ready, Ok(Some(true))) {
        let _ = play.hide();
        return None;
    }
    let _ = from.hide();
    let _ = play.eval("go()");
    tokio::time::sleep(FLIGHT).await;
    Some(Flight {
        app: app.clone(),
        from: from.clone(),
    })
}

impl Flight {
    /// 露出真窗口。切换失败时先把原窗口放回来。
    pub(crate) async fn land(self, switched: bool) {
        if !switched {
            let _ = self.from.show();
            let _ = self.from.set_focus();
        }
        let Some(play) = self.app.get_webview_window(PLAY_LABEL) else {
            return;
        };
        // 给新窗口和它的缩略图栏一点时间画出第一帧。
        tokio::time::sleep(Duration::from_millis(140)).await;
        let _ = play.eval("finish()");
        tokio::time::sleep(Duration::from_millis(110)).await;
        let _ = play.eval("clear()");
        let _ = play.hide();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(raw: &[&str]) -> Vec<String> {
        raw.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn previous_host_takes_the_clicked_slot() {
        let slots = arrange(&[], &ids(&["b", "c", "d"]), "a");
        assert_eq!(slots, ids(&["b", "c", "d"]));
        let slots = arrange(&slots, &ids(&["a", "b", "d"]), "c");
        assert_eq!(slots, ids(&["b", "a", "d"]));
        let slots = arrange(&slots, &ids(&["b", "c", "d"]), "a");
        assert_eq!(slots, ids(&["b", "c", "d"]));
    }

    #[test]
    fn removed_and_added_hosts_keep_the_rest_in_place() {
        let slots = ids(&["b", "c", "d"]);
        assert_eq!(arrange(&slots, &ids(&["b", "d"]), "a"), ids(&["b", "d"]));
        assert_eq!(
            arrange(&slots, &ids(&["b", "c", "d", "e"]), "a"),
            ids(&["b", "c", "d", "e"])
        );
        // 当前主机被移除并回到本机。
        assert_eq!(arrange(&ids(&["a", "b"]), &ids(&["b"]), "a"), ids(&["b"]));
    }

    #[test]
    fn thumbnails_shrink_to_fit_the_window() {
        let window = Rect {
            x: 0.0,
            y: 0.0,
            w: 1280.0,
            h: 840.0,
        };
        assert_eq!(boxes(3, window).tw, THUMB_WIDTH);
        for count in 1..=6 {
            let layout = boxes(count, window);
            assert!(layout.top + layout.pitch * count as f64 <= window.h + CAPTION);
        }
        assert!(boxes(9, window).tw < THUMB_WIDTH);
    }

    #[test]
    fn docks_only_when_the_left_side_has_room() {
        let at = |x| Rect {
            x,
            y: 0.0,
            w: 1280.0,
            h: 840.0,
        };
        assert_eq!(dock(at(300.0), 0.0), (110.0, true));
        assert_eq!(dock(at(40.0), 0.0), (0.0, false));
        // 副屏在主屏左侧时坐标为负。
        assert_eq!(dock(at(-1500.0), -1920.0), (-1690.0, true));
    }
}
