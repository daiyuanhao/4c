//! 右下角的更新卡片。它是 4C 自己的小窗口，网页内容碰不到上面的按钮，也不会抢走输入焦点。
use super::Updates;
use crate::AppState;
use crate::host_manager_ui::UPDATE_CARD_URL;
use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tokio::sync::{mpsc, oneshot};

pub(crate) const LABEL_PREFIX: &str = "update-card-";
const WIDTH: f64 = 336.0;
/// 卡片四周留给阴影的透明边。
const PAD: f64 = 24.0;
const EDGE: f64 = 16.0;
/// 读不到输入框位置时，避开单行输入框和状态栏。
const FALLBACK_BOTTOM: f64 = 150.0;
const POLL: Duration = Duration::from_millis(700);
/// 输入框上沿到窗口底部的距离，以及页面当前是否深色。
const METRICS: &str = r#"(() => {
  const right = innerWidth - 360;
  const tops = [...document.querySelectorAll("[data-composer-surface],[data-app-status-bar]")]
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0 && r.right > right && r.top > innerHeight / 3)
    .map((r) => r.top);
  return { bottom: tops.length ? innerHeight - Math.min(...tops) : 0,
    dark: document.documentElement.classList.contains("dark") };
})()"#;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub(super) struct View {
    pub title: String,
    pub body: String,
    pub yes: Option<&'static str>,
    pub no: Option<&'static str>,
    /// 是否提供「不再提醒」。
    pub off: bool,
    pub busy: bool,
}

/// 卡片按钮的去向。
enum Reply {
    /// 只是告知，点了就收起。
    Close,
    /// 自动检查发现的新版，同意后开始更新。
    Offer(Offered),
    /// 更新流程正在等待回答。
    Ask(oneshot::Sender<bool>),
}

/// 用户决定以后再说时，记住是哪个版本。
#[derive(Clone, Debug, PartialEq)]
pub(super) enum Offered {
    App(String, Option<super::backend::Plan>),
    Backend(String),
}

struct Shown {
    label: String,
    parent: String,
    size: Option<f64>,
    bottom: f64,
    dark: bool,
}

#[derive(Default)]
pub(super) struct Card {
    rev: u64,
    current: Option<(View, Reply)>,
    window: Option<Shown>,
    polling: bool,
}

pub(super) fn offer(app: &AppHandle, mut view: View, what: Offered) {
    {
        let updates = app.state::<Updates>();
        let card = updates.card();
        // 已在提醒同一个版本，或卡片正显示进度和结果时不打断，之后还会再检查。
        match &card.current {
            None => {}
            Some((_, Reply::Offer(shown))) if *shown != what => {}
            Some(_) => return,
        }
    }
    view.no = Some("稍后");
    view.off = true;
    set(app, Some((view, Reply::Offer(what))));
}

pub(super) async fn ask(app: &AppHandle, title: String, body: &str, yes: &'static str) -> bool {
    let (tx, rx) = oneshot::channel();
    let view = View {
        title,
        body: body.into(),
        yes: Some(yes),
        no: Some("稍后"),
        ..Default::default()
    };
    set(app, Some((view, Reply::Ask(tx))));
    rx.await.unwrap_or(false)
}

pub(super) fn busy(app: &AppHandle, title: String) {
    let view = View {
        title,
        busy: true,
        ..Default::default()
    };
    set(app, Some((view, Reply::Close)));
}

/// 需要用户看到的结果，点「好」才收起。
pub(super) fn message(app: &AppHandle, title: &str, body: &str) {
    let view = View {
        title: title.into(),
        body: body.into(),
        yes: Some("好"),
        ..Default::default()
    };
    set(app, Some((view, Reply::Close)));
}

/// 几秒后自己收起的提示。
pub(super) fn brief(app: &AppHandle, title: String, body: &str) {
    let view = View {
        title,
        body: body.into(),
        ..Default::default()
    };
    let rev = set(app, Some((view, Reply::Close)));
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        if app.state::<Updates>().card().rev == rev {
            set(&app, None);
        }
    });
}

/// 收起还没有回答的提醒，不影响正在进行的更新。
pub(super) fn withdraw_offer(app: &AppHandle) {
    let offered = matches!(
        app.state::<Updates>().card().current,
        Some((_, Reply::Offer(_)))
    );
    if offered {
        set(app, None);
    }
}

/// 收起「正在检查」这类进度。
pub(super) fn clear_busy(app: &AppHandle) {
    let busy = matches!(&app.state::<Updates>().card().current, Some((view, _)) if view.busy);
    if busy {
        set(app, None);
    }
}

fn set(app: &AppHandle, next: Option<(View, Reply)>) -> u64 {
    let updates = app.state::<Updates>();
    let mut card = updates.card();
    card.rev += 1;
    let rev = card.rev;
    card.current = next;
    match &card.current {
        None => {
            if let Some(shown) = card.window.take() {
                close(app, &shown.label, true);
            }
        }
        Some((view, _)) => {
            if let Some(window) = card
                .window
                .as_ref()
                .and_then(|shown| app.get_webview_window(&shown.label))
            {
                let _ = window.eval(format!("render({})", payload(rev, view)));
            }
            if !card.polling {
                card.polling = true;
                tauri::async_runtime::spawn(follow(app.clone()));
            }
        }
    }
    rev
}

fn payload(rev: u64, view: &View) -> String {
    let mut value = serde_json::json!(view);
    value["rev"] = rev.into();
    value.to_string()
}

fn close(app: &AppHandle, label: &str, animated: bool) {
    let Some(window) = app.get_webview_window(label) else {
        return;
    };
    if !animated {
        let _ = window.destroy();
        return;
    }
    let _ = window.eval("leave()");
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(180)).await;
        let _ = window.destroy();
    });
}

/// 有内容期间跟随当前主机窗口：切换主机、输入框变高或换主题时调整位置与配色。
async fn follow(app: AppHandle) {
    loop {
        {
            let updates = app.state::<Updates>();
            let mut card = updates.card();
            if card.current.is_none() || app.state::<AppState>().quitting.load(Ordering::SeqCst) {
                card.polling = false;
                return;
            }
        }
        // 窗口不在眼前时不打扰，等它回来再显示。
        let label = app.state::<AppState>().pool().active_window_label();
        if let Some(parent) = app.get_webview_window(&label).filter(on_screen) {
            let (bottom, dark) = metrics(&parent).await;
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || attach(&handle, &parent, bottom, dark));
        }
        tokio::time::sleep(POLL).await;
    }
}

fn on_screen(window: &WebviewWindow) -> bool {
    window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(true)
}

async fn metrics(parent: &WebviewWindow) -> (f64, bool) {
    let (tx, mut rx) = mpsc::channel(1);
    let asked = parent.eval_with_callback(METRICS, move |raw| {
        let _ = tx.try_send(raw);
    });
    let reply = match asked {
        Ok(()) => tokio::time::timeout(Duration::from_secs(1), rx.recv())
            .await
            .ok()
            .flatten(),
        Err(_) => None,
    };
    let value = reply
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .unwrap_or_default();
    // 页面内容不可信，只接受合理范围内的高度。
    let bottom = value["bottom"]
        .as_f64()
        .filter(|v| (0.0..=1200.0).contains(v))
        .unwrap_or(FALLBACK_BOTTOM);
    (bottom, value["dark"] == true)
}

fn attach(app: &AppHandle, parent: &WebviewWindow, bottom: f64, dark: bool) {
    let updates = app.state::<Updates>();
    let mut card = updates.card();
    let Some(view) = card.current.as_ref().map(|(view, _)| view.clone()) else {
        return;
    };
    if let Some(shown) = card.window.as_mut()
        && shown.parent == parent.label()
        && let Some(window) = app.get_webview_window(&shown.label)
    {
        if shown.dark != dark {
            shown.dark = dark;
            let _ = window.eval(format!("theme({dark})"));
        }
        if shown.bottom != bottom {
            shown.bottom = bottom;
            place(&window, parent, shown);
        }
        return;
    }
    if let Some(old) = card.window.take() {
        close(app, &old.label, false);
    }
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let label = format!("{LABEL_PREFIX}{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let window = match build(app, parent, &label, &payload(card.rev, &view), dark) {
        Ok(window) => window,
        Err(err) => {
            eprintln!("[4c-mac-tauri] 无法显示更新卡片: {err}");
            return;
        }
    };
    let handle = app.clone();
    let owner = parent.clone();
    let mine = window.label().to_owned();
    parent.on_window_event(move |event| {
        if !matches!(event, WindowEvent::Resized(_)) {
            return;
        }
        let updates = handle.state::<Updates>();
        // 创建和移动窗口时可能在同一线程触发事件，此时跳过，下次跟随会补上。
        let Ok(card) = updates.card.try_lock() else {
            return;
        };
        if let Some(shown) = card.window.as_ref().filter(|shown| shown.label == mine)
            && let Some(window) = handle.get_webview_window(&shown.label)
        {
            place(&window, &owner, shown);
        }
    });
    card.window = Some(Shown {
        label,
        parent: parent.label().to_owned(),
        size: None,
        bottom,
        dark,
    });
}

fn build(
    app: &AppHandle,
    parent: &WebviewWindow,
    label: &str,
    view: &str,
    dark: bool,
) -> tauri::Result<WebviewWindow> {
    let url = Url::parse(UPDATE_CARD_URL).map_err(|_| tauri::Error::WebviewNotFound)?;
    let handle = app.clone();
    WebviewWindowBuilder::new(app, label, WebviewUrl::CustomProtocol(url))
        .initialization_script(format!("window.__view = {view}; window.__dark = {dark};"))
        .on_navigation(move |url| {
            if url.scheme() == "cccc-shell" {
                // 先让导航回调返回，再处理按钮。
                let app = handle.clone();
                let url = url.clone();
                tauri::async_runtime::spawn(async move {
                    let main = app.clone();
                    let _ = app.run_on_main_thread(move || receive(&main, &url));
                });
                return false;
            }
            url.as_str() == UPDATE_CARD_URL
        })
        .title("4C 更新")
        .inner_size(WIDTH + PAD * 2.0, 160.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .focusable(false)
        .focused(false)
        .accept_first_mouse(true)
        .visible(false)
        .parent(parent)?
        .build()
}

fn place(window: &WebviewWindow, parent: &WebviewWindow, shown: &Shown) {
    let Some(height) = shown.size else { return };
    let scale = parent.scale_factor().unwrap_or(1.0);
    let (Ok(at), Ok(size)) = (parent.inner_position(), parent.inner_size()) else {
        return;
    };
    let (at, size) = (at.to_logical::<f64>(scale), size.to_logical::<f64>(scale));
    let (x, y) = origin(size.width, size.height, height, shown.bottom);
    let _ = window.set_size(LogicalSize::new(WIDTH + PAD * 2.0, height + PAD * 2.0));
    let _ = window.set_position(LogicalPosition::new(at.x + x, at.y + y));
}

/// 小窗口左上角相对主窗口的位置。输入框再高也不让卡片越过顶栏。
fn origin(width: f64, height: f64, card: f64, bottom: f64) -> (f64, f64) {
    let x = width - WIDTH - EDGE - PAD;
    let gap = if bottom > 0.0 { 12.0 } else { EDGE };
    let y = (height - bottom - gap - card).max(56.0) - PAD;
    (x, y)
}

#[derive(Debug, PartialEq)]
enum Signal {
    Size(f64),
    Yes,
    No,
    Off,
}

fn signal(url: &Url) -> Option<(u64, Signal)> {
    if url.host_str() != Some("update") {
        return None;
    }
    let query = |key: &str| {
        url.query_pairs()
            .find(|(name, _)| name == key)
            .and_then(|(_, value)| value.parse::<u64>().ok())
    };
    let signal = match url.path() {
        "/size" => Signal::Size(query("h")?.clamp(40, 400) as f64),
        "/yes" => Signal::Yes,
        "/no" => Signal::No,
        "/off" => Signal::Off,
        _ => return None,
    };
    Some((query("rev")?, signal))
}

fn receive(app: &AppHandle, url: &Url) {
    let Some((rev, signal)) = signal(url) else {
        return;
    };
    let updates = app.state::<Updates>();
    let mut card = updates.card();
    // 内容已换时，上一张卡片的点击不能算到新内容上。
    if card.rev != rev {
        return;
    }
    if let Signal::Size(height) = signal {
        if let Some(shown) = card.window.as_mut()
            && let Some(window) = app.get_webview_window(&shown.label)
            && let Some(parent) = app.get_webview_window(&shown.parent)
        {
            shown.size = Some(height);
            place(&window, &parent, shown);
            let _ = window.show();
            let _ = window.eval("enter()");
        }
        return;
    }
    let Some((_, reply)) = card.current.take() else {
        return;
    };
    drop(card);
    let accepted = signal == Signal::Yes;
    match reply {
        Reply::Close => {
            set(app, None);
        }
        // 同意后原地换成进度，更新流程结束时会换成结果或收起。
        Reply::Ask(answer) => {
            if accepted {
                busy(app, "正在准备更新…".into());
            } else {
                set(app, None);
            }
            let _ = answer.send(accepted);
        }
        Reply::Offer(what) => {
            if accepted {
                busy(app, "正在准备更新…".into());
            } else {
                set(app, None);
            }
            match signal {
                Signal::Yes => super::accept(app, what),
                Signal::Off => super::set_automatic(app, false),
                _ => super::postpone(app, what),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rests_above_the_message_box_and_below_the_top_bar() {
        let (x, y) = origin(1280.0, 840.0, 110.0, 150.0);
        assert_eq!(x + PAD + WIDTH + EDGE, 1280.0);
        assert_eq!(y + PAD + 110.0 + 12.0, 840.0 - 150.0);
        assert_eq!(origin(900.0, 620.0, 110.0, 600.0).1 + PAD, 56.0);
    }

    #[test]
    fn accepts_only_its_own_signals() {
        let read = |raw: &str| signal(&Url::parse(raw).expect("地址"));
        assert_eq!(
            read("cccc-shell://update/yes?rev=3"),
            Some((3, Signal::Yes))
        );
        assert_eq!(
            read("cccc-shell://update/size?rev=3&h=9000"),
            Some((3, Signal::Size(400.0)))
        );
        for bad in [
            "cccc-shell://update/yes",
            "cccc-shell://update/install?rev=3",
            "cccc-shell://hosts?rev=3",
        ] {
            assert_eq!(read(bad), None);
        }
    }
}
