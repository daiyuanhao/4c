//! Chets as members of Groups: the user brings one in, and it waits for a person after a
//! long run of messages from agents. See `cccc_core::chet_members`.
use super::operation::{
    Operation,
    Policy::{GlobalWrite, Write},
};
use super::{actor_delivery, actor_runtime, actor_saga, actor_secrets, actors as actor_ops};
use crate::dispatch::{OpError, OpResult, bool_arg, object, required_arg, store, string_arg};
use cccc_contracts::{Actor, DaemonRequest};
use cccc_core::chet_members::{self as members, Carried, Heard, MAX_WITHOUT_A_PERSON, Member};
use cccc_core::{GroupDoc, HomeLayout, actors, chets, codex_voice_settings};
use serde_json::{Map, Value, json};

#[cfg(test)]
#[path = "chet_members_tests.rs"]
mod tests;

pub(super) fn resolve_operation(request: &DaemonRequest) -> Option<Operation> {
    Some(match request.op.as_str() {
        "chet_member_add" => Operation::new(Write, add),
        "chet_members_resume" => Operation::new(Write, resume),
        "chet_members_release" => Operation::new(GlobalWrite, release),
        _ => return None,
    })
}

/// Only the user brings Chets in and lets them go on.
fn require_user(request: &DaemonRequest) -> Result<(), OpError> {
    match string_arg(request, "by").as_deref().map(str::trim) {
        Some("user") => Ok(()),
        _ => Err(OpError::new(
            "permission_denied",
            "only the user can manage the Chets in a Group",
        )),
    }
}

/// The user brought a Chet in, so agents, a Foreman included, cannot put it out.
pub(super) fn require_user_to_remove(
    home: &HomeLayout,
    group: &GroupDoc,
    request: &DaemonRequest,
    actor_id: &str,
) -> Result<(), OpError> {
    let by = string_arg(request, "by").unwrap_or_default();
    if matches!(by.trim(), "" | "user" | "system") {
        return Ok(());
    }
    match actors::find(group, actor_id) {
        Some(actor)
            if members::find(home, &group.group_id, actor)
                .map_err(OpError::io)?
                .is_some() =>
        {
            Err(OpError::new(
                "permission_denied",
                "only the user can remove a Chet from a Group",
            ))
        }
        _ => Ok(()),
    }
}

/// `@chet` is the user's first Chet itself. A member with that name would make it unclear.
pub(super) fn require_free_name(name: &str) -> Result<(), OpError> {
    if name
        .trim()
        .trim_start_matches('@')
        .eq_ignore_ascii_case("chet")
    {
        return Err(OpError::new(
            "chet_name_reserved",
            "\"Chet\" alone means your own Chet. Choose another name for this member",
        ));
    }
    Ok(())
}

fn free_id(group: &GroupDoc, chet: &str) -> Result<String, OpError> {
    let base = match chet {
        "" | "chet" => "chet",
        // Room for a number and, in a shared Group, the user's handle.
        id => id[..id.len().min(20)].trim_end_matches('-'),
    };
    let first = if base == "chet" { 1 } else { 0 };
    for n in first.. {
        let id = match n {
            0 => base.to_owned(),
            n => format!("{base}-{n}"),
        };
        let taken = actors::id_for_add(group, &id).map_err(OpError::invalid)?;
        if actors::find(group, &taken).is_none() && actors::validate_actor_id(&id).is_ok() {
            return Ok(id);
        }
    }
    unreachable!("some number is free")
}

fn add(home: &HomeLayout, request: &DaemonRequest) -> OpResult {
    require_user(request)?;
    let group_id = required_arg(request, "group_id")?;
    let group = store(home)?.load(&group_id).map_err(OpError::not_found)?;
    let chet = string_arg(request, "chet").unwrap_or_default();
    let title = required_arg(request, "title")?;
    require_free_name(&title)?;
    let scoped = members::scope(home, &chet);
    chets::scoped(&scoped).map_err(OpError::not_found)?;

    // The member starts with this Chet's settings and keeps its own from then on.
    let settings = codex_voice_settings::load_with_auto_default(&scoped).map_err(OpError::io)?;
    let mut args = Map::new();
    args.insert("group_id".into(), json!(group_id));
    args.insert("actor_id".into(), json!(free_id(&group, &chet)?));
    args.insert("title".into(), json!(title.trim()));
    args.insert("by".into(), json!("user"));
    // Its initial, not the Runtime's icon: who it is matters more than what runs it.
    if let Some(initial) = title.chars().find(|c| c.is_alphanumeric()) {
        let colors = cccc_contracts::ACTOR_AVATAR_COLORS;
        let pick = chet.bytes().map(usize::from).sum::<usize>() % colors.len();
        args.insert(
            "avatar_badge".into(),
            json!({"text":initial.to_uppercase().to_string(),"color":colors[pick]}),
        );
    }
    for key in [
        "caller_id",
        "is_admin",
        "allowed_groups",
        "default_scope_key",
    ] {
        if let Some(value) = request.args.get(key) {
            args.insert(key.into(), value.clone());
        }
    }
    let mut copied_env = Vec::new();
    if settings.uses_profile() {
        args.insert("profile_id".into(), json!(settings.profile_id));
        args.insert("profile_scope".into(), json!(settings.profile_scope));
        args.insert("profile_owner".into(), json!(settings.profile_owner));
    } else {
        let private = codex_voice_settings::private_environment(&scoped).map_err(OpError::io)?;
        let resolved = codex_voice_settings::resolve_existing(&scoped, &settings, &private)
            .map_err(OpError::invalid)?;
        args.insert("runtime".into(), json!(resolved.runtime));
        args.insert("runtime_mode".into(), json!(resolved.runtime_mode));
        args.insert("command".into(), json!(resolved.command));
        if !private.is_empty() {
            copied_env = private.keys().cloned().collect();
            args.insert("env_private".into(), json!(private));
        }
    }
    let mut result = actor_ops::add(
        home,
        &DaemonRequest {
            op: "actor_add".into(),
            args,
            ..request.clone()
        },
    )?;
    let added: Actor = serde_json::from_value(result["actor"].clone()).map_err(OpError::invalid)?;
    let memory = bool_arg(request, "memory_when_shared", false);
    let member = match members::link(home, &group_id, &added, &chet, memory, copied_env) {
        Ok(member) => member,
        Err(error) => {
            return Err(actor_saga::rollback_added(
                home,
                &group_id,
                &added.id,
                OpError::io(error),
            ));
        }
    };
    let files = members::files(&group, &member)
        .iter()
        .map(|file| {
            let state = match members::carried(home, &chet, *file) {
                Ok(Carried::Empty) => "empty",
                Ok(Carried::Text { cut: false, .. }) => "included",
                Ok(Carried::Text { cut: true, .. }) => "cut",
                Ok(Carried::Withheld) => "withheld",
                Ok(Carried::TooLong) => "too_long",
                Err(_) => "unreadable",
            };
            json!({"file":file.name(),"state":state})
        })
        .collect::<Vec<_>>();
    result.insert("files".into(), json!(files));
    if let Some(actor) = result.get_mut("actor").and_then(Value::as_object_mut)
        && let Some(field) = field(home, &records(home), &group_id, &added)
    {
        actor.insert("chet".into(), field);
    }
    Ok(result)
}

fn resume(home: &HomeLayout, request: &DaemonRequest) -> OpResult {
    require_user(request)?;
    let group_id = required_arg(request, "group_id")?;
    let group = store(home)?.load(&group_id).map_err(OpError::not_found)?;
    let resumed = members::resume(home, &group_id, None).map_err(OpError::io)?;
    for actor_id in &resumed {
        actor_delivery::dispatch_unread(home, &group, actor_id);
    }
    object(json!({"resumed":resumed}))
}

/// Before a Chet is deleted: stop its members, which then stay as ordinary ones.
fn release(home: &HomeLayout, request: &DaemonRequest) -> OpResult {
    require_user(request)?;
    let chet = required_arg(request, "chet")?;
    let mut released = Vec::new();
    for member in members::list(home).map_err(OpError::io)? {
        if member.chet != chet {
            continue;
        }
        // Its Group may be gone, or the member may have left. Any other failure keeps the
        // record, and with it the way to finish.
        let group = match store(home)?.load(&member.group_id) {
            Ok(group) => Some(group),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(OpError::io(error)),
        };
        if let Some(group) = group
            && let Some(actor) = actors::find(&group, &member.actor_id)
            && members::find(home, &member.group_id, actor)
                .map_err(OpError::io)?
                .is_some()
        {
            let stop = DaemonRequest {
                op: "actor_stop".into(),
                args: json!({"group_id":member.group_id,"actor_id":member.actor_id,"by":"user"})
                    .as_object()
                    .cloned()
                    .unwrap_or_default(),
                ..request.clone()
            };
            actor_ops::lifecycle(home, &stop, "actor.stop")?;
            // What the user set on the member itself stays.
            let mut private = actor_secrets::values(home, &member.group_id, &member.actor_id)?;
            private.retain(|key, _| !member.copied_env.contains(key));
            actor_secrets::replace(home, &member.group_id, &member.actor_id, private)?;
            released.push(json!({"group_id":member.group_id,"actor_id":member.actor_id}));
        }
        members::unlink(home, &member.group_id, &member.actor_id).map_err(OpError::io)?;
    }
    object(json!({"released":released}))
}

/// Which members are Chets, read once for a whole listing.
pub(super) fn records(home: &HomeLayout) -> Vec<Member> {
    members::list(home).unwrap_or_else(|error| {
        tracing::warn!(%error, "the Chets in Groups could not be read");
        Vec::new()
    })
}

/// After a Group becomes shared (before networking wakes or any colleague can join):
/// end the sessions of its Chets that carried the user's memory, drop their saved
/// conversations, clear `memory_when_shared`, and restart any that were running into
/// clean sessions without personal memory.
pub(super) fn reset_for_sharing(home: &HomeLayout, group_id: &str) -> Result<(), OpError> {
    let group = store(home)?.load(group_id).map_err(OpError::not_found)?;
    let records = members::list(home).map_err(OpError::io)?;
    let mut ran = Vec::new();
    for actor in &group.actors {
        if !records
            .iter()
            .any(|member| member.is(&group.group_id, actor))
        {
            continue;
        }
        let running = actor_ops::observe_actor_process_running(home, &group, actor)?;
        actor_delivery::shutdown_actor(&group.group_id, &actor.id);
        actor_runtime::apply(home, &group, &actor.id, "actor.stop")?;
        actor_ops::forget_conversations(home, &group.group_id, &actor.id).map_err(OpError::io)?;
        if running {
            ran.push(actor.id.clone());
        }
    }
    members::keep_memory_private(home, &group.group_id).map_err(OpError::io)?;
    if ran.is_empty() {
        return Ok(());
    }
    let refreshed = match store(home).and_then(|s| s.load(group_id).map_err(OpError::io)) {
        Ok(group) => group,
        Err(error) => {
            tracing::warn!(message = %error.message, "the Chets of a shared Group were not started again");
            return Ok(());
        }
    };
    for actor_id in &ran {
        if let Err(error) = actor_runtime::apply(home, &refreshed, actor_id, "actor.start") {
            tracing::warn!(message = %error.message, %actor_id, "a Chet was not started again after sharing");
            continue;
        }
        actor_delivery::dispatch_unread(home, &refreshed, actor_id);
    }
    Ok(())
}

/// What a member listing says about a Chet. `None` for other members.
pub(super) fn field(
    home: &HomeLayout,
    records: &[Member],
    group_id: &str,
    actor: &Actor,
) -> Option<Value> {
    let member = records.iter().find(|member| member.is(group_id, actor))?;
    let name = chets::name(&members::scope(home, &member.chet)).ok()?;
    Some(json!({"id":member.chet,"name":name,"waiting":member.waits()}))
}

/// Whether this member's messages stay in the Group until a person writes to it.
pub(super) fn waits(home: &HomeLayout, group_id: &str, actor: &Actor) -> bool {
    match members::find(home, group_id, actor) {
        Ok(member) => member.is_some_and(|member| member.waits()),
        Err(error) => {
            tracing::warn!(%error, "the Chets in Groups could not be read");
            false
        }
    }
}

/// Count a message no person wrote, and tell the user when its recipient now waits.
pub(super) fn hear(
    home: &HomeLayout,
    group: &GroupDoc,
    actor: &Actor,
    event: &cccc_contracts::Event,
) -> Heard {
    // A replayed human message must not reset the current allowance.
    if members::from_a_person(event) {
        return Heard::Deliver;
    }
    let heard = match members::heard(home, &group.group_id, actor, &event.id) {
        Ok(heard) => heard.unwrap_or(Heard::Deliver),
        Err(error) => {
            tracing::warn!(%error, actor_id = %actor.id, "a message to a Chet was not counted");
            // Uncounted messages could go on forever. A member not known to be a Chet is
            // none of this count's business.
            match members::find(home, &group.group_id, actor) {
                Ok(Some(_)) => Heard::Waiting,
                _ => Heard::Deliver,
            }
        }
    };
    if heard == Heard::Paused {
        let name = if actor.title.is_empty() {
            &actor.id
        } else {
            &actor.title
        };
        // Not replicated, so in a shared Group only this computer's user sees it.
        let data = json!({
            "kind":"info",
            "title":format!("{name} is waiting for you"),
            "message":format!(
                "{name} got {MAX_WITHOUT_A_PERSON} messages in a row from agents. New ones stay \
                 in the Group. Write to {name} or choose Continue to let it go on."
            ),
            "to":["user"],
            "im_visibility":"public",
            // No `actor_id` here: it would route the notice to the member.
            "context":{"kind":"chet_member_waiting","member":actor.id},
        });
        if let Err(error) = super::messaging::append(
            home,
            &group.group_id,
            "system.notify",
            "system",
            data.as_object().cloned().unwrap_or_default(),
        ) {
            tracing::warn!(message = %error.message, actor_id = %actor.id, "the user was not told that a Chet waits");
        }
    }
    heard
}

/// The launch text of a member, with who it is when it is a Chet.
pub(super) fn with_instructions(
    home: &HomeLayout,
    group: &GroupDoc,
    actor: &Actor,
    prompt: String,
) -> String {
    match members::instructions(home, group, actor) {
        Some(own) => format!("{prompt}\n\n{own}"),
        None => prompt,
    }
}
