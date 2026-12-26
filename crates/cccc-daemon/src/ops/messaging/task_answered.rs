//! A task that waits for the user stops waiting once the user writes about it.
use std::io;

use cccc_contracts::Event;
use cccc_core::context::{ContextStore, is_task_id};
use cccc_core::{GroupStore, HomeLayout, ledger};
use serde_json::{Map, Value, json};

use super::super::chet_proactive::text;
use super::super::messaging_query::{matches_task, refers_to_task};

/// The message is stored already, so a failure here is only logged.
pub(super) fn settle(home: &HomeLayout, event: &Event) {
    if event.kind != "chat.message" || event.by != "user" {
        return;
    }
    if let Err(error) = clear_waits(home, event) {
        tracing::warn!(%error, group_id = event.group_id, "failed to end a task's wait for the user");
    }
}

fn clear_waits(home: &HomeLayout, event: &Event) -> io::Result<()> {
    let store = GroupStore::new(home.clone())?;
    let ledger_path = store.ledger_path(&event.group_id)?;
    // An answer rarely repeats the task its question was linked to.
    let parent = match event.data.get("reply_to").and_then(Value::as_str) {
        Some(id) if !id.trim().is_empty() => ledger::find_event(&ledger_path, id.trim())?,
        _ => None,
    };
    let contexts = ContextStore::new(home.clone())?;
    let operations = contexts
        .load(&event.group_id)?
        .tasks
        .iter()
        .filter(|task| {
            text(task, "waiting_on") == "user"
                && !matches!(text(task, "status"), "done" | "archived")
        })
        .map(|task| text(task, "id"))
        .filter(|id| {
            is_task_id(id)
                && (matches_task(event, id)
                    || parent
                        .as_ref()
                        .is_some_and(|parent| refers_to_task(parent, id)))
        })
        .map(|id| {
            Map::from_iter([
                ("op".into(), json!("task.update")),
                ("task_id".into(), json!(id)),
                ("waiting_on".into(), json!("none")),
            ])
        })
        .collect::<Vec<_>>();
    if operations.is_empty() {
        return Ok(());
    }
    let result = contexts.sync(&event.group_id, &operations, None, "user", false)?;
    let mut synced = Event::new("context.sync", &event.group_id);
    synced.by = "user".into();
    synced.data = Map::from_iter([
        ("version".into(), json!(result.version)),
        ("changes".into(), json!(result.changes)),
    ]);
    ledger::append(&ledger_path, &synced)
}
