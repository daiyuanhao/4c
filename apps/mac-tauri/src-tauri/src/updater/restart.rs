//! 只在用户确认后安装，后台更新另需同一张卡片上明确同意。
use super::{Updates, backend, bundle_path, card};
use crate::AppState;
use crate::sidecar::ConnectionState;
use crate::workspace_switcher;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::Update;
use tokio::sync::mpsc;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Workspace {
    version: String,
    host_id: String,
    group_id: Option<String>,
    // Receipt only. No update request, proof or installation permission survives a restart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    backend_updated: Option<bool>,
}

fn valid_group(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

async fn current_workspace(app: &AppHandle, state: &AppState, version: &str) -> Workspace {
    let (host_id, label) = {
        let pool = state.pool();
        (pool.active_host_id().to_owned(), pool.active_window_label())
    };
    let mut workspace = Workspace {
        version: version.to_owned(),
        host_id,
        group_id: None,
        backend_updated: None,
    };
    let Some(window) = app.get_webview_window(&label) else {
        return workspace;
    };
    let (tx, mut rx) = mpsc::channel(1);
    // 与 Web 的现有选择偏好共用一份数据，不保存 URL、会话或登录参数。
    if window
        .eval_with_callback(
            "localStorage.getItem('cccc-selected-group-id')",
            move |result| {
                let _ = tx.try_send(result);
            },
        )
        .is_ok()
        && let Ok(Some(raw)) = tokio::time::timeout(Duration::from_millis(800), rx.recv()).await
    {
        workspace.group_id = serde_json::from_str::<String>(&raw)
            .ok()
            .filter(|id| valid_group(id));
    }
    workspace
}

fn save_workspace(state: &AppState, workspace: Option<Workspace>) -> Result<(), &'static str> {
    state
        .config
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .update(|prefs| {
            prefs.after_update = workspace;
            Ok(())
        })
        .map_err(|_| "无法保存当前工作组，尚未安装更新。")
}

pub(crate) async fn restore_workspace(app: &AppHandle, state: &AppState) {
    let saved = {
        let mut cfg = state.config.lock().unwrap_or_else(|p| p.into_inner());
        let Some(saved) = cfg.persisted.after_update.take() else {
            return;
        };
        let _ = cfg.save();
        saved
    };
    if saved.version == app.package_info().version.to_string() {
        let _ = workspace_switcher::restore_after_update(
            app,
            state,
            &saved.host_id,
            saved.group_id.as_deref().filter(|id| valid_group(id)),
        )
        .await;
        if let Some(updated) = saved.backend_updated {
            let status = state.sidecar.status();
            if updated && status.version.as_deref() == Some(&saved.version) {
                card::brief(
                    app,
                    format!("4C 和本机后台已更新至 {}", saved.version),
                    "智能体已全部接回。",
                );
            } else {
                card::message(
                    app,
                    "4C 已更新，后台需要核对",
                    "请在「全部设置 → 更新」中查看后台版本和智能体状态。",
                );
            }
        }
    }
}

const UNKNOWN: &str = "暂时无法确认内置服务是否空闲，未重启。请稍后再试。";

/// 在线成员也可能空闲。状态缺失或有隐藏的运行成员时，不能把“没看到忙”当成空闲。
fn groups_idle(payload: &Value) -> Result<bool, &'static str> {
    let groups = payload.get("result").unwrap_or(payload)["groups"]
        .as_array()
        .ok_or(UNKNOWN)?;
    for group in groups {
        let runtime = &group["runtime_status"];
        if runtime["available"] != true {
            return Err(UNKNOWN);
        }
        let running = runtime["running_actor_count"].as_u64().ok_or(UNKNOWN)?;
        let mut observed = 0;
        for actor in group["actor_summaries"].as_array().ok_or(UNKNOWN)? {
            if actor["fallback_switching"] == true {
                return Ok(false);
            }
            if !actor["running"].as_bool().ok_or(UNKNOWN)? {
                continue;
            }
            observed += 1;
            match actor["effective_working_state"].as_str() {
                Some("idle" | "done") => {}
                Some("working" | "waiting" | "stuck" | "starting") => return Ok(false),
                _ => return Err(UNKNOWN),
            }
        }
        if observed != running {
            return Err(UNKNOWN);
        }
    }
    Ok(true)
}

async fn idle(state: &AppState) -> Result<bool, &'static str> {
    let status = state.sidecar.status();
    // 外部服务独立运行，更新时不对其发重启指令，也不因远端离线锁死本机更新。
    if status.managed_pid.is_none() && status.connection != ConnectionState::Starting {
        return Ok(true);
    }
    let base = status.base_url.as_deref().ok_or(UNKNOWN)?;
    let payload = state
        .bridge
        .local_groups_payload(base)
        .await
        .map_err(|_| UNKNOWN)?;
    groups_idle(&payload)
}

async fn wait_until_idle(state: &AppState, updates: &Updates) -> Result<bool, &'static str> {
    updates.waiting.store(true, Ordering::SeqCst);
    updates.menu(
        crate::i18n::pick("Cancel Update When Idle", "取消空闲后更新"),
        true,
    );
    loop {
        if state.quitting.load(Ordering::SeqCst) || !updates.waiting.load(Ordering::SeqCst) {
            return Ok(false);
        }
        tokio::select! {
            _ = updates.cancel.notified() => continue,
            _ = tokio::time::sleep(Duration::from_secs(10)) => {}
        }
        let result = idle(state).await;
        if result != Ok(false) {
            if !updates.waiting.swap(false, Ordering::SeqCst) {
                return Ok(false);
            }
            return result;
        }
    }
}

pub(super) async fn confirm_install(
    app: &AppHandle,
    state: &AppState,
    updates: &Updates,
    update: &Update,
    accepted: bool,
    pair: Option<backend::Plan>,
) -> Result<(), &'static str> {
    let title = format!("更新到 4C {}", update.version);
    let initially_idle = idle(state).await?;
    {
        let mut cfg = state.config.lock().unwrap_or_else(|p| p.into_inner());
        if cfg.persisted.last_update_notice.as_deref() != Some(&update.version) {
            cfg.persisted.last_update_notice = Some(update.version.clone());
            let _ = cfg.save();
        }
    }
    let (body, button) = if initially_idle {
        super::offer_text(pair.is_some())
    } else {
        (
            "还有智能体在工作。等它们空闲后会自动更新，可在「4C」菜单中取消。",
            "空闲后更新",
        )
    };
    // 卡片上已经同意过，只有情况不同时才再问。
    let agreed = accepted && initially_idle;
    if !agreed && !card::ask(app, title, body, button).await {
        return Ok(());
    }
    if !idle(state).await? {
        if initially_idle
            && !card::ask(
                app,
                "有新的任务开始了".into(),
                "等智能体空闲后会自动更新，可在「4C」菜单中取消。",
                "空闲后更新",
            )
            .await
        {
            return Ok(());
        }
        card::brief(app, "空闲后会自动更新".into(), "可在「4C」菜单中取消。");
        if !wait_until_idle(state, updates).await? {
            return Ok(());
        }
    }
    updates.menu(
        crate::i18n::pick("Installing Update…", "正在安装更新…"),
        false,
    );
    card::busy(app, "正在安装更新…".into());
    let path = bundle_path(app)?;
    let mut workspace = current_workspace(app, state, &update.version).await;
    let bytes = std::fs::read(&path).map_err(|_| "更新包已被清理，请重新检查更新。")?;
    if state.quitting.load(Ordering::SeqCst) {
        return Ok(());
    }
    if !idle(state).await? {
        return Err("有新的任务正在运行，本次更新已暂停。");
    }
    workspace.backend_updated = pair.as_ref().map(|_| false);
    save_workspace(state, Some(workspace.clone()))?;
    // Tauri install 会重新验证字节与版本签名。耗时的解压、替换必须离开主线程。
    let installer = update.clone();
    let installed = tokio::task::spawn_blocking(move || installer.install(bytes)).await;
    if !matches!(installed, Ok(Ok(()))) {
        let _ = save_workspace(state, None);
        return Err("未能安装更新。请确认 4C 已移到「应用程序」文件夹，再重试。");
    }
    let _ = std::fs::remove_file(path);
    if let Some(plan) = pair {
        card::busy(
            app,
            format!("4C 已安装，正在更新本机后台至 {}…", update.version),
        );
        if plan.finish(app).await.is_ok() {
            workspace.backend_updated = Some(true);
            let _ = save_workspace(state, Some(workspace));
        }
    }
    state.quitting.store(true, Ordering::SeqCst);
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn group(status: &str) -> Value {
        json!({"runtime_status":{"running_actor_count":1,"available":true},
            "actor_summaries":[{"running":true,"effective_working_state":status},
                {"running":false,"effective_working_state":"stopped"}]})
    }

    #[test]
    fn online_is_not_busy_and_all_groups_must_be_idle() {
        assert_eq!(groups_idle(&json!({"groups":[]})), Ok(true));
        assert_eq!(
            groups_idle(&json!({"result":{"groups":[group("idle")]}})),
            Ok(true)
        );
        for status in ["working", "waiting", "stuck", "starting"] {
            assert_eq!(
                groups_idle(&json!({"groups":[group("idle"), group(status)]})),
                Ok(false)
            );
        }
        let mut switching = group("idle");
        switching["actor_summaries"][0]["fallback_switching"] = json!(true);
        assert_eq!(groups_idle(&json!({"groups":[switching]})), Ok(false));
    }

    #[test]
    fn unobservable_state_does_not_grant_restart() {
        let mut hidden = group("idle");
        hidden["runtime_status"]["running_actor_count"] = json!(2);
        for payload in [
            json!({"ok":false}),
            json!({"groups":[hidden]}),
            json!({"groups":[group("unknown")]}),
            json!({"groups":[{"runtime_status":{"available":false}}]}),
        ] {
            assert!(groups_idle(&payload).is_err());
        }
    }

    #[test]
    fn restore_uses_only_group_ids() {
        assert!(valid_group("g_live-123"));
        for bad in [
            "",
            "/ui/?group=g_test",
            "g_test&other=1",
            "https://example.test",
            &"x".repeat(129),
        ] {
            assert!(!valid_group(bad));
        }
    }

    #[test]
    fn legacy_workspace_has_no_permission_to_start_a_backend_update() {
        let previous: Workspace = serde_json::from_value(json!({
            "version":"1.0.0","host_id":"local","group_id":"g_test"
        }))
        .expect("legacy receipt");
        assert!(previous.backend_updated.is_none());
        let data = serde_json::to_value(Workspace {
            backend_updated: Some(true),
            ..previous
        })
        .expect("receipt");
        assert_eq!(
            data,
            json!({"version":"1.0.0","host_id":"local","group_id":"g_test","backend_updated":true})
        );
    }
}
