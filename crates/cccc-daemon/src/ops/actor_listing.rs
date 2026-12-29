use crate::session_owner::runtime as cccc_runtime;
use cccc_contracts::{Actor, DaemonRequest, RunnerKind};
use cccc_core::{GroupDoc, GroupStore, HomeLayout, actors, inbox, ledger};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

use crate::dispatch::OpError;

use super::{actor_runtime_status, runtime_session};

pub(super) fn list(
    home: &HomeLayout,
    group: &GroupDoc,
    request: &DaemonRequest,
) -> Result<Vec<Value>, OpError> {
    crate::session_owner::read_scope(|| list_snapshot(home, group, request))
}

/// 侧边栏状态条使用的轻量成员摘要，与 `list_snapshot` 同源计算状态字段，
/// 避免两处各自维护一套投影规则而悄悄漂移；对已停止成员保持零磁盘热路径。
pub(super) fn sidebar_summary_item(
    home: &HomeLayout,
    group: &GroupDoc,
    raw_actor: &Actor,
    resolved: Option<actor_runtime_status::RuntimeStatus>,
    include_manual_start: bool,
) -> Value {
    let mut actor = raw_actor.clone();
    actor.normalize_runtime_constraints();

    let status = match resolved {
        Some(status) => status,
        None if !actor.external_session_id.is_empty() => {
            actor_runtime_status::resolve(home, group, &actor)
        }
        None => actor_runtime_status::RuntimeStatus {
            available: false,
            running: false,
            pid: None,
        },
    };

    let mut item = Map::new();
    item.insert("id".into(), Value::String(actor.id.clone()));
    item.insert("title".into(), Value::String(actor.title.clone()));
    item.insert("enabled".into(), Value::Bool(actor.enabled));
    item.insert("runtime".into(), json!(actor.runtime));
    item.insert("runner".into(), json!(actor.runner));

    if super::fallback_auto::is_switching(&group.group_id, &actor.id)
        || cccc_core::runtime_switches::has_pending(group, &actor.id)
    {
        item.insert("fallback_switching".into(), Value::Bool(true));
    }

    if !status.available {
        item.insert(
            "runtime_state_source".into(),
            json!(actor.runtime_state_source),
        );
        item.insert("effective_working_state".into(), json!("unknown"));
        item.insert(
            "effective_working_reason".into(),
            json!("runtime_owner_unavailable"),
        );
        return Value::Object(item);
    }

    item.insert("running".into(), Value::Bool(status.running));

    if !status.running {
        // 已停止成员走零 I/O 快路径，语义与 working_state::fields(!running) 完全等价。
        let runner_effective = if !actor.external_session_id.is_empty() {
            "headless"
        } else {
            match actor.runtime.runner_for(actor.runtime_mode) {
                RunnerKind::Headless => "headless",
                RunnerKind::Pty => "pty",
            }
        };
        item.insert(
            "runtime_state_source".into(),
            json!(actor.runtime_state_source),
        );
        item.insert("runner_effective".into(), json!(runner_effective));
        item.insert("effective_working_state".into(), json!("stopped"));
        item.insert(
            "effective_working_reason".into(),
            json!("runner_not_running"),
        );
        if include_manual_start && should_mark_manual_start(home, group, &actor, None) {
            item.insert("runtime_manual_start_required".into(), Value::Bool(true));
        }
    } else {
        apply_observed_runtime_source(&group.group_id, &actor, &mut item, false);
        let mut working = super::working_state::runtime_actor_fields(home, &actor, group, true);
        for key in [
            "runner_effective",
            "effective_working_state",
            "effective_working_reason",
            "terminal_program_status",
        ] {
            if let Some(value) = working.remove(key) {
                item.insert(key.into(), value);
            }
        }
        if super::actor_runtime::confirmation_required(&group.group_id, &actor.id) {
            item.insert("runtime_confirmation_required".into(), Value::Bool(true));
        }
        if actor.runtime.is_browser_web_model()
            && let Some(attention) =
                super::actor_activity::web_model_delivery_attention(home, group, &actor)
        {
            item.insert(
                "web_model_delivery_attention".into(),
                Value::from(attention),
            );
        }
    }

    if super::actor_runtime::confirmation_pause_applies(home, &group.group_id, &actor)
        .unwrap_or(false)
    {
        item.insert("runtime_confirmation_paused".into(), Value::Bool(true));
    }

    Value::Object(item)
}

fn should_mark_manual_start(
    home: &HomeLayout,
    group: &GroupDoc,
    actor: &Actor,
    retired_known: Option<bool>,
) -> bool {
    if retired_known == Some(true) || !manual_start_required(home, group, actor) {
        return false;
    }
    retired_known == Some(false)
        || super::actor_runtime::retirement(home, &group.group_id, actor)
            .is_ok_and(|state| state.is_none())
}

fn apply_observed_runtime_source(
    group_id: &str,
    actor: &Actor,
    object: &mut Map<String, Value>,
    include_effective_runtime: bool,
) {
    let actual = super::local_headless::structured_state(group_id, &actor.id);
    let retained_pty = cccc_runtime::status(group_id, &actor.id).is_ok_and(|status| status.running);
    if let Some(actual) = actual {
        object.insert("runtime_state_source".into(), json!("managed_session"));
        if include_effective_runtime {
            object.insert("runner_effective".into(), actual["runner"].clone());
            object.insert(
                "effective_runtime_mode".into(),
                if actual["runtime"] == "grok" && actual["runner"] == "headless" {
                    // A retained Grok owner may predate the member mode selector.
                    json!("acp")
                } else {
                    actual["runtime_mode"].clone()
                },
            );
            object.insert("effective_runtime".into(), actual["runtime"].clone());
        }
    } else if retained_pty {
        object.insert("runtime_state_source".into(), json!("terminal"));
        if include_effective_runtime {
            object.insert("runner_effective".into(), json!("pty"));
            object.insert("effective_runtime_mode".into(), json!("default"));
        }
    } else if !include_effective_runtime {
        object.insert(
            "runtime_state_source".into(),
            json!(actor.runtime_state_source),
        );
    }
}

fn list_snapshot(
    home: &HomeLayout,
    group: &GroupDoc,
    request: &DaemonRequest,
) -> Result<Vec<Value>, OpError> {
    let include_internal = bool_arg(request, "include_internal");
    let include_unread = bool_arg(request, "include_unread");
    let include_manual_start = bool_arg(request, "include_manual_start");
    let actor_ids = group
        .actors
        .iter()
        .filter(|actor| include_internal || actor.internal_kind.is_none())
        .map(|actor| actor.id.clone())
        .collect::<Vec<_>>();
    let unread = if include_unread {
        inbox::unread_counts(home, group, &actor_ids, 1000).map_err(OpError::io)?
    } else {
        BTreeMap::new()
    };
    let chets = super::chet_members::records(home);
    group
        .actors
        .iter()
        .filter(|actor| include_internal || actor.internal_kind.is_none())
        .cloned()
        .map(|mut actor| -> Result<Value, OpError> {
            actor.normalize_runtime_constraints();
            actor.role = actors::effective_role(group, &actor.id);
            let status = actor_runtime_status::resolve(home, group, &actor);
            let mut value = super::actor_runtime::actor_response(home, &group.group_id, &actor);
            super::actor_runtime::apply_fallback_projection(home, group, &actor, &mut value);
            if let Some(object) = value.as_object_mut() {
                if status.available {
                    object.extend(runtime_session::listed_actor_fields(home, group, &actor));
                    object.insert("running".into(), Value::Bool(status.running));
                    if include_manual_start
                        && !status.running
                        && should_mark_manual_start(
                            home,
                            group,
                            &actor,
                            Some(object.contains_key("runtime_retired")),
                        )
                    {
                        object.insert("runtime_manual_start_required".into(), Value::Bool(true));
                    }
                    apply_observed_runtime_source(&group.group_id, &actor, object, true);
                    object.insert(
                        "pid".into(),
                        status
                            .pid
                            .map_or(Value::Null, |pid| Value::from(u64::from(pid))),
                    );
                } else {
                    object.remove("runtime_confirmation_required");
                    object.remove("runtime_confirmation_paused");
                    object.remove("runtime_confirmation_pause_reason");
                }
                // Observation only: tools keep resolving the authenticated caller's scope.
                object.insert(
                    "effective_scope".into(),
                    super::actor_runtime::effective_scope(group, Some(&actor))
                        .map(super::actor_runtime::displayed_scope)
                        .map_or_else(|| json!({}), |scope| json!(scope)),
                );
                object.extend(super::working_state::runtime_actor_fields(
                    home,
                    &actor,
                    group,
                    status.running,
                ));
                object.insert(
                    "usage_limits".into(),
                    super::usage_limits::actor_field(home, &group.group_id, &actor),
                );
                if let Some(chet) =
                    super::chet_members::field(home, &chets, &group.group_id, &actor)
                {
                    object.insert("chet".into(), chet);
                }
                if actor.runtime.is_web_model() {
                    object.extend(web_model_queue_fields(home, group, &actor)?);
                }
                if actor.runtime.is_browser_web_model() {
                    object.insert(
                        "web_model_delivery_attention".into(),
                        super::actor_activity::web_model_delivery_attention(home, group, &actor)
                            .map_or(Value::Null, Value::from),
                    );
                }
                if include_unread {
                    object.insert(
                        "unread_count".into(),
                        Value::from(
                            u64::try_from(unread.get(&actor.id).copied().unwrap_or_default())
                                .unwrap_or(1000),
                        ),
                    );
                }
            }
            Ok(value)
        })
        .collect()
}

pub(crate) fn manual_start_required(home: &HomeLayout, group: &GroupDoc, actor: &Actor) -> bool {
    use cccc_contracts::ActorRuntime;

    // Delivery without an owner uses the saved runtime. Restore resolves the
    // profile first. Show the hint only when both paths use the DeepSeek gate.
    actor.enabled
        && actor.external_session_id.is_empty()
        && actor.runtime == ActorRuntime::Deepseek
        && cccc_core::runtime_switches::pending_for(group, actor).is_none()
        && matches!(
            super::actor_profile_runtime::configured_runtime(home, actor),
            Ok(ActorRuntime::Deepseek)
        )
        && super::deepseek_runtime::manual_restart_observed(home, group, actor)
}

fn web_model_queue_fields(
    home: &HomeLayout,
    group: &GroupDoc,
    actor: &Actor,
) -> Result<Map<String, Value>, OpError> {
    let mut fields = Map::from_iter([("web_model_queued_count".into(), Value::from(0))]);
    let state = super::runtime_state::group_actor_state(group, &actor.id);
    if state.get("status").and_then(Value::as_str) != Some("working") {
        return Ok(fields);
    }
    let active_event_id = state
        .get("latest_event_id")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let active_turn_id = state
        .get("active_turn_id")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if active_event_id.is_empty() || active_turn_id.is_empty() {
        return Ok(fields);
    }

    let pending = super::runtime_delivery::pending_sources(home, group, actor, 10_000)?;
    let store = GroupStore::new(home.clone()).map_err(OpError::io)?;
    let path = store.ledger_path(&group.group_id).map_err(OpError::io)?;
    ledger::inspect(&path, |_events, positions| {
        let Some(active_position) = positions.get(active_event_id).copied() else {
            return fields;
        };
        let queued = pending
            .iter()
            .filter(|event| {
                positions
                    .get(event.id.as_str())
                    .is_some_and(|position| *position > active_position)
            })
            .collect::<Vec<_>>();
        fields.insert(
            "web_model_queued_count".into(),
            Value::from(u64::try_from(queued.len()).unwrap_or(u64::MAX)),
        );
        if let Some(latest) = queued.last() {
            fields.insert(
                "web_model_queued_after_event_id".into(),
                Value::String(active_event_id.into()),
            );
            fields.insert(
                "web_model_queued_latest_event_id".into(),
                Value::String(latest.id.clone()),
            );
            fields.insert(
                "web_model_queued_latest_ts".into(),
                Value::String(latest.ts.clone()),
            );
        }
        fields
    })
    .map_err(OpError::io)
}

fn bool_arg(request: &DaemonRequest, name: &str) -> bool {
    request.args.get(name).is_some_and(|value| match value {
        Value::Bool(value) => *value,
        Value::String(value) => matches!(value.to_lowercase().as_str(), "1" | "true" | "yes"),
        _ => false,
    })
}

#[cfg(test)]
#[test]
fn rows_select_the_receipt_of_the_listed_snapshot() {
    use cccc_contracts::{ActorRuntime, RuntimeMode};
    let temp = tempfile::tempdir().expect("fixture directory");
    let home = HomeLayout::from_path(temp.path().join("cccc")).expect("fixture home");
    home.initialize().expect("initialize fixture home");
    let store = GroupStore::new(home.clone()).expect("fixture store");
    let mut group = store.create("Receipts", "").expect("fixture group");
    let mut actor = Actor::new("controlled");
    actor.runtime = ActorRuntime::Kimi;
    group.actors.push(actor);
    store.save(&group).expect("save the terminal member");
    let id = group.group_id.clone();
    let terminal = json!({"status": "terminal-receipt"});
    runtime_session::restore_snapshot(&home, &id, "controlled", terminal.as_object())
        .expect("write terminal receipt");
    let acp =
        runtime_session::native_acp::receipt_path(&home, &id, "controlled", ActorRuntime::Kimi)
            .expect("ACP receipt path");
    cccc_core::fs::write_json(&acp, &json!({"attempted": true})).expect("write ACP receipt");
    // The saved member reads the terminal receipt; the listed snapshot selects ACP.
    assert_eq!(
        runtime_session::actor_fields(&home, &id, "controlled")["runtime_session_status"],
        "terminal-receipt"
    );
    group.actors[0].runtime_mode = RuntimeMode::Acp;
    let request = DaemonRequest {
        v: 1,
        op: "actor_list".into(),
        args: Map::new(),
    };
    let rows = list(&home, &group, &request).expect("list the snapshot");
    assert_eq!(rows[0]["runtime_session_status"], "usable");
    assert_eq!(rows[0]["runtime_session_resume_eligible"], true);
    std::fs::remove_file(&acp).expect("remove ACP receipt");
    let rows = list(&home, &group, &request).expect("list again");
    assert_eq!(rows[0]["runtime_session_status"], Value::Null);
    assert_eq!(rows[0]["runtime_session_resume_eligible"], false);
}

#[cfg(test)]
#[test]
fn sidebar_summary_matches_actor_list_status_fields() {
    use cccc_contracts::ActorRuntime;

    let temp = tempfile::tempdir().expect("fixture directory");
    let home = HomeLayout::from_path(temp.path().join("cccc")).expect("fixture home");
    home.initialize().expect("initialize fixture home");
    let store = GroupStore::new(home.clone()).expect("fixture store");
    let mut group = store.create("Parity", "").expect("fixture group");

    let mut claude = Actor::new("claude-1");
    claude.title = "Claude".into();
    claude.runtime = ActorRuntime::Claude;
    claude.enabled = true;

    let mut deepseek = Actor::new("ds-manual");
    deepseek.title = "DeepSeek".into();
    deepseek.runtime = ActorRuntime::Deepseek;
    deepseek.enabled = true;

    let mut disabled = Actor::new("disabled-1");
    disabled.enabled = false;

    let mut internal = Actor::new("voice-1");
    internal.internal_kind = Some("voice_secretary".into());
    internal.enabled = true;

    group.actors = vec![claude, deepseek.clone(), disabled, internal];
    store.save(&group).expect("save group");
    cccc_core::deepseek_restart_gate::record_running_generation(
        &home,
        &group.group_id,
        &deepseek.id,
        &deepseek.created_at,
        "gen-1",
    )
    .expect("record running generation");
    assert!(
        cccc_core::deepseek_restart_gate::require_manual_restart(
            &home,
            &group.group_id,
            &deepseek.id,
            &deepseek.created_at,
            "gen-1",
            "manual_restart_test",
        )
        .expect("mark manual restart")
    );

    let meta = store.list().expect("list").remove(0);
    let summary_doc = super::group_runtime::summary(&home, meta, &group, true);
    let summaries = summary_doc["actor_summaries"]
        .as_array()
        .expect("actor_summaries");

    let request = DaemonRequest {
        v: 1,
        op: "actor_list".into(),
        args: json!({"include_manual_start": true})
            .as_object()
            .cloned()
            .expect("args"),
    };
    let listed: Vec<Value> = list(&home, &group, &request)
        .expect("actor_list")
        .into_iter()
        .filter(|item| item["enabled"].as_bool() != Some(false))
        .collect();

    assert_eq!(summaries.len(), listed.len());
    assert_eq!(summaries.len(), 2);
    assert_eq!(summaries[1]["runtime_manual_start_required"], true);

    const STATUS_KEYS: &[&str] = &[
        "id",
        "title",
        "enabled",
        "runtime",
        "runner",
        "running",
        "runner_effective",
        "runtime_state_source",
        "effective_working_state",
        "effective_working_reason",
        "terminal_program_status",
        "fallback_switching",
        "runtime_confirmation_required",
        "runtime_confirmation_paused",
        "runtime_manual_start_required",
        "web_model_delivery_attention",
    ];
    for (summary_item, full_item) in summaries.iter().zip(&listed) {
        for key in STATUS_KEYS {
            let summary_val = summary_item.get(*key).filter(|v| !v.is_null());
            let full_val = full_item.get(*key).filter(|v| !v.is_null());
            // 对 boolean 告警标记，actor_list 在未触发时可能写 false，summary 省略等价于 false。
            let normalized_summary = if summary_val == Some(&Value::Bool(false)) {
                None
            } else {
                summary_val
            };
            let normalized_full = if full_val == Some(&Value::Bool(false)) {
                None
            } else {
                full_val
            };
            if matches!(
                *key,
                "fallback_switching"
                    | "runtime_confirmation_required"
                    | "runtime_confirmation_paused"
                    | "runtime_manual_start_required"
            ) {
                assert_eq!(
                    normalized_summary, normalized_full,
                    "actor {} key {key} mismatch",
                    full_item["id"]
                );
            } else {
                assert_eq!(
                    summary_val, full_val,
                    "actor {} key {key} mismatch",
                    full_item["id"]
                );
            }
        }
    }

    // 只读模式（include_manual_start=false）不得输出 runtime_manual_start_required。
    let meta_ro = store.list().expect("list").remove(0);
    let ro_doc = super::group_runtime::summary(&home, meta_ro, &group, false);
    assert!(
        ro_doc["actor_summaries"][1]
            .get("runtime_manual_start_required")
            .is_none()
    );
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use cccc_contracts::{ActorRuntime, RuntimeMode};
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;

    struct Stop(String);

    impl Drop for Stop {
        fn drop(&mut self) {
            let _ = super::super::local_headless::stop(&self.0, "controlled");
        }
    }

    fn controlled_actor(temp: &Path, runtime: ActorRuntime) -> Actor {
        let program = temp.join(if runtime == ActorRuntime::Kimi {
            "kimi"
        } else {
            "auggie"
        });
        std::fs::write(
            &program,
            include_str!("codex_voice_analyst/native_acp/candidate_fixture.py"),
        )
        .expect("write provider fixture");
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700))
            .expect("executable provider fixture");
        let mut actor = Actor::new("controlled");
        actor.runtime = runtime;
        actor.runtime_mode = RuntimeMode::Acp;
        actor.command = vec![program.to_string_lossy().into_owned()];
        actor.env = BTreeMap::from([
            (
                "HOME".into(),
                temp.join("provider").to_string_lossy().into_owned(),
            ),
            (
                "KIMI_CODE_HOME".into(),
                temp.join("provider/kimi").to_string_lossy().into_owned(),
            ),
            ("ACP_FIXTURE_CLI".into(), "/bin/true".into()),
        ]);
        actor
    }

    #[test]
    fn saved_native_mode_keeps_the_running_managed_state_authority() {
        for runtime in [ActorRuntime::Kimi, ActorRuntime::Auggie] {
            let temp = tempfile::tempdir().expect("fixture directory");
            let home = HomeLayout::from_path(temp.path().join("cccc")).expect("fixture home");
            home.initialize().expect("initialize fixture home");
            let workspace = temp.path().join("workspace");
            std::fs::create_dir(&workspace).expect("fixture workspace");
            let store = GroupStore::new(home.clone()).expect("fixture store");
            let group = store.create("Actual surface", "").expect("fixture group");
            let scope = cccc_core::scope::detect(&workspace).expect("fixture scope");
            let mut group = cccc_core::group_scope::attach(&store, &group.group_id, scope)
                .expect("attach fixture scope");
            let actor = controlled_actor(temp.path(), runtime);
            group.actors.push(actor.clone());
            store.save(&group).expect("save controlled actor");
            super::super::local_headless::start(&home, &group, &actor)
                .expect("start controlled actor");
            let _stop = Stop(group.group_id.clone());
            group.actors[0].runtime_mode = RuntimeMode::Default;
            store
                .save(&group)
                .expect("save native mode without restarting");
            let request = DaemonRequest {
                v: 1,
                op: "actor_list".into(),
                args: Map::new(),
            };
            let values = list(&home, &group, &request).expect("list actual actor surface");
            assert_eq!(values[0]["runtime_mode"], Value::Null);
            assert_eq!(values[0]["runner"], "pty");
            assert_eq!(values[0]["runner_effective"], "headless");
            assert_eq!(values[0]["effective_runtime_mode"], "acp");
            assert_eq!(values[0]["runtime_state_source"], "managed_session");
            assert_eq!(values[0]["running"], true);
        }
    }
}
