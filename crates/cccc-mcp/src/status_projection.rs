//! The default, short view of `cccc_group` info and `cccc_actor` list: who is there,
//! what they do now and whether they can take on work. `detail="full"` returns the daemon's
//! answer unchanged. Only these MCP answers are shortened; the Web, the CLI and this
//! server's own reads get the full record from the daemon.
use cccc_client::DaemonClient;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

/// An agent does not start new work while one of these applies, also when it is idle.
/// Shown only then, as the reason.
const HOLDS: &[&str] = &[
    "fallback_switching",
    "runtime_retired",
    "runtime_confirmation_required",
    "runtime_confirmation_paused",
];

type Tasks = BTreeMap<String, Value>;

pub(crate) async fn apply(
    client: &DaemonClient,
    op: &str,
    result: &mut Map<String, Value>,
    arguments: &Map<String, Value>,
) {
    if arguments.get("detail").and_then(Value::as_str) == Some("full") {
        return;
    }
    match op {
        "group_show" if result.get("group").is_some_and(Value::is_object) => {
            // Only the member list tells whether something holds an agent back.
            let (listed, tasks) = tokio::join!(
                read(client, "actor_list", arguments),
                reported_tasks(client, arguments),
            );
            let listed = listed
                .as_ref()
                .and_then(|listed| listed.get("actors")?.as_array());
            summarize_group(result, listed.map(Vec::as_slice), tasks.as_ref());
        }
        "actor_list" if result.get("actors").is_some_and(Value::is_array) => {
            let tasks = reported_tasks(client, arguments).await;
            summarize_actors(result, tasks.as_ref());
        }
        _ => {}
    }
}

/// Another read for the same caller and Group. `None` when it fails: the summary then
/// says less instead of failing.
async fn read(
    client: &DaemonClient,
    op: &str,
    arguments: &Map<String, Value>,
) -> Option<Map<String, Value>> {
    let mut request = Map::new();
    for key in [
        "group_id",
        "by",
        "by_group_id",
        "_cccc_native_binding",
        "_cccc_web_binding",
    ] {
        if let Some(value) = arguments.get(key) {
            request.insert(key.into(), value.clone());
        }
    }
    if op == "context_get" {
        request.insert("detail".into(), json!("overview"));
    }
    crate::router::daemon(client, op, request).await.ok()
}

/// The task each agent last reported, as `cccc_agent_state` shows it. `None` when it
/// could not be read; the summary then leaves the field out. `effective_active_task_id`
/// is no substitute: it holds a runtime's turn, not a task on the board.
async fn reported_tasks(client: &DaemonClient, arguments: &Map<String, Value>) -> Option<Tasks> {
    let context = read(client, "context_get", arguments).await?;
    let states = context.get("agent_states")?.as_array()?;
    Some(
        states
            .iter()
            .filter_map(|state| {
                let task = state["hot"]["active_task_id"].as_str()?.trim();
                (!task.is_empty()).then_some((state["id"].as_str()?.to_owned(), json!(task)))
            })
            .collect(),
    )
}

fn summarize_group(
    result: &mut Map<String, Value>,
    listed: Option<&[Value]>,
    tasks: Option<&Tasks>,
) {
    let group = result.get("group").unwrap_or(&Value::Null);
    let states = result.get("agent_states").unwrap_or(&Value::Null);
    let state = |agent: &Value| {
        let id = agent["id"].as_str().unwrap_or_default();
        states[id].as_str().unwrap_or("unknown").to_owned()
    };
    let mut summary = pick(group, &["group_id", "title", "state", "running"]);
    let actors = match listed {
        Some(listed) => listed
            .iter()
            .map(|actor| row(actor, listed_state(actor), tasks))
            .collect(),
        None => rows(&group["actors"])
            .iter()
            .filter(|actor| actor["internal_kind"].is_null())
            .map(|actor| {
                let mut row = row(actor, &state(actor), tasks);
                // Something the Group document does not show may hold it back.
                if row["can_take_work"] == true {
                    row["can_take_work"] = Value::Null;
                }
                row
            })
            .collect(),
    };
    summary.insert("actors".into(), Value::Array(actors));
    // Agents on other people's computers. Their tasks are on their computer.
    let remote = rows(&group["shared_group"]["agents"])
        .iter()
        .map(|agent| {
            let mut row = row(agent, &state(agent), None);
            let foreman = agent["foreman"] == true;
            row["role"] = json!(if foreman { "foreman" } else { "peer" });
            row["handle"] = agent["handle"].clone();
            row
        })
        .collect::<Vec<_>>();
    if !remote.is_empty() {
        summary.insert("remote_actors".into(), Value::Array(remote));
    }
    *result = Map::from_iter([("group".into(), Value::Object(summary))]);
}

fn summarize_actors(result: &mut Map<String, Value>, tasks: Option<&Tasks>) {
    let actors = rows(result.get("actors").unwrap_or(&Value::Null))
        .iter()
        .map(|actor| {
            let mut row = row(actor, listed_state(actor), tasks);
            // Present only when the caller asked for it.
            if let Some(unread) = actor.get("unread_count") {
                row["unread_count"] = unread.clone();
            }
            row
        })
        .collect();
    *result = Map::from_iter([("actors".into(), Value::Array(actors))]);
}

fn row(actor: &Value, state: &str, tasks: Option<&Tasks>) -> Value {
    let mut row = pick(actor, &["id", "title", "role", "runtime", "enabled"]);
    row.insert("state".into(), json!(state));
    if let Some(tasks) = tasks {
        let task = actor["id"].as_str().and_then(|id| tasks.get(id));
        row.insert(
            "current_task_id".into(),
            task.cloned().unwrap_or(Value::Null),
        );
    }
    let mut held = actor["enabled"] == false;
    for key in HOLDS {
        if actor[*key] == true {
            held = true;
            row.insert((*key).into(), json!(true));
        }
    }
    // `null` when nothing tells.
    let can_take_work = match state {
        _ if held => json!(false),
        "free" => json!(true),
        "working" | "blocked" | "stopped" => json!(false),
        _ => Value::Null,
    };
    row.insert("can_take_work".into(), can_take_work);
    Value::Object(row)
}

/// The words `agent_states` uses, from the fields of a listed Actor. Follows the
/// daemon's `readiness`.
fn listed_state(actor: &Value) -> &'static str {
    match actor["running"].as_bool() {
        None => return "unknown",
        Some(false) => return "stopped",
        Some(true) => {}
    }
    match actor["effective_working_state"].as_str() {
        Some("idle") => "free",
        Some("working") => "working",
        Some("stopped") => "stopped",
        _ => match actor["terminal_program_status"]["state"].as_str() {
            Some("idle" | "done") => "free",
            Some("working") => "working",
            Some("blocked") => "blocked",
            _ => "unknown",
        },
    }
}

fn pick(source: &Value, keys: &[&str]) -> Map<String, Value> {
    keys.iter()
        .filter_map(|key| Some(((*key).to_owned(), source.get(*key)?.clone())))
        .collect()
}

fn rows(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn object(value: Value) -> Map<String, Value> {
        value.as_object().expect("object").clone()
    }

    fn listed(fields: Value) -> Value {
        let mut actor = object(json!({
            "id":"a","title":"A","role":"peer","runtime":"codex","enabled":true,
            "running":true,"effective_working_state":"idle"
        }));
        actor.extend(object(fields));
        Value::Object(actor)
    }

    #[test]
    fn an_actor_can_take_work_only_when_it_is_free_and_nothing_holds_it_back() {
        for (fields, state, can_take_work) in [
            (json!({}), "free", json!(true)),
            (json!({"enabled":false}), "free", json!(false)),
            (json!({"fallback_switching":true}), "free", json!(false)),
            (json!({"runtime_retired":true}), "free", json!(false)),
            (
                json!({"runtime_confirmation_required":true}),
                "free",
                json!(false),
            ),
            (
                json!({"runtime_confirmation_paused":true}),
                "free",
                json!(false),
            ),
            (
                json!({"runtime_confirmation_required":false}),
                "free",
                json!(true),
            ),
            (
                json!({"effective_working_state":"working"}),
                "working",
                json!(false),
            ),
            (
                json!({"effective_working_state":"waiting","terminal_program_status":{"state":"done"}}),
                "free",
                json!(true),
            ),
            (
                json!({"effective_working_state":"waiting","terminal_program_status":{"state":"blocked"}}),
                "blocked",
                json!(false),
            ),
            (
                json!({"effective_working_state":"waiting"}),
                "unknown",
                Value::Null,
            ),
            (json!({"running":false}), "stopped", json!(false)),
            // The session owner cannot be read: the daemon leaves `running` out.
            (json!({"running":null}), "unknown", Value::Null),
        ] {
            let actor = listed(fields.clone());
            let row = row(&actor, listed_state(&actor), None);
            assert_eq!(row["state"], state, "{fields}");
            assert_eq!(row["can_take_work"], can_take_work, "{fields}");
        }
    }

    #[test]
    fn a_listed_actor_shows_no_session_or_configuration() {
        let mut result = object(json!({"actors":[listed(json!({
            "command":["codex"],"env":{"EXAMPLE":"1"},"profile_id":"p",
            "external_session_id":"codex:s","effective_scope":{"path":"/project"},
            "effective_active_task_id":"turn-1","unread_count":2
        }))]}));
        let tasks = Tasks::from([("a".to_owned(), json!("T007"))]);
        summarize_actors(&mut result, Some(&tasks));
        assert_eq!(
            Value::Object(result),
            json!({"actors":[{
                "id":"a","title":"A","role":"peer","runtime":"codex","enabled":true,
                "state":"free","current_task_id":"T007","unread_count":2,"can_take_work":true
            }]})
        );
    }

    #[test]
    fn a_group_summary_shows_only_the_group_and_its_agents() {
        let full = object(json!({
            "group":{
                "group_id":"g","title":"G","topic":"long","state":"active","running":true,
                "automation":{"rules":[1]},
                "actors":[
                    {"id":"a","role":"peer","runtime":"codex","enabled":true,"env":{}},
                    {"id":"hidden","internal_kind":"voice_secretary"}
                ],
                "shared_group":{"handle":"me","agents":[
                    {"id":"b","title":"B","runtime":"claude","enabled":true,"foreman":false,"handle":"other"}
                ]}
            },
            "agent_states":{"a":"free","b":"free"},
            "effective_scope":{"scope_key":"s","path":"/project","source":"group"},
            "workspace_updates":{"files":1}
        }));
        let mut result = full.clone();
        summarize_group(
            &mut result,
            Some(&[listed(json!({"runtime_retired":true}))]),
            None,
        );
        assert_eq!(
            Value::Object(result),
            json!({"group":{
                "group_id":"g","title":"G","state":"active","running":true,
                "actors":[{
                    "id":"a","title":"A","role":"peer","runtime":"codex","enabled":true,
                    "state":"free","runtime_retired":true,"can_take_work":false
                }],
                "remote_actors":[{
                    "id":"b","title":"B","runtime":"claude","enabled":true,"state":"free",
                    "can_take_work":true,"role":"peer","handle":"other"
                }]
            }})
        );

        // Without the member list nobody is reported as available.
        let mut result = full;
        summarize_group(&mut result, None, None);
        let actors = result["group"]["actors"].as_array().expect("actors");
        assert_eq!(actors.len(), 1);
        assert_eq!(actors[0]["state"], "free");
        assert_eq!(actors[0]["can_take_work"], Value::Null);
    }
}
