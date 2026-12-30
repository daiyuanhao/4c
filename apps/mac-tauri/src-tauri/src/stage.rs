//! 台前调度式主机切换：窗口左侧排着其他主机的缩略图，点一下就换到前面。
//!
//! - 缩略图栏是当前窗口的子窗口，跟着移动、隐藏和最小化。左边放不下时收起，鼠标移到边缘再滑出。
//! - 缩略图是主机的真实页面，没打开过的先在后台打开。画面只留在内存里，不写入磁盘。
//! - 动画由一层不接收点击的透明窗口播放，任何一步失败都直接切换，不影响使用。

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde::Serialize;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tokio::sync::{mpsc, oneshot};

use crate::AppState;
use crate::host_manager_ui::STAGE_URL;
use crate::hosts::{LOCAL_HOST_ID, WorkspaceHost, pool_window_label_for_host, stable_id};
use crate::look::Look;

pub(crate) const LABEL_PREFIX: &str = "stage-";
const PLAY_LABEL: &str = "stage-play";

/// 缩略图四周留给阴影的空间，窗口其余地方不占位，不挡后面的内容。
const MARGIN: f64 = 24.0;
const RAIL_WIDTH: f64 = 190.0;
const LEFT: f64 = 18.0;
/// 缩略图下方名称的底边。
const NAME_BOTTOM: f64 = 30.0;
const THUMB_WIDTH: f64 = 148.0;
const MIN_THUMB_WIDTH: f64 = 72.0;
/// 名称和上下间隔。
const CAPTION: f64 = 46.0;
/// 动画层四周留给阴影的空间。
const PAD: f64 = 48.0;
const CORNER: f64 = 16.0;
/// 动画本身 280 毫秒，页面播完会告知。超过这个时间不再等。
const FLIGHT_LIMIT: Duration = Duration::from_millis(500);
/// 等新窗口画出画面的上限。
const PAINT_LIMIT: Duration = Duration::from_millis(300);
/// 截图或动画层超过这个时间没准备好，就不等了，直接切换。
const STEP_TIMEOUT: Duration = Duration::from_millis(200);
/// 后台更新缩略图不赶时间。
const BACKGROUND_TIMEOUT: Duration = Duration::from_secs(3);
/// 鼠标停在缩略图栏时提前截好当前画面，点下去不用再等。
const SHOT_REFRESH: Duration = Duration::from_millis(1200);
/// 4C 在最前面时，其他主机的缩略图隔这么久更新一次。
const SHOTS_EVERY: Duration = Duration::from_secs(20);
/// 页面打不开时，过这么久再试。
const RETRY: Duration = Duration::from_secs(300);
const SHOT_FRESH: Duration = Duration::from_millis(2500);

#[derive(Clone, Default)]
struct Shot {
    full: Option<Arc<str>>,
    small: Option<Arc<str>>,
    taken: Option<Instant>,
}

impl Shot {
    fn within(&self, age: Duration) -> bool {
        self.full.is_some() && self.taken.is_some_and(|at| at.elapsed() < age)
    }
}

struct Rail {
    label: String,
    parent: String,
    /// 左边放得下，常驻显示。
    docked: bool,
    shown: bool,
    /// 鼠标在缩略图之间的空白处，点击交给后面的窗口。
    through: bool,
    /// 正在拖动排序，期间不点穿也不收起。
    held: bool,
}

#[derive(Default)]
struct Inner {
    slots: Vec<String>,
    /// 已监听移动和缩放的窗口。
    watched: HashSet<String>,
    hosts: Vec<WorkspaceHost>,
    shots: HashMap<String, Shot>,
    rail: Option<Rail>,
    /// 上次尝试在后台打开的时间。
    tried: HashMap<String, Instant>,
    look: Look,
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
    shooting: AtomicBool,
    refreshing: AtomicBool,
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

impl Boxes {
    /// 缩略图栏自己的窗口从第一张上方一点开始。
    fn in_rail(self) -> Self {
        Self {
            top: MARGIN,
            ..self
        }
    }

    fn rail(self, count: usize, window: Rect, x: f64) -> Rect {
        let count = count.max(1) as f64;
        Rect {
            x,
            y: window.y + self.top - MARGIN,
            w: RAIL_WIDTH,
            h: count * self.pitch - CAPTION + NAME_BOTTOM + MARGIN * 2.0,
        }
    }

    /// 坐标以缩略图栏窗口为准。
    fn hit(self, count: usize, x: f64, y: f64) -> bool {
        let y = y - MARGIN;
        (self.left - 8.0..=self.left + self.tw + 12.0).contains(&x)
            && y >= -12.0
            && y < count as f64 * self.pitch - 12.0
            && (y + 12.0) % self.pitch <= self.th + NAME_BOTTOM + 12.0
    }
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
    /// 点击时用来认主机，列表怎么变都不会点错。
    key: String,
    name: &'a str,
    count: usize,
    online: bool,
    shot: Option<&'a str>,
}

/// 点中的位置让给刚离开的主机，其余位置不动，避免每次切换都重新找。
/// `saved` 是用户拖动排好的顺序，刚启动或主机重新出现时按它归位。
fn arrange(slots: &[String], others: &[String], active: &str, saved: &[String]) -> Vec<String> {
    let slots = if slots.is_empty() { saved } else { slots };
    let mut fresh: Vec<&String> = others.iter().filter(|id| !slots.contains(id)).collect();
    // 排序里没有的主机，就是排序时正在使用的那台，优先补当前主机空出的位置。
    fresh.sort_by_key(|id| saved.contains(id));
    let mut fresh = fresh.into_iter();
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
    let rank = |id: &String| saved.iter().position(|s| s == id);
    for id in fresh {
        let at = rank(id)
            .and_then(|mine| {
                next.iter()
                    .position(|other| rank(other).is_some_and(|r| r > mine))
            })
            .unwrap_or(next.len());
        next.insert(at, id.clone());
    }
    next
}

/// 按页面给出的顺序重排。拖动期间主机有增减时返回 `None`，保持原样。
fn reorder(slots: &[String], keys: &str) -> Option<Vec<String>> {
    let next: Vec<String> = keys
        .split(',')
        .map(|key| pick(slots, key))
        .collect::<Option<_>>()?;
    let unique: HashSet<&String> = next.iter().collect();
    (next.len() == slots.len() && unique.len() == slots.len()).then_some(next)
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
            key: stable_id(&host.id),
            name: &host.label,
            count: host.urgent_count,
            online: host.online,
            shot: inner.shots.get(&host.id).and_then(|s| s.small.as_deref()),
        })
        .collect();
    serde_json::json!({ "hosts": hosts, "box": layout })
}

pub(crate) fn enabled(state: &AppState) -> bool {
    state
        .config
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .persisted
        .host_stage_enabled
}

pub(crate) fn set_enabled(app: &AppHandle, state: &AppState, on: bool) {
    let saved = state
        .config
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .update(|c| {
            c.host_stage_enabled = on;
            Ok(())
        });
    if let Err(err) = saved {
        eprintln!("[4c-mac-tauri] 无法保存主机缩略图设置: {err}");
    }
    state.app_menu.invalidate();
    crate::workspace_switcher::sync_hosts_ui(app, state);
}

pub(crate) fn set_host_shown(
    app: &AppHandle,
    state: &AppState,
    id: &str,
    on: bool,
) -> Result<(), String> {
    state
        .config
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .update(|c| {
            if on {
                c.host_stage_hidden.remove(id);
            } else {
                c.host_stage_hidden.insert(id.to_owned());
            }
            Ok(())
        })?;
    crate::workspace_switcher::sync_hosts_ui(app, state);
    Ok(())
}

/// 主机列表、待办数或当前主机变化后刷新。只在主线程调用。
pub(crate) fn sync(app: &AppHandle, state: &AppState, hosts: &[WorkspaceHost]) {
    let stage = app.state::<Stage>();
    // 只有一台，或其他主机都隐藏了，就什么也不显示。
    let show = enabled(state) && hosts.iter().any(|h| !h.active && !h.stage_hidden);
    let saved = state
        .config
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .persisted
        .host_stage_order
        .clone();
    {
        let mut inner = stage.data();
        let active = hosts.iter().find(|h| h.active).map(|h| h.id.as_str());
        let others: Vec<String> = hosts
            .iter()
            .filter(|h| !h.active && !h.stage_hidden)
            .map(|h| h.id.clone())
            .collect();
        inner.slots = arrange(&inner.slots, &others, active.unwrap_or_default(), &saved);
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

/// 让缩略图栏跟着当前窗口。切换主机时沿用同一个栏，不重建，避免闪动。
fn attach(app: &AppHandle, parent: &WebviewWindow) {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let Some(window) = frame(parent) else { return };
    let stage = app.state::<Stage>();
    watch(app, parent);
    let existing = stage
        .data()
        .rail
        .as_ref()
        .map(|r| (r.label.clone(), r.parent == parent.label(), r.shown));
    if let Some((label, same, shown)) = existing {
        if let Some(rail) = app.get_webview_window(&label) {
            if !same {
                if let Some(rail) = stage.data().rail.as_mut() {
                    rail.parent = parent.label().to_owned();
                }
                let _ = webview_snapshot::follow(&rail, Some(parent));
                // 跟随新窗口时系统会把它显示出来。
                let _ = if shown { rail.show() } else { rail.hide() };
            }
            place(app, parent);
            return;
        }
        stage.data().rail = None;
    }
    let (x, docked) = dock(window, screen_left(parent));
    let area;
    let (label, script) = {
        let mut inner = stage.data();
        let layout = boxes(inner.slots.len(), window);
        area = layout.rail(inner.slots.len(), window, x);
        let mut view = payload(&inner, layout.in_rail());
        inner.last = view.clone();
        view["away"] = (!docked).into();
        (
            format!("{LABEL_PREFIX}{}", NEXT.fetch_add(1, Ordering::Relaxed)),
            format!(
                "window.__stage = {view}; window.__look = {};",
                inner.look.json()
            ),
        )
    };
    let rail = match build(app, &label, Some(parent), &script) {
        Ok(rail) => rail,
        Err(err) => {
            eprintln!("[4c-mac-tauri] 无法显示主机缩略图: {err}");
            return;
        }
    };
    let _ = rail.set_size(LogicalSize::new(area.w, area.h));
    let _ = rail.set_position(LogicalPosition::new(area.x, area.y));
    if docked {
        let _ = rail.show();
    }
    stage.data().rail = Some(Rail {
        label: label.clone(),
        parent: parent.label().to_owned(),
        docked,
        shown: docked,
        through: false,
        held: false,
    });
}

/// 当前窗口移动或缩放时，缩略图栏跟着调整。每个窗口只监听一次。
fn watch(app: &AppHandle, parent: &WebviewWindow) {
    let label = parent.label().to_owned();
    if !app.state::<Stage>().data().watched.insert(label.clone()) {
        return;
    }
    let handle = app.clone();
    let owner = parent.clone();
    parent.on_window_event(move |event| {
        // 移动窗口可能在同一线程再次触发事件，等本次回调返回后再处理。
        let app = handle.clone();
        let label = label.clone();
        match event {
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                let owner = owner.clone();
                tauri::async_runtime::spawn(async move {
                    let main = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        let current = main
                            .state::<Stage>()
                            .data()
                            .rail
                            .as_ref()
                            .is_some_and(|r| r.parent == label);
                        if current {
                            place(&main, &owner);
                        }
                    });
                });
            }
            WindowEvent::Destroyed => {
                tauri::async_runtime::spawn(async move {
                    app.state::<Stage>().data().watched.remove(&label);
                });
            }
            _ => {}
        }
    });
}

fn place(app: &AppHandle, parent: &WebviewWindow) {
    let Some(window) = frame(parent) else { return };
    let stage = app.state::<Stage>();
    let (x, docked) = dock(window, screen_left(parent));
    let area;
    let (label, script, before) = {
        let mut inner = stage.data();
        let layout = boxes(inner.slots.len(), window);
        area = layout.rail(inner.slots.len(), window, x);
        // 内容没变就不打扰页面。
        let mut view = payload(&inner, layout.in_rail());
        let changed = view != inner.last;
        if changed {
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
        view["away"] = (!rail.shown).into();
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
    if now.is_none_or(|r| (r.h - area.h).abs() > 0.5) {
        let _ = rail.set_size(LogicalSize::new(area.w, area.h));
    }
    if now.is_none_or(|r| (r.x - area.x).abs() > 0.5 || (r.y - area.y).abs() > 0.5) {
        let _ = rail.set_position(LogicalPosition::new(area.x, area.y));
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
        // 系统隐藏子窗口时会断开它和主窗口的关系，重新显示后要接回去，否则拖动时跟不上。
        let parent = app
            .state::<Stage>()
            .data()
            .rail
            .as_ref()
            .filter(|r| r.label == label)
            .map(|r| r.parent.clone());
        if let Some(parent) = parent
            .and_then(|label| app.get_webview_window(&label))
            .filter(|parent| parent.is_visible().unwrap_or(false))
        {
            let _ = webview_snapshot::follow(&rail, Some(&parent));
        }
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

/// 悬停效果、空白处点穿和边缘滑出。4C 不在最前面时只处理点穿。
async fn follow(app: AppHandle) {
    // 缩略图会朝鼠标倾斜，要跟得上屏幕刷新。
    const INSIDE: Duration = Duration::from_millis(16);
    const NEAR: Duration = Duration::from_millis(60);
    const FAR: Duration = Duration::from_millis(200);
    const IDLE: Duration = Duration::from_millis(1000);
    let mut left_at: Option<Instant> = None;
    let mut hovering = false;
    // 先让当前主机的页面加载完。
    let mut refreshed = Instant::now();
    let mut wait = Duration::from_secs(2);
    let mut looked: Option<Instant> = None;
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
                .map(|r| {
                    (
                        r.label.clone(),
                        r.parent.clone(),
                        r.docked,
                        r.shown,
                        r.through,
                        r.held,
                    )
                })
                .map(|r| (r, inner.slots.len()))
        };
        let Some(((label, parent, docked, shown, through, held), count)) = rail else {
            return;
        };
        let (Some(rail), Some(parent)) = (
            app.get_webview_window(&label),
            app.get_webview_window(&parent),
        ) else {
            tokio::time::sleep(IDLE).await;
            continue;
        };
        let front = parent.is_focused().unwrap_or(false);
        if !front && !shown {
            tokio::time::sleep(IDLE).await;
            continue;
        }
        if front && refreshed.elapsed() >= wait {
            refreshed = Instant::now();
            wait = SHOTS_EVERY;
            refresh(&app, &state);
        }
        if front && looked.is_none_or(|at| at.elapsed() > Duration::from_secs(2)) {
            looked = Some(Instant::now());
            follow_look(&app, &parent).await;
        }
        let (Some(point), Some(area), Some(window)) = (pointer(&app), frame(&rail), frame(&parent))
        else {
            tokio::time::sleep(IDLE).await;
            continue;
        };
        let (x, y) = (point.0 - area.x, point.1 - area.y);
        let inside = (0.0..area.w).contains(&x) && (0.0..area.h).contains(&y);
        // 点击默认由缩略图接收。只有确认停在空白处时才放行，避免快速点击落空。
        let blank = shown && inside && !held && !boxes(count, window).hit(count, x, y);
        if blank != through && rail.set_ignore_cursor_events(blank).is_ok() {
            let stage = app.state::<Stage>();
            let mut inner = stage.data();
            if let Some(rail) = inner.rail.as_mut().filter(|r| r.label == label) {
                rail.through = blank;
            }
        }
        if front && !docked {
            let wanted = if shown {
                if inside || held {
                    left_at = None;
                    true
                } else {
                    left_at.get_or_insert_with(Instant::now).elapsed() < Duration::from_millis(300)
                }
            } else {
                left_at = None;
                // 屏幕左边缘整段都能唤出，不必对准缩略图的高度。
                (0.0..3.0).contains(&x) && (window.y..window.y + window.h).contains(&point.1)
            };
            if wanted != shown {
                let handle = app.clone();
                let label = label.clone();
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
        let over = shown && inside;
        if over || hovering {
            let _ = rail.eval(format!("hover({x}, {y})"));
        }
        hovering = over;
        if hovering && front {
            prefetch(&app, &state, &parent);
        }
        let near = (-120.0..area.w + 120.0).contains(&x);
        tokio::time::sleep(if over {
            INSIDE
        } else if near || (front && shown && !docked) {
            NEAR
        } else {
            FAR
        })
        .await;
    }
}

/// 换主题后，缩略图栏跟着换颜色。
async fn follow_look(app: &AppHandle, parent: &WebviewWindow) {
    let Some(look) = crate::look::read(parent).await else {
        return;
    };
    let stage = app.state::<Stage>();
    let label = {
        let mut inner = stage.data();
        if inner.look == look {
            return;
        }
        inner.look = look.clone();
        inner.rail.as_ref().map(|r| r.label.clone())
    };
    for label in label.into_iter().chain([PLAY_LABEL.to_owned()]) {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.eval(format!("look({})", look.json()));
        }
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
            .map(|(_, value)| value.into_owned())
    };
    let stage = app.state::<Stage>();
    match url.path() {
        "/open" => {
            let id = query("key").and_then(|key| pick(&stage.data().slots, &key));
            let Some(id) = id else { return };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let state = app.state::<AppState>().inner().clone();
                let clicked = Instant::now();
                if let Err(err) = crate::workspace_switcher::switch_to_host(&app, &state, &id).await
                {
                    eprintln!("[4c-mac-tauri] 切换主机失败: {err}");
                    if let Some(window) =
                        app.get_webview_window(&state.pool().active_window_label())
                    {
                        crate::window_chrome::show_host_switch_error(&window, &err);
                    }
                } else {
                    eprintln!(
                        "[4c-mac-tauri] 点缩略图切换主机用时 {} ms",
                        clicked.elapsed().as_millis()
                    );
                }
            });
        }
        "/hold" | "/release" => {
            if let Some(rail) = stage.data().rail.as_mut() {
                rail.held = url.path() == "/hold";
            }
        }
        "/order" => {
            let next = {
                let mut inner = stage.data();
                if let Some(rail) = inner.rail.as_mut() {
                    rail.held = false;
                }
                let next = query("keys").and_then(|keys| reorder(&inner.slots, &keys));
                match &next {
                    Some(next) => inner.slots = next.clone(),
                    // 页面已经先换了位置，重发一次让它回到实际顺序。
                    None => inner.last = serde_json::Value::Null,
                }
                next
            };
            if let Some(next) = next {
                let saved = app
                    .state::<AppState>()
                    .config
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .update(|c| {
                        c.host_stage_order = next;
                        Ok(())
                    });
                if let Err(err) = saved {
                    eprintln!("[4c-mac-tauri] 无法保存主机缩略图顺序: {err}");
                }
            }
            redraw(app);
        }
        "/hide" => {
            let Some(id) = query("key").and_then(|key| pick(&stage.data().slots, &key)) else {
                return;
            };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let state = app.state::<AppState>().inner().clone();
                let window = app.get_webview_window(&state.pool().active_window_label());
                match (set_host_shown(&app, &state, &id, false), window) {
                    (Ok(()), Some(window)) => crate::window_chrome::show_notice(
                        &window,
                        "已从左侧隐藏，可在「管理主机」里恢复",
                    ),
                    (Err(err), Some(window)) => {
                        crate::window_chrome::show_host_switch_error(&window, &err);
                    }
                    _ => {}
                }
            });
        }
        // 页面加载期间推送的内容会丢失，准备好后再完整发一次。
        "/loaded" => {
            let look = {
                let mut inner = stage.data();
                inner.last = serde_json::Value::Null;
                inner.look.json()
            };
            for (label, window) in app.webview_windows() {
                if label.starts_with(LABEL_PREFIX) {
                    let _ = window.eval(format!("look({look})"));
                }
            }
            redraw(app);
        }
        path @ ("/ready" | "/landed" | "/skip") => {
            let Some(rev) = query("rev").and_then(|v| v.parse::<u64>().ok()) else {
                return;
            };
            let reply = stage.reply.lock().unwrap_or_else(|p| p.into_inner());
            if let Some((wanted, tx)) = reply.as_ref()
                && *wanted == rev
            {
                let _ = tx.try_send(path != "/skip");
            }
        }
        _ => {}
    }
}

fn pick(slots: &[String], key: &str) -> Option<String> {
    slots.iter().find(|id| stable_id(id) == key).cloned()
}

fn redraw(app: &AppHandle) {
    let app = app.clone();
    // 可能正在页面回调里，等它返回再处理。
    tauri::async_runtime::spawn(async move {
        let main = app.clone();
        let _ = app.run_on_main_thread(move || {
            let parent = main
                .state::<Stage>()
                .data()
                .rail
                .as_ref()
                .map(|r| r.parent.clone());
            if let Some(parent) = parent.and_then(|label| main.get_webview_window(&label)) {
                place(&main, &parent);
            }
        });
    });
}

/// 更新其他主机的缩略图。没打开过的先在后台打开，逐台进行。
fn refresh(app: &AppHandle, state: &AppState) {
    if app.state::<Stage>().refreshing.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    let state = state.clone();
    tauri::async_runtime::spawn(async move {
        let slots = app.state::<Stage>().data().slots.clone();
        for id in slots {
            if state.quitting.load(Ordering::SeqCst) || !enabled(&state) {
                break;
            }
            refresh_one(&app, &state, &id).await;
            redraw(&app);
        }
        app.state::<Stage>()
            .refreshing
            .store(false, Ordering::SeqCst);
    });
}

async fn refresh_one(app: &AppHandle, state: &AppState, id: &str) {
    if let Some(window) = app.get_webview_window(&pool_window_label_for_host(id)) {
        if state.pool().active_host_id() != id && painted(&window).await {
            shoot(app, &window, id, BACKGROUND_TIMEOUT).await;
        }
        return;
    }
    if id == LOCAL_HOST_ID {
        return;
    }
    {
        let stage = app.state::<Stage>();
        let mut inner = stage.data();
        if inner.tried.get(id).is_some_and(|at| at.elapsed() < RETRY) {
            return;
        }
        inner.tried.insert(id.to_owned(), Instant::now());
    }
    let Ok((window, kept)) = crate::workspace_switcher::preload_host(app, state, id).await else {
        return;
    };
    let mut ready = false;
    for _ in 0..24 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        ready = painted(&window).await;
        if ready {
            break;
        }
    }
    if ready {
        // 列表和消息在首屏之后才到。
        tokio::time::sleep(Duration::from_millis(1500)).await;
        shoot(app, &window, id, BACKGROUND_TIMEOUT).await;
    }
    if !ready || !kept {
        crate::workspace_switcher::discard_preload(app, state, id).await;
    }
    eprintln!("[4c-mac-tauri] 后台打开主机：页面就绪 {ready}，保留 {kept}");
}

/// 页面是否已经有内容，避免截到空白页。
async fn painted(window: &WebviewWindow) -> bool {
    let (tx, mut rx) = mpsc::channel(1);
    let asked = window.eval_with_callback(
        "document.readyState === 'complete' && (document.body?.innerText.trim().length ?? 0) > 8",
        move |raw| {
            let _ = tx.try_send(raw == "true");
        },
    );
    asked.is_ok()
        && matches!(
            tokio::time::timeout(Duration::from_secs(1), rx.recv()).await,
            Ok(Some(true))
        )
}

async fn snapshot(window: &WebviewWindow, width: Option<f64>, limit: Duration) -> Option<Arc<str>> {
    let (tx, rx) = oneshot::channel();
    webview_snapshot::capture(window, width, move |jpeg| {
        let _ = tx.send(jpeg);
    })
    .ok()?;
    let jpeg = tokio::time::timeout(limit, rx).await.ok()?.ok()??;
    let data = base64::engine::general_purpose::STANDARD.encode(jpeg);
    Some(format!("data:image/jpeg;base64,{data}").into())
}

/// 截下这台主机当前的画面。
async fn shoot(app: &AppHandle, window: &WebviewWindow, id: &str, limit: Duration) {
    // 动画首尾要和真窗口对得上，用原尺寸。
    let (full, small) = tokio::join!(
        snapshot(window, None, limit),
        snapshot(window, Some(THUMB_WIDTH * 1.5), limit)
    );
    if full.is_some() {
        app.state::<Stage>().data().shots.insert(
            id.to_owned(),
            Shot {
                full,
                small,
                taken: Some(Instant::now()),
            },
        );
    }
}

fn prefetch(app: &AppHandle, state: &AppState, parent: &WebviewWindow) {
    let id = {
        let pool = state.pool();
        if pool.active_window_label() != parent.label() {
            return;
        }
        pool.active_host_id().to_owned()
    };
    let stage = app.state::<Stage>();
    let recent = stage
        .data()
        .shots
        .get(&id)
        .is_some_and(|shot| shot.within(SHOT_REFRESH));
    if recent || stage.shooting.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    let parent = parent.clone();
    tauri::async_runtime::spawn(async move {
        shoot(&app, &parent, &id, BACKGROUND_TIMEOUT).await;
        app.state::<Stage>().shooting.store(false, Ordering::SeqCst);
    });
}

/// 正在播放的切换动画。
pub(crate) struct Flight {
    app: AppHandle,
    from: WebviewWindow,
    rail: WebviewWindow,
    early: Option<Early>,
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
    // 缩略图没显示时没有起点，直接切换更干净。
    let rail = {
        let inner = stage.data();
        inner.rail.as_ref().filter(|r| r.shown)?.label.clone()
    };
    let rail = app.get_webview_window(&rail)?;
    let started = Instant::now();
    let fresh = stage
        .data()
        .shots
        .get(from_id)
        .is_some_and(|shot| shot.within(SHOT_FRESH));
    if !fresh {
        shoot(app, from, from_id, STEP_TIMEOUT).await;
    }
    if from.is_fullscreen().unwrap_or(false) || stage.waiting.load(Ordering::SeqCst) > 1 {
        return None;
    }
    let window = frame(from)?;
    let play = app.get_webview_window(PLAY_LABEL)?;
    let (rail_x, _) = dock(window, screen_left(from));
    let origin = (rail_x.min(window.x) - PAD, window.y - PAD);
    let size = (window.x + window.w + PAD - origin.0, window.h + PAD * 2.0);
    let point = pointer(app).zip(frame(&rail));
    let (rev, index, script) = {
        let mut inner = stage.data();
        let index = inner.slots.iter().position(|id| id == to_id)?;
        // 当前主机不在左侧显示时，没有位置可以缩回去。
        if inner
            .hosts
            .iter()
            .any(|h| h.id == from_id && h.stage_hidden)
        {
            return None;
        }
        inner.rev += 1;
        let layout = boxes(inner.slots.len(), window);
        let mut view = serde_json::json!({ "box": layout, "index": index });
        view["flat"] = point
            .is_some_and(|((x, y), area)| {
                let (x, y) = (x - area.x, y - area.y);
                layout.hit(inner.slots.len(), x, y)
                    && ((y - MARGIN + 12.0) / layout.pitch).floor() == index as f64
            })
            .into();
        let side = |id: &str| {
            serde_json::json!({
                "name": inner.hosts.iter().find(|h| h.id == id).map(|h| h.label.as_str()).unwrap_or("4C"),
                "image": inner.shots.get(id).and_then(|s| s.full.as_deref()),
            })
        };
        view["rev"] = inner.rev.into();
        view["from"] = side(from_id);
        view["to"] = side(to_id);
        view["rail"] = serde_json::json!({ "x": rail_x - origin.0, "y": PAD });
        view["main"] = serde_json::json!({ "x": window.x - origin.0, "y": PAD, "w": window.w, "h": window.h, "r": CORNER });
        (inner.rev, index, format!("prepare({view})"))
    };
    let (tx, mut rx) = mpsc::channel(1);
    *stage.reply.lock().unwrap_or_else(|p| p.into_inner()) = Some((rev, tx));
    let _ = play.eval("clear()");
    let _ = play.set_size(LogicalSize::new(size.0, size.1));
    let _ = play.set_position(LogicalPosition::new(origin.0, origin.1));
    let _ = play.show();
    let _ = play.eval(script);
    let ready = matches!(
        tokio::time::timeout(STEP_TIMEOUT, rx.recv()).await,
        Ok(Some(true))
    );
    eprintln!(
        "[4c-mac-tauri] 切换动画准备 {} ms，画面已提前截好 {fresh}，可播放 {ready}",
        started.elapsed().as_millis(),
    );
    if !ready {
        stage.reply.lock().unwrap_or_else(|p| p.into_inner()).take();
        let _ = play.hide();
        return None;
    }
    // 缩略图栏留在原处，只有点中的那张飞出去。
    let _ = webview_snapshot::follow(&rail, None);
    let _ = rail.eval(format!("lift({index})"));
    let _ = play.eval("go()");
    let _ = from.hide();
    let early = app
        .get_webview_window(&pool_window_label_for_host(to_id))
        .map(|to| Early::new(from, to));
    let flown = Instant::now();
    // 新窗口在动画期间就画好，落地时不用再等。
    let (landed, ()) = tokio::join!(tokio::time::timeout(FLIGHT_LIMIT, rx.recv()), async {
        if let Some(early) = &early {
            drawn(&early.0).await;
        }
    });
    eprintln!(
        "[4c-mac-tauri] 切换动画播放 {} ms，按时落地 {}",
        flown.elapsed().as_millis(),
        landed.is_ok()
    );
    stage.reply.lock().unwrap_or_else(|p| p.into_inner()).take();
    Some(Flight {
        app: app.clone(),
        from: from.clone(),
        rail,
        early,
    })
}

/// 动画播放时，新窗口已在同一位置以几乎透明的状态开始绘制，落地时不会闪白或重新排版。
struct Early(WebviewWindow);

impl Early {
    fn new(from: &WebviewWindow, to: WebviewWindow) -> Self {
        let _ = webview_snapshot::set_alpha(&to, 0.01);
        if let Some((position, size)) = crate::workspace_switcher::capture_logical_geometry(from) {
            let _ = to.set_size(size);
            let _ = to.set_position(position);
        }
        let _ = to.show();
        Self(to)
    }
}

impl Drop for Early {
    /// 无论切换成功与否，都不能留下看不见的窗口。
    fn drop(&mut self) {
        let _ = webview_snapshot::set_alpha(&self.0, 1.0);
    }
}

/// 等页面真正画出两帧。
async fn drawn(window: &WebviewWindow) {
    let _ = window.eval(
        "window.__cccc4cDrawn = false; requestAnimationFrame(() => requestAnimationFrame(() => { window.__cccc4cDrawn = true; }))",
    );
    let started = Instant::now();
    while started.elapsed() < PAINT_LIMIT {
        let (tx, mut rx) = mpsc::channel(1);
        let asked = window.eval_with_callback("window.__cccc4cDrawn === true", move |raw| {
            let _ = tx.try_send(raw == "true");
        });
        if asked.is_err()
            || matches!(
                tokio::time::timeout(PAINT_LIMIT, rx.recv()).await,
                Ok(Some(true))
            )
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(12)).await;
    }
}

impl Flight {
    /// 露出真窗口。切换失败时先把原窗口放回来。
    pub(crate) async fn land(self, switched: bool) {
        if !switched {
            if let Some(early) = &self.early {
                let _ = early.0.hide();
            }
            let _ = self.from.show();
            let _ = self.from.set_focus();
            let _ = webview_snapshot::follow(&self.rail, Some(&self.from));
            let _ = self.rail.eval("lift(-1)");
        }
        let ready = self.early.is_some() && switched;
        drop(self.early);
        let Some(play) = self.app.get_webview_window(PLAY_LABEL) else {
            return;
        };
        let state = self.app.state::<AppState>().inner().clone();
        let label = state.pool().active_window_label();
        if let Some(window) = self.app.get_webview_window(&label) {
            tokio::join!(drawn(&self.rail), async {
                if !ready {
                    drawn(&window).await;
                }
            });
        }
        let _ = play.eval("finish()");
        tokio::time::sleep(Duration::from_millis(95)).await;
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
        let slots = arrange(&[], &ids(&["b", "c", "d"]), "a", &[]);
        assert_eq!(slots, ids(&["b", "c", "d"]));
        let slots = arrange(&slots, &ids(&["a", "b", "d"]), "c", &[]);
        assert_eq!(slots, ids(&["b", "a", "d"]));
        let slots = arrange(&slots, &ids(&["b", "c", "d"]), "a", &[]);
        assert_eq!(slots, ids(&["b", "c", "d"]));
    }

    #[test]
    fn only_the_space_around_thumbnails_lets_clicks_through() {
        let window = Rect {
            x: 300.0,
            y: 50.0,
            w: 1280.0,
            h: 840.0,
        };
        let layout = boxes(3, window);
        let rail = layout.rail(3, window, 110.0);
        assert!(rail.h < window.h);
        assert!(rail.y > window.y);
        for i in 0..3 {
            let top = MARGIN + layout.pitch * f64::from(i);
            assert!(layout.hit(3, LEFT + 10.0, top + 10.0));
            assert!(layout.hit(3, LEFT + 10.0, top + layout.th + 20.0));
            assert!(!layout.hit(3, 188.0, top + 10.0));
        }
        assert!(!layout.hit(3, LEFT + 10.0, 4.0));
        assert!(!layout.hit(3, LEFT + 10.0, rail.h - 4.0));
    }

    #[test]
    fn a_click_opens_the_named_host_even_after_the_list_changed() {
        let key = stable_id("c");
        assert_eq!(pick(&ids(&["b", "c", "d"]), &key).as_deref(), Some("c"));
        assert_eq!(pick(&ids(&["c"]), &key).as_deref(), Some("c"));
        assert_eq!(pick(&ids(&["b", "d"]), &key), None);
    }

    #[test]
    fn removed_and_added_hosts_keep_the_rest_in_place() {
        let slots = ids(&["b", "c", "d"]);
        assert_eq!(
            arrange(&slots, &ids(&["b", "d"]), "a", &[]),
            ids(&["b", "d"])
        );
        assert_eq!(
            arrange(&slots, &ids(&["b", "c", "d", "e"]), "a", &[]),
            ids(&["b", "c", "d", "e"])
        );
        // 当前主机被移除并回到本机。
        assert_eq!(
            arrange(&ids(&["a", "b"]), &ids(&["b"]), "a", &[]),
            ids(&["b"])
        );
    }

    #[test]
    fn dragged_order_survives_restart_switching_and_late_hosts() {
        let saved = ids(&["d", "b", "c"]);
        let start = |others: &[&str], active| arrange(&[], &ids(others), active, &saved);
        assert_eq!(start(&["b", "c", "d"], "a"), saved);
        // 重启后停在另一台主机上，排序时的当前主机补它的位置。
        assert_eq!(start(&["a", "c", "d"], "b"), ids(&["d", "a", "c"]));
        // 晚出现的主机回到自己的位置，新加的排在最后。
        let slots = start(&["c"], "a");
        let slots = arrange(&slots, &ids(&["b", "c", "d", "e"]), "a", &saved);
        assert_eq!(slots, ids(&["d", "b", "c", "e"]));
        // 切换主机仍然只换点中的位置。
        let slots = arrange(&slots, &ids(&["a", "b", "c", "e"]), "d", &saved);
        assert_eq!(slots, ids(&["a", "b", "c", "e"]));
    }

    #[test]
    fn reorder_needs_exactly_the_hosts_on_screen() {
        let slots = ids(&["b", "c", "d"]);
        let keys = |raw: &[&str]| {
            raw.iter()
                .map(|s| stable_id(s))
                .collect::<Vec<_>>()
                .join(",")
        };
        assert_eq!(
            reorder(&slots, &keys(&["d", "b", "c"])),
            Some(ids(&["d", "b", "c"]))
        );
        assert_eq!(reorder(&slots, &keys(&["d", "b"])), None);
        assert_eq!(reorder(&slots, &keys(&["d", "b", "b"])), None);
        assert_eq!(reorder(&slots, &keys(&["d", "b", "x"])), None);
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
