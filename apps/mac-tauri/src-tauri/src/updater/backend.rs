//! 本机独立运行的 CCCC 后台更新。检查、保留智能体和重启都由后台自己完成，这里只负责提醒与确认。
use super::card::{self, Offered, View};
use super::{Updates, automatic, check_menu_label, reset_menu};
use crate::AppState;
use crate::hosts::MAIN_WINDOW_LABEL;
use crate::sidecar::{ConnectionState, DaemonStatus};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Url, WebviewWindow};
use tokio::sync::mpsc;

mod paired;
pub(super) use paired::{Plan, plan};

/// 程序文件没变时后台只比对文件信息，不会运行它，也不联网。
const LOCAL_INTERVAL: Duration = Duration::from_secs(2 * 60);
/// 已提醒过的新版只偶尔复查，避免反复检查智能体状态。
const RECHECK_AFTER: Duration = Duration::from_secs(30 * 60);
const RESULT_TIMEOUT: Duration = Duration::from_secs(180);
const STATUS: &str = "/api/v1/update/status";
const NOT_STARTED: &str = "更新没有完成。请在「全部设置 → 更新」中查看原因。";
const DETAIL: &str = "智能体会继续工作。页面会断开几秒，打开的终端可能会关闭。";
const KEEP_REFUSED: &str = "有智能体暂时不能保留。请稍后再试，或在「全部设置 → 更新」中查看原因。";

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Offer {
    pub version: String,
    /// 同一版本号也可能是新构建，按构建标识区分。
    key: String,
    keep: bool,
    start: Value,
}

/// 只处理本机上由用户自己启动的后台。内置后台随 4C 更新，远端主机不在这里更新。
fn service(status: &DaemonStatus) -> Option<String> {
    if status.connection != ConnectionState::ConnectedExternal || status.managed_pid.is_some() {
        return None;
    }
    let base = status.base_url.as_deref()?.trim_end_matches('/');
    let url = Url::parse(base).ok()?;
    matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")).then(|| base.to_owned())
}

fn local_offer(result: &Value) -> Option<Offer> {
    let local = &result["check"]["local"];
    if result["local_restart"] != true || local["state"] != "rebuilt" {
        return None;
    }
    let source_id = local["source_id"].as_str()?;
    Some(Offer {
        version: local["version"].as_str()?.to_owned(),
        key: format!("local:{source_id}"),
        keep: local["keep"]["allowed"] == true,
        start: json!({"source":"local","token":local["token"].as_str()?,
            "source_id":source_id,"mode":"keep"}),
    })
}

fn release_offer(result: &Value) -> Option<Offer> {
    let check = &result["check"];
    if result["in_place"] != true || result["release_keep"] != true || check["status"] != "newer" {
        return None;
    }
    let version = check["latest"].as_str()?;
    Some(Offer {
        version: version.to_owned(),
        key: format!("release:{version}"),
        keep: true,
        start: json!({"source":"release","version":version,"mode":"keep"}),
    })
}

/// 经本机窗口里已登录的页面请求后台，沿用页面自己的权限。桌面壳不持有也不伪造登录凭据。
struct Page {
    window: WebviewWindow,
    base: String,
}

impl Page {
    fn open(app: &AppHandle) -> Option<Self> {
        let base = service(&app.state::<AppState>().sidecar.status())?;
        let window = app.get_webview_window(MAIN_WINDOW_LABEL)?;
        Some(Self { window, base })
    }

    /// 页面必须正停在这个后台上，否则脚本会落到别的来源。
    fn ready(&self) -> bool {
        match (self.window.url(), Url::parse(&self.base)) {
            (Ok(page), Ok(base)) => page.origin() == base.origin(),
            _ => false,
        }
    }

    async fn call(
        &self,
        method: &str,
        path: &str,
        body: Option<&Value>,
        limit: Duration,
    ) -> Option<Value> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        if !self.ready() {
            return None;
        }
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let origin = Url::parse(&self.base).ok()?.origin().ascii_serialization();
        self.window
            .eval(call_script(id, &origin, method, path, body))
            .ok()?;
        let deadline = Instant::now() + limit;
        while Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(300)).await;
            if let Some(mut reply) = self.take(id).await {
                return (reply["ok"] == true).then(|| reply["result"].take());
            }
        }
        None
    }

    async fn take(&self, id: u64) -> Option<Value> {
        let (tx, mut rx) = mpsc::channel(1);
        self.window
            .eval_with_callback(
                format!(
                    "(() => {{ const all = window.__ccccUpdateCalls || {{}}; const reply = all[{id}] ?? null; \
                     if (reply) delete all[{id}]; return reply; }})()"
                ),
                move |raw| {
                    let _ = tx.try_send(raw);
                },
            )
            .ok()?;
        let raw = tokio::time::timeout(Duration::from_secs(2), rx.recv())
            .await
            .ok()??;
        serde_json::from_str::<Value>(&raw)
            .ok()
            .filter(Value::is_object)
    }
}

/// 参数全部按 JSON 写入脚本，不拼接裸文本。
fn call_script(id: u64, origin: &str, method: &str, path: &str, body: Option<&Value>) -> String {
    let origin = json!(origin);
    let path = json!(path);
    let mut init = json!({"method":method,"mode":"same-origin","redirect":"error","headers":{"Content-Type":"application/json"}});
    if let Some(body) = body {
        init["body"] = json!(body.to_string());
    }
    format!(
        "(() => {{ if (location.origin !== {origin}) return; const all = (window.__ccccUpdateCalls ??= {{}}); \
         fetch({path}, {init}).then((r) => r.json()).then((v) => {{ all[{id}] = v; }}) \
         .catch(() => {{ all[{id}] = {{ ok: false }}; }}); }})()"
    )
}

async fn find(page: &Page, release: bool) -> Option<Offer> {
    let check = |path: &'static str| page.call("POST", path, None, Duration::from_secs(60));
    if let Some(offer) = check("/api/v1/update/check?source=local")
        .await
        .as_ref()
        .and_then(local_offer)
    {
        return Some(offer);
    }
    if !release {
        return None;
    }
    // 不能原位更新的安装不必联网检查。
    let status = page
        .call("GET", STATUS, None, Duration::from_secs(10))
        .await?;
    if status["in_place"] != true {
        return None;
    }
    check("/api/v1/update/check?source=release")
        .await
        .as_ref()
        .and_then(release_offer)
}

async fn refresh(app: &AppHandle, release: bool) -> Option<Offer> {
    let offer = match Page::open(app) {
        Some(page) => find(&page, release).await,
        None => None,
    };
    *app.state::<Updates>().backend() = offer.clone();
    offer
}

pub(super) fn watch(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let updates = app.state::<Updates>();
        let mut tick = tokio::time::interval(LOCAL_INTERVAL);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut released: Option<Instant> = None;
        let mut offered: Option<Instant> = None;
        loop {
            tokio::select! {
                _ = tick.tick() => {}
                _ = updates.wake.notified() => {
                    released = None;
                    offered = None;
                }
            }
            if app.state::<AppState>().quitting.load(Ordering::SeqCst) {
                return;
            }
            if !automatic(&app) {
                continue;
            }
            if offered.is_some_and(|at| at.elapsed() < RECHECK_AFTER) {
                continue;
            }
            let Ok(ready) = updates.ready.try_lock() else {
                continue;
            };
            // 复查已提醒的发布版时也要查发布版，否则会误清提醒。
            let release =
                offered.is_some() || released.is_none_or(|at| at.elapsed() >= super::INTERVAL);
            if release {
                released = Some(Instant::now());
            }
            let offer = refresh(&app, release).await;
            offered = offer.as_ref().map(|_| Instant::now());
            // 检查期间可能刚被关闭。
            if !automatic(&app) {
                *updates.backend() = None;
                continue;
            }
            reset_menu(&updates, ready.as_ref());
            // 两个更新一次只提醒一个，应用更新后会重新打开。
            match offer {
                Some(offer) if ready.is_none() => notify(&app, &offer),
                _ => {}
            }
        }
    });
}

fn notify(app: &AppHandle, offer: &Offer) {
    let postponed = {
        let state = app.state::<AppState>();
        let cfg = state.config.lock().unwrap_or_else(|p| p.into_inner());
        cfg.persisted.last_backend_notice.as_deref() == Some(&offer.key)
    };
    if !postponed {
        let view = View {
            title: format!("CCCC {} 可以更新", offer.version),
            body: DETAIL.into(),
            yes: Some("更新"),
            ..Default::default()
        };
        card::offer(app, view, Offered::Backend(offer.key.clone()));
    }
}

/// 有可更新的后台时确认并执行。返回 `false` 表示没有可更新的内容。
pub(super) async fn update(app: &AppHandle, accepted: Option<&str>) -> bool {
    let updates = app.state::<Updates>();
    updates.menu(
        crate::i18n::pick("Checking for Updates…", "正在检查更新…"),
        false,
    );
    // 令牌对应磁盘上的具体文件，更新前总是重新读取。
    let Some(offer) = refresh(app, true).await else {
        updates.menu(check_menu_label(), true);
        return false;
    };
    if accepted.is_some_and(|key| key != offer.key) {
        card::message(app, "后台版本已变化", "请重新检查更新。");
        return true;
    }
    if !offer.keep {
        card::message(app, "这次没有更新", KEEP_REFUSED);
        return true;
    }
    let title = format!("更新到 CCCC {}", offer.version);
    if accepted.is_none() && !card::ask(app, title, DETAIL, "更新").await {
        super::postpone(app, Offered::Backend(offer.key));
        return true;
    }
    updates.menu(crate::i18n::pick("Updating CCCC…", "正在更新 CCCC…"), false);
    card::busy(app, format!("正在更新到 CCCC {}…", offer.version));
    let applied = match Page::open(app) {
        Some(page) => apply(&page, &offer).await,
        None => Err(NOT_STARTED),
    };
    match applied {
        Ok(()) => {
            card::brief(
                app,
                format!("CCCC 已更新到 {}", offer.version),
                "智能体都在继续工作。",
            );
        }
        Err(reason) => card::message(app, "需要你看一下", reason),
    }
    *updates.backend() = None;
    true
}

async fn apply(page: &Page, offer: &Offer) -> Result<(), &'static str> {
    // 下载和校验发布版可能需要几分钟。
    let started = page
        .call(
            "POST",
            "/api/v1/update/start",
            Some(&offer.start),
            Duration::from_secs(15 * 60),
        )
        .await
        .ok_or(NOT_STARTED)?;
    let transaction = started["transaction"].as_str().ok_or(NOT_STARTED)?;
    let deadline = Instant::now() + RESULT_TIMEOUT;
    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let status = page.call("GET", STATUS, None, Duration::from_secs(5)).await;
        let Some(status) = status else {
            continue;
        };
        if let Some(result) = verified_outcome(&status["status"], transaction, &offer.version) {
            return result;
        }
    }
    Err("还没有收到更新结果。请稍后在「全部设置 → 更新」中查看。")
}

fn verified_outcome(
    status: &Value,
    transaction: &str,
    target: &str,
) -> Option<Result<(), &'static str>> {
    let result = outcome(&status["last"], transaction)?;
    if result.is_ok() && status["current"] != target {
        return Some(Err("后台版本尚未切换。请在「全部设置 → 更新」中核对。"));
    }
    Some(result)
}

/// `None` 表示这次更新还没有结果。
fn outcome(last: &Value, transaction: &str) -> Option<Result<(), &'static str>> {
    if last["transaction"] != transaction {
        return None;
    }
    if !matches!(last["result"].as_str(), Some("restarted" | "installed")) {
        return Some(Err("更新没有完成。请在「全部设置 → 更新」中查看原因。"));
    }
    let agents = &last["agents"];
    if agents["state"] == "observing" {
        return None;
    }
    let lost = agents["state"] != "observed"
        || ["not_back", "unconfirmed"]
            .iter()
            .any(|key| agents[key].as_array().is_none_or(|list| !list.is_empty()));
    Some(if lost {
        Err("暂时无法确认全部智能体已接回。请在「全部设置 → 更新」中查看。")
    } else {
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn local(state: &str, keep: bool) -> Value {
        json!({"local_restart":true,"check":{"local":{"state":state,"version":"1.0.1",
            "source_id":"build","token":"file","keep":{"allowed":keep}}}})
    }

    #[test]
    fn offers_only_a_new_build_and_always_keeps_agents() {
        assert_eq!(local_offer(&local("current", true)), None);
        assert_eq!(local_offer(&json!({"check":{"local":null}})), None);
        let offer = local_offer(&local("rebuilt", true)).expect("新构建");
        assert_eq!(offer.start["mode"], "keep");
        assert!(offer.keep);
        assert!(!local_offer(&local("rebuilt", false)).expect("新构建").keep);
    }

    #[test]
    fn release_needs_an_in_place_update_that_can_keep_agents() {
        let mut found = json!({"in_place":true,"release_keep":true,
            "check":{"status":"newer","latest":"1.0.1"}});
        assert_eq!(
            release_offer(&found).map(|offer| offer.version),
            Some("1.0.1".into())
        );
        found["release_keep"] = json!(false);
        assert_eq!(release_offer(&found), None);
    }

    #[test]
    fn page_call_quotes_every_value() {
        let script = call_script(
            7,
            "http://127.0.0.1:8848",
            "POST",
            "/api/v1/update/start",
            Some(&json!({"token":"a\"`${x}</script>"})),
        );
        assert!(script.contains(r#"fetch("/api/v1/update/start", "#));
        assert!(script.contains(r#"location.origin !== "http://127.0.0.1:8848""#));
        assert!(script.contains(r#""redirect":"error""#));
        assert!(script.contains(r#"a\\\"`${x}"#));
    }

    #[test]
    fn success_needs_this_update_and_every_agent_back() {
        let last = |result: &str, state: &str, lost: Value| {
            json!({"transaction":"t","result":result,
                "agents":{"state":state,"not_back":lost,"unconfirmed":[]}})
        };
        assert_eq!(
            outcome(&last("restarted", "observed", json!([])), "other"),
            None
        );
        assert_eq!(
            outcome(&last("restarted", "observing", json!([])), "t"),
            None
        );
        assert_eq!(
            outcome(&last("restarted", "observed", json!([])), "t"),
            Some(Ok(()))
        );
        for bad in [
            last("restarted", "observed", json!([{"actor_id":"a"}])),
            last("restarted", "unconfirmed", json!([])),
            last("installed", "not_observed", json!([])),
            last("abandoned", "not_observed", json!([])),
        ] {
            assert!(matches!(outcome(&bad, "t"), Some(Err(_))));
        }
        let mut status = json!({"current":"1.2.0","last":last("installed","observed",json!([]))});
        assert!(matches!(
            verified_outcome(&status, "t", "1.3.0"),
            Some(Err(_))
        ));
        status["current"] = json!("1.3.0");
        assert_eq!(verified_outcome(&status, "t", "1.3.0"), Some(Ok(())));
        assert_eq!(verified_outcome(&status, "other", "1.3.0"), None);
    }
}
