use cccc_contracts::DaemonRequest;
use cccc_core::shared_group::SharedGroupStore;
use cccc_core::{HomeLayout, direct, group_clear, group_disk, web_model_connectors};
use serde_json::json;

use crate::dispatch::{OpError, OpResult, object, required_arg, store};

/// Unlike `group_reset`, the Group keeps its ID, so connections made from outside survive.
pub(super) fn clear(home: &HomeLayout, request: &DaemonRequest) -> OpResult {
    let group_id = required_arg(request, "group_id")?;
    if required_arg(request, "confirm")? != group_id {
        return Err(OpError::new(
            "confirm_required",
            format!("confirm must equal group_id: {group_id}"),
        ));
    }
    let store = store(home)?;
    let group = store.load(&group_id).map_err(OpError::not_found)?;
    super::groups::authorize(&group, request)?;
    if SharedGroupStore::for_local(home, &group_id)
        .map_err(OpError::io)?
        .is_some()
    {
        return Err(OpError::new(
            "shared_group_not_clearable",
            "a shared Group cannot be cleared; its other members would lose their connection",
        ));
    }
    for actor in &group.actors {
        super::actor_switch::refuse_pending(home, &group_id, &actor.id)?;
    }
    // Private values an old version kept inside the Group directory move out first.
    super::actor_secrets::migrate_legacy(home, &group_id)?;

    let browser_work = super::actor_runtime::hold_group_browser_work(home, &group)?;
    super::voice_secretary::cancel_group(home, &group_id).map_err(OpError::io)?;
    super::actor_delivery::shutdown_group(&group_id);
    super::group_terminal::retire(home, &group_id)?;
    super::actor_runtime::stop_group(home, &group)?;
    super::group_clones::remove(home, &group_id)?;
    let reaped = super::actor_runtime::reap_group(home, &group_id);

    let cleared = group_clear::clear(&store, &group_id).map_err(OpError::io)?;
    super::groups::append_group_event(
        home,
        &cleared.group,
        "group.create",
        request,
        json!({"title":cleared.group.title,"topic":cleared.group.topic,"cleared":true}),
    )?;
    super::local_headless::clear_group_confirmation_pauses(&group_id).map_err(OpError::io)?;

    // The Group is empty already; what is left outside its directory must not fail that.
    let mut leftover = cleared.leftover.into_iter().collect::<Vec<_>>();
    leftover.extend(web_model_connectors::retire_group(home, &group_id).err());
    leftover.extend(direct::retire_group(home, &group_id).err());
    leftover.extend(super::voice_secretary::purge_cleared_group(home, &group_id).err());
    drop(browser_work);
    leftover.extend(group_disk::clear_browser_data(home, &group_id).err());
    let cleanup_error = (!leftover.is_empty()).then(|| {
        leftover
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join("; ")
    });
    if let Some(error) = &cleanup_error {
        tracing::warn!(error, group_id, "some data of a cleared Group remains");
    }
    object(json!({
        "group_id":group_id,
        "cleared":true,
        "cleanup_error":cleanup_error,
        "reaped_processes":reaped,
        "group":super::group_runtime::group(home, cleared.group),
    }))
}
