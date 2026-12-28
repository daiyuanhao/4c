use crate::dispatch::OpError;
use crate::ops::{actor_profile_runtime, actor_secrets};
use cccc_contracts::Actor;
use cccc_core::{GroupDoc, HomeLayout};
use std::collections::BTreeMap;

/// The member with its Profile and private values applied. Without
/// `stored_private`, a member outside a Profile leaves out the private values
/// stored for it, as it launches after a switch that clears them.
pub(super) fn resolve_launch_actor(
    home: &HomeLayout,
    group: &GroupDoc,
    actor: &Actor,
    stored_private: bool,
) -> Result<Actor, OpError> {
    let mut actor = actor_profile_runtime::resolve(home, actor)?;
    actor.env = if stored_private || !actor.profile_id.is_empty() {
        actor_secrets::effective_values(home, &group.group_id, &actor)?
    } else {
        actor_secrets::merge_private_values(&actor, BTreeMap::new())
    };
    Ok(actor)
}

pub(super) fn launch_env(
    home: &HomeLayout,
    group: &GroupDoc,
    actor: &Actor,
) -> BTreeMap<String, String> {
    let mut env = actor.env.clone();
    set_member_identity(&mut env, home, group, actor);
    env
}

/// Apply after combining the controller, profile and member environments.
/// Empty overrides also shadow values inherited directly by child processes.
pub(in crate::ops) fn set_member_identity(
    env: &mut BTreeMap<String, String>,
    home: &HomeLayout,
    group: &GroupDoc,
    actor: &Actor,
) {
    env.insert(
        "CCCC_HOME".into(),
        home.root().to_string_lossy().into_owned(),
    );
    env.insert("CCCC_GROUP_ID".into(), group.group_id.clone());
    env.insert("CCCC_ACTOR_ID".into(), actor.id.clone());
    for key in [
        cccc_core::voice_notifications::ORIGIN_ENV,
        cccc_contracts::group_terminal::CHET_INSTANCE_ENV,
    ] {
        env.insert(key.into(), String::new());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn member_launch_overrides_inherited_chet_identity() {
        let temp = tempfile::tempdir().unwrap();
        let home = HomeLayout::from_path(temp.path().join("home")).unwrap();
        let store = cccc_core::GroupStore::new(home.clone()).unwrap();
        let group = store.create("fixture", "").unwrap();
        let actor = Actor::new("worker");
        let keys = [
            cccc_core::voice_notifications::ORIGIN_ENV,
            cccc_contracts::group_terminal::CHET_INSTANCE_ENV,
        ];
        let mut inherited = BTreeMap::from(keys.map(|k| (k.to_owned(), "parent".to_owned())));
        inherited.extend(launch_env(&home, &group, &actor));
        assert_eq!(inherited["CCCC_ACTOR_ID"], actor.id);
        assert_eq!(inherited["CCCC_GROUP_ID"], group.group_id);
        for key in keys {
            assert!(inherited[key].is_empty());
        }
    }
}
