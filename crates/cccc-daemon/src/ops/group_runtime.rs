use cccc_contracts::GroupState;
use cccc_core::actors;
use cccc_core::{GroupDoc, registry::GroupMeta};
use serde_json::{Value, json};

use crate::ops::actor_runtime_status;

pub fn status(home: &cccc_core::HomeLayout, group: &GroupDoc) -> Value {
    crate::session_owner::read_scope(|| status_snapshot(home, group))
}

fn status_snapshot(home: &cccc_core::HomeLayout, group: &GroupDoc) -> Value {
    if crate::session_owner::require_available(home, Some(&group.group_id), None).is_err() {
        return json!({"lifecycle_state":group.state,"available":false});
    }
    let running: Vec<_> = group
        .actors
        .iter()
        .filter(|actor| actor.enabled && actor_runtime_status::resolve(home, group, actor).running)
        .collect();
    let lifecycle = if running.is_empty() && group.state == GroupState::Stopped {
        GroupState::Stopped
    } else {
        group.state
    };
    json!({
        "lifecycle_state": lifecycle,
        "available": true,
        "runtime_running": !running.is_empty(),
        "running_actor_count": running.len(),
        "has_running_foreman": running.iter().any(|actor| {
            actors::effective_role(group, &actor.id) == Some(cccc_contracts::ActorRole::Foreman)
        }),
    })
}

/// A local default address, independent of the shared Group's owner role.
/// Never promote the next actor when the first visible one is unavailable.
pub(super) fn local_foreman_id<'a>(
    home: &cccc_core::HomeLayout,
    group: &'a GroupDoc,
) -> Option<&'a str> {
    let shared = group
        .extra
        .get(cccc_core::shared_group::store::SHARED_GROUP_KEY)?
        .as_object()?;
    let actor = actors::visible(group).next()?;
    if !actor.enabled
        || shared.get("read_only") == Some(&Value::Bool(true))
        || shared.get("leaving") == Some(&Value::Bool(true))
        || shared
            .get("over_limit")
            .and_then(Value::as_array)
            .is_some_and(|ids| ids.iter().any(|id| id == &actor.id))
        || !actor_runtime_status::resolve(home, group, actor).available
        || !matches!(
            super::actor_runtime::retirement(home, &group.group_id, actor),
            Ok(None)
        )
    {
        return None;
    }
    Some(&actor.id)
}

pub fn group(home: &cccc_core::HomeLayout, group: GroupDoc) -> Value {
    crate::session_owner::read_scope(|| group_snapshot(home, group))
}

fn group_snapshot(home: &cccc_core::HomeLayout, mut group: GroupDoc) -> Value {
    let runtime_status = status(home, &group);
    let desired_running = group.running;
    let available = runtime_status["available"].as_bool() != Some(false);
    group.strip_private_extensions();
    let mut value = serde_json::to_value(&group).unwrap_or_else(|_| json!({}));
    if let Some(object) = value.as_object_mut() {
        if let Some(shared) = object
            .get_mut(cccc_core::shared_group::store::SHARED_GROUP_KEY)
            .and_then(Value::as_object_mut)
        {
            shared.insert(
                "local_foreman_id".into(),
                json!(local_foreman_id(home, &group)),
            );
        }
        // Stashed primaries may contain primary `env`; never expose via group_show.
        object.remove(cccc_core::fallback_primaries::KEY);
        object.remove(cccc_core::fallback_auto::KEY);
        object.insert("desired_running".into(), Value::Bool(desired_running));
        object.insert("runtime_status".into(), runtime_status.clone());
        if available {
            object.insert("running".into(), runtime_status["runtime_running"].clone());
        } else {
            // Configuration writes have already succeeded. Omit observations
            // rather than report a failed write or invent a stopped process.
            object.remove("running");
        }
        if let Some(items) = object.get_mut("actors").and_then(Value::as_array_mut) {
            for (item, actor) in items.iter_mut().zip(&group.actors) {
                super::actor_secrets::redact_public_env(item);
                item["role"] = serde_json::to_value(actors::effective_role(&group, &actor.id))
                    .unwrap_or(Value::Null);
                super::actor_runtime::apply_fallback_projection(home, &group, actor, item);
                let status = actor_runtime_status::resolve(home, &group, actor);
                if status.available {
                    item["running"] = Value::Bool(status.running);
                    item["pid"] = status
                        .pid
                        .map_or(Value::Null, |pid| Value::from(u64::from(pid)));
                } else if let Some(item) = item.as_object_mut() {
                    item.remove("running");
                    item.remove("pid");
                    item.extend(super::working_state::runtime_actor_fields(
                        home, actor, &group, false,
                    ));
                }
            }
        }
    }
    value
}

pub(super) fn summary(
    home: &cccc_core::HomeLayout,
    meta: GroupMeta,
    group: &GroupDoc,
    include_manual_start: bool,
) -> Value {
    crate::session_owner::read_scope(|| summary_snapshot(home, meta, group, include_manual_start))
}

fn summary_snapshot(
    home: &cccc_core::HomeLayout,
    meta: GroupMeta,
    group: &GroupDoc,
    include_manual_start: bool,
) -> Value {
    let (runtime_status, actor_summaries) =
        summary_runtime_and_actors(home, group, include_manual_start);
    let mut value = serde_json::to_value(meta).unwrap_or_else(|_| json!({}));
    if let Some(object) = value.as_object_mut() {
        object.insert("desired_running".into(), Value::Bool(group.running));
        object.insert("state".into(), json!(group.state));
        object.insert("runtime_status".into(), runtime_status.clone());
        object.insert("actor_summaries".into(), Value::Array(actor_summaries));
        if let Some(scope_url) = active_scope_url(group) {
            object.insert("active_scope_url".into(), Value::String(scope_url));
        }
        if let Some(shared) = shared_marker(group) {
            object.insert("shared".into(), shared);
        }
        if runtime_status["available"].as_bool() != Some(false) {
            object.insert("running".into(), runtime_status["runtime_running"].clone());
        } else {
            object.remove("running");
        }
    }
    value
}

/// 单次遍历同时计算 `runtime_status` 与侧边栏所需轻量成员摘要，
/// 复用 `actor_listing::sidebar_summary_item` 与 `/actors` 保持同源语义。
fn summary_runtime_and_actors(
    home: &cccc_core::HomeLayout,
    group: &GroupDoc,
    include_manual_start: bool,
) -> (Value, Vec<Value>) {
    let owner_available =
        crate::session_owner::require_available(home, Some(&group.group_id), None).is_ok();
    let mut running_count = 0usize;
    let mut has_running_foreman = false;
    let mut actor_summaries = Vec::new();

    for actor in &group.actors {
        let visible = actor.internal_kind.is_none();
        if !actor.enabled {
            continue;
        }
        if !owner_available {
            if visible {
                actor_summaries.push(super::actor_listing::sidebar_summary_item(
                    home,
                    group,
                    actor,
                    None,
                    include_manual_start,
                ));
            }
            continue;
        }
        let status = actor_runtime_status::resolve(home, group, actor);
        if status.running {
            running_count += 1;
            if !has_running_foreman
                && actors::effective_role(group, &actor.id)
                    == Some(cccc_contracts::ActorRole::Foreman)
            {
                has_running_foreman = true;
            }
        }
        if visible {
            actor_summaries.push(super::actor_listing::sidebar_summary_item(
                home,
                group,
                actor,
                Some(status),
                include_manual_start,
            ));
        }
    }

    let runtime_status = if !owner_available {
        json!({"lifecycle_state": group.state, "available": false})
    } else {
        let lifecycle = if running_count == 0 && group.state == GroupState::Stopped {
            GroupState::Stopped
        } else {
            group.state
        };
        json!({
            "lifecycle_state": lifecycle,
            "available": true,
            "runtime_running": running_count > 0,
            "running_actor_count": running_count,
            "has_running_foreman": has_running_foreman,
        })
    };

    (runtime_status, actor_summaries)
}

fn active_scope_url(group: &GroupDoc) -> Option<String> {
    let active_key = group.active_scope_key.trim();
    if !active_key.is_empty()
        && let Some(scope) = group
            .scopes
            .iter()
            .find(|scope| scope.scope_key.trim() == active_key && !scope.url.trim().is_empty())
    {
        return Some(scope.url.trim().to_owned());
    }
    group
        .scopes
        .iter()
        .find(|scope| !scope.url.trim().is_empty())
        .map(|scope| scope.url.trim().to_owned())
}

/// What the sidebar shows for a shared Group (CCCC_SHARED_GROUP_V1): whether this
/// replica owns it, and the owner's name. Absent for an ordinary Group.
fn shared_marker(group: &GroupDoc) -> Option<Value> {
    let shared = group
        .extra
        .get(cccc_core::shared_group::store::SHARED_GROUP_KEY)?;
    let owner = shared["owner"].as_bool().unwrap_or(false);
    let owner_name = shared["people"]
        .as_array()
        .and_then(|people| people.iter().find(|person| person["owner"] == true))
        .and_then(|person| person["name"].as_str());
    let mut marker = json!({
        "owner": owner,
        "read_only": shared["read_only"].as_bool().unwrap_or(false),
    });
    if let Some(handle) = shared["handle"].as_str() {
        marker["handle"] = json!(handle);
    }
    if let Some(wire_group) = shared["wire_group"].as_str() {
        marker["wire_group"] = json!(wire_group);
    }
    if shared["revoked"]
        .as_object()
        .is_some_and(|revoked| !revoked.is_empty())
    {
        marker["revoked"] = shared["revoked"].clone();
    }
    if let Some(name) = owner_name {
        marker["owner_name"] = json!(name);
    }
    Some(marker)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_groups_are_marked_in_the_list() {
        let temporary = tempfile::tempdir().expect("isolated home");
        let home = cccc_core::HomeLayout::from_path(temporary.path()).expect("layout");
        let store = cccc_core::GroupStore::new(home.clone()).expect("store");
        let mut doc = store.create("shared", "").expect("group");
        let meta = store.list().expect("list").remove(0);
        assert!(
            summary(&home, meta.clone(), &doc, false)
                .get("shared")
                .is_none()
        );
        doc.extra.insert(
            cccc_core::shared_group::store::SHARED_GROUP_KEY.into(),
            json!({"handle":"bob","owner":false,"read_only":false,
                "people":[{"handle":"alice","name":"Alice","owner":true,"removed":false}]}),
        );
        assert_eq!(
            summary(&home, meta, &doc, false)["shared"],
            json!({"owner": false, "read_only": false, "owner_name": "Alice", "handle": "bob"})
        );
    }

    #[test]
    fn group_projection_drops_legacy_credentials_without_changing_the_source() {
        let temporary = tempfile::tempdir().unwrap();
        let home = cccc_core::HomeLayout::from_path(temporary.path()).unwrap();
        let store = cccc_core::GroupStore::new(home.clone()).unwrap();
        let mut doc = store.create("test", "").unwrap();
        let mut actor = cccc_contracts::Actor::new("member");
        actor
            .env
            .insert("API_TOKEN".into(), "synthetic-private-marker".into());
        actor.env.insert("LANG".into(), "en_US.UTF-8".into());
        doc.actors.push(actor);
        doc.automation.insert(
            "legacy".into(),
            json!([{"web_token":"synthetic-private-marker"}]),
        );
        for key in [
            "web_token",
            "webTokens",
            "user_tokens",
            "admin_access_token",
            "web-password",
        ] {
            doc.extra
                .insert(key.into(), json!("synthetic-private-marker"));
        }
        doc.extra.insert(
            "settings".into(),
            json!({"web_token_configured":true,"web_token":"synthetic-private-marker"}),
        );
        store.save(&doc).unwrap();
        let projected = group(&home, store.load(&doc.group_id).unwrap());
        assert!(!projected.to_string().contains("synthetic-private-marker"));
        assert!(projected.get("web_token").is_none());
        assert_eq!(projected["actors"][0]["env"], json!({"LANG":"en_US.UTF-8"}));
        assert_eq!(store.load(&doc.group_id).unwrap().actors[0].env.len(), 2);
        assert_eq!(projected["settings"], json!({"web_token_configured":true}));
        assert_eq!(store.load(&doc.group_id).unwrap().extra, doc.extra);
    }

    #[test]
    fn group_projection_omits_private_browser_targets() {
        let temporary = tempfile::tempdir().expect("isolated home");
        let home = cccc_core::HomeLayout::from_path(temporary.path()).expect("layout");
        let store = cccc_core::GroupStore::new(home.clone()).expect("store");
        let mut doc = store.create("group view", "").expect("group");
        let targets = json!({"actor":{"last_error":"private-diagnostic-marker"}});
        doc.extra.insert(
            actors::WEB_MODEL_BROWSER_TARGETS_KEY.into(),
            targets.clone(),
        );
        store.save(&doc).expect("save");
        let id = doc.group_id.clone();
        let projected = group(&home, doc);
        assert!(
            projected
                .get(actors::WEB_MODEL_BROWSER_TARGETS_KEY)
                .is_none()
        );
        assert_eq!(projected["title"], "group view");
        assert_eq!(
            store.load(&id).expect("load").extra[actors::WEB_MODEL_BROWSER_TARGETS_KEY],
            targets
        );
    }

    #[test]
    fn summary_projects_active_scope_url_when_attached() {
        let temporary = tempfile::tempdir().expect("isolated home");
        let home = cccc_core::HomeLayout::from_path(temporary.path()).expect("layout");
        let store = cccc_core::GroupStore::new(home.clone()).expect("store");
        let mut doc = store.create("DuplicateLab", "").expect("group");
        let meta = store.list().expect("list").remove(0);
        assert!(
            summary(&home, meta.clone(), &doc, false)
                .get("active_scope_url")
                .is_none()
        );
        doc.active_scope_key = "s_two".into();
        doc.scopes = vec![
            cccc_core::Scope {
                scope_key: "s_one".into(),
                url: "/tmp/ws_one".into(),
                label: "ws_one".into(),
                git_remote: String::new(),
            },
            cccc_core::Scope {
                scope_key: "s_two".into(),
                url: "/tmp/ws_two".into(),
                label: "ws_two".into(),
                git_remote: String::new(),
            },
        ];
        assert_eq!(
            summary(&home, meta, &doc, false)["active_scope_url"],
            json!("/tmp/ws_two")
        );
    }

    #[test]
    fn summary_projects_enabled_visible_actor_summaries_only() {
        let temporary = tempfile::tempdir().expect("isolated home");
        let home = cccc_core::HomeLayout::from_path(temporary.path()).expect("layout");
        let store = cccc_core::GroupStore::new(home.clone()).expect("store");
        let mut doc = store.create("SidebarSummary", "").expect("group");
        let meta = store.list().expect("list").remove(0);

        // 空群返回空数组，区分旧后端未提供该字段（undefined）。
        assert_eq!(
            summary(&home, meta.clone(), &doc, false)["actor_summaries"],
            json!([])
        );

        let mut visible_enabled = cccc_contracts::Actor::new("claude-1");
        visible_enabled.title = "Claude".into();
        visible_enabled.runtime = cccc_contracts::ActorRuntime::Claude;
        visible_enabled.enabled = true;

        let mut visible_disabled = cccc_contracts::Actor::new("codex-off");
        visible_disabled.title = "Disabled".into();
        visible_disabled.enabled = false;

        let mut internal_actor = cccc_contracts::Actor::new("voice-sec");
        internal_actor.internal_kind = Some("voice_secretary".into());
        internal_actor.enabled = true;

        doc.actors = vec![visible_enabled, visible_disabled, internal_actor];
        let projected = summary(&home, meta, &doc, false);
        let summaries = projected["actor_summaries"]
            .as_array()
            .expect("actor_summaries array");
        assert_eq!(summaries.len(), 1);
        assert_eq!(summaries[0]["id"], "claude-1");
        assert_eq!(summaries[0]["title"], "Claude");
        assert_eq!(summaries[0]["enabled"], true);
        assert_eq!(summaries[0]["runtime"], "claude");
        assert_eq!(summaries[0]["running"], false);
        assert_eq!(summaries[0]["effective_working_state"], "stopped");
        assert_eq!(
            summaries[0]["effective_working_reason"],
            "runner_not_running"
        );
        assert!(summaries[0].get("fallback_switching").is_none());
        assert!(summaries[0].get("runtime_confirmation_required").is_none());
        assert!(summaries[0].get("runtime_confirmation_paused").is_none());
    }
}
