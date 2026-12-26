//! Empties a Group in place. It keeps its ID, resource generation and configuration, so
//! whatever points at it from outside (an IM chat, a Connect link) still reaches it.
use std::fs;
use std::io;
use std::path::{Component, Path};

use cccc_contracts::GroupState;
use uuid::Uuid;

use crate::fs::{with_exclusive_lock, write_yaml_committed};
use crate::{GroupDoc, GroupStore};

/// Runtime state stored beside the configuration in the Group document.
const RUNTIME_KEYS: [&str; 2] = ["runtime_states", "web_model_browser_targets"];

pub struct Cleared {
    pub group: GroupDoc,
    /// The Group is already empty, but its old files could not all be removed.
    pub leftover: Option<io::Error>,
}

/// The caller stops the Group and holds its write permit.
pub fn clear(store: &GroupStore, group_id: &str) -> io::Result<Cleared> {
    let dir = store.group_dir(group_id)?;
    let groups = store.home().groups_dir();
    // Kept until the end: the temporary directory is removed on every early return.
    let stage = tempfile::Builder::new()
        .prefix(".clearing-")
        .tempdir_in(&groups)?;
    // The same name a deletion uses, so deleting the Group later also removes leftovers.
    let old = groups.join(format!(".{group_id}.deleting-{}", Uuid::new_v4().simple()));
    let next = stage.path().join("group");
    let group = with_exclusive_lock(&dir.join("group.yaml.lock"), || {
        let mut group = store.load(group_id)?;
        keep_configuration(&mut group);
        for child in ["context", "scopes", "state/blobs"] {
            fs::create_dir_all(next.join(child))?;
        }
        fs::File::create(next.join("ledger.jsonl"))?;
        copy_files(&dir.join("prompts"), &next.join("prompts"), |_| true)?;
        copy_files(&dir.join("state"), &next.join("state"), is_im_state)?;
        for actor in &group.actors {
            copy_avatar(&dir, &next, &actor.avatar_asset_path)?;
        }
        write_yaml_committed(&next.join("group.yaml"), &group)?;
        fs::rename(&dir, &old)?;
        if let Err(error) = fs::rename(&next, &dir) {
            return Err(match fs::rename(&old, &dir) {
                Ok(()) => error,
                Err(rollback) => io::Error::other(format!(
                    "{error}; rollback_failed: the Group's data is in {}: {rollback}",
                    old.display()
                )),
            });
        }
        Ok(group)
    })?;
    crate::ledger_index::invalidate_path(&dir.join("ledger.jsonl"));
    Ok(Cleared {
        group,
        leftover: fs::remove_dir_all(&old).err(),
    })
}

fn keep_configuration(group: &mut GroupDoc) {
    group.running = false;
    group.state = GroupState::Active;
    group.automation.retain(|key, _| {
        matches!(
            key.as_str(),
            "version" | "rules" | "snippets" | "snippet_overrides"
        )
    });
    for key in RUNTIME_KEYS {
        group.extra.remove(key);
    }
    if let Some(conversation) = group
        .extra
        .get_mut("local_session_conversation")
        .and_then(serde_json::Value::as_object_mut)
    {
        conversation.retain(|key, _| matches!(key.as_str(), "direct" | "source_ids"));
    }
    let switches = crate::runtime_switches::for_copy(group);
    crate::runtime_switches::set_records(group, &switches);
    let primaries = crate::fallback_primaries::for_reset(group);
    crate::fallback_primaries::set_records(group, &primaries);
    let auto = crate::fallback_auto::for_reset(group);
    crate::fallback_auto::set_records(group, &auto);
}

/// The bridge's configuration, sign-in, authorized chats and session data.
fn is_im_state(name: &str) -> bool {
    name.starts_with("im_") && (name.ends_with(".json") || name.ends_with(".txt"))
}

fn copy_files(from: &Path, to: &Path, wanted: impl Fn(&str) -> bool) -> io::Result<()> {
    let entries = match fs::read_dir(from) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    fs::create_dir_all(to)?;
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        if entry.file_type()?.is_file() && name.to_str().is_some_and(&wanted) {
            // Permissions are copied too: some of these files are private.
            fs::copy(entry.path(), to.join(name))?;
        }
    }
    Ok(())
}

fn copy_avatar(from: &Path, to: &Path, relative: &str) -> io::Result<()> {
    let relative = Path::new(relative.trim());
    let inside = relative
        .components()
        .all(|part| matches!(part, Component::Normal(_)));
    let source = from.join(relative);
    if relative.as_os_str().is_empty()
        || !inside
        || !fs::symlink_metadata(&source).is_ok_and(|metadata| metadata.is_file())
    {
        return Ok(());
    }
    let target = to.join(relative);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::copy(source, target).map(drop)
}
