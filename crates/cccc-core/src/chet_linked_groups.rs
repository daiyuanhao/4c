//! Private per-Chet linked Groups storage.
//!
//! Each Chet keeps its own ordered list of pinned local Group IDs inside its
//! private state directory (`state/chet/linked_groups.json` for the first Chet,
//! `state/chets/<id>/linked_groups.json` for further Chets). Changing linked
//! Groups never touches runtime settings or triggers a Chet restart.
use crate::fs::{read_json, with_exclusive_lock, write_secret_json};
use crate::{
    GroupStore, HomeLayout, chets, group::validate_group_id, settings, unattended::Periods,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use thiserror::Error;

const VERSION: u32 = 1;
pub const MAX_LINKED_GROUPS: usize = 10;
const MAX_RAW_INPUT_ITEMS: usize = 64;

#[derive(Debug, Error)]
pub enum LinkedGroupsError {
    #[error("{0}")]
    Invalid(String),
    #[error("This Chet does not exist")]
    ChetNotFound,
    #[error(transparent)]
    Io(#[from] io::Error),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LinkedGroupsRecord {
    v: u32,
    group_ids: Vec<String>,
    /// Absent on old records and further Chets. An empty map explicitly
    /// disables every Group, even if an older instance setting exists.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    unattended_since: Option<Periods>,
}

fn chet_state_root(home: &HomeLayout) -> PathBuf {
    if home.clone_group().is_some() {
        return crate::chet_sessions::sessions_root(home);
    }
    match home.chet() {
        Some(id) => chets::state_dir(home, id),
        None => home.root().join("state").join("chet"),
    }
}

/// File storing the scoped Chet's pinned Group IDs.
#[must_use]
pub fn storage_path(home: &HomeLayout) -> PathBuf {
    chet_state_root(home).join("linked_groups.json")
}

fn lock_path(home: &HomeLayout) -> PathBuf {
    chet_state_root(home).join("linked_groups.lock")
}

fn reject_symlink_dir(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "invalid Chet state directory",
                ));
            }
            Ok(())
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

fn reject_symlink_file(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "invalid linked groups file",
                ));
            }
            Ok(())
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

fn ensure_scoped_chet_exists(home: &HomeLayout) -> Result<(), LinkedGroupsError> {
    match chets::scoped(home) {
        Ok(_) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            Err(LinkedGroupsError::ChetNotFound)
        }
        Err(error) => Err(LinkedGroupsError::Io(error)),
    }
}

fn ensure_safe_state_dir(home: &HomeLayout) -> io::Result<PathBuf> {
    let dir = chet_state_root(home);
    reject_symlink_dir(&dir)?;
    fs::create_dir_all(&dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
    }
    // Re-check after creation to guard against symlink swaps.
    reject_symlink_dir(&dir)?;
    Ok(dir)
}

fn read_stored(home: &HomeLayout) -> io::Result<LinkedGroupsRecord> {
    let path = storage_path(home);
    reject_symlink_file(&path)?;
    let record: LinkedGroupsRecord = match read_json(&path) {
        Ok(record) => record,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(LinkedGroupsRecord {
                v: VERSION,
                group_ids: Vec::new(),
                unattended_since: None,
            });
        }
        Err(error) => return Err(error),
    };
    if record.v != VERSION {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "linked_groups.json version is not supported",
        ));
    }
    Ok(record)
}

/// Called under the linked Groups lock. Snapshot only the links *before*
/// any edit. Linking a project must never grant authority over it.
fn scoped_record(home: &HomeLayout) -> io::Result<LinkedGroupsRecord> {
    let mut record = read_stored(home)?;
    if home.chet().is_some() {
        return Ok(record);
    }
    if record.unattended_since.is_none() {
        let legacy = settings::load(home)?.unattended;
        let mut periods = Periods::new();
        if let Some(since) = legacy
            .since
            .filter(|s| legacy.enabled && chrono::DateTime::parse_from_rfc3339(s).is_ok())
        {
            for id in &record.group_ids {
                periods.insert(id.clone(), since.clone());
            }
        }
        record.unattended_since = Some(periods);
        if legacy.enabled {
            // Commit the restricted replacement before retiring the old flag.
            write_secret_json(&storage_path(home), &record)?;
            settings::update(home, |global| {
                global.unattended = Default::default();
                Ok(())
            })?;
        }
    }
    if let Some(periods) = &mut record.unattended_since {
        periods.retain(|id, since| {
            record
                .group_ids
                .iter()
                .take(MAX_LINKED_GROUPS)
                .any(|linked| linked == id)
                && validate_group_id(id).is_ok()
                && chrono::DateTime::parse_from_rfc3339(since).is_ok()
        });
    }
    Ok(record)
}

pub(crate) fn unattended_periods(home: &HomeLayout) -> io::Result<Periods> {
    if !home.is_first_chet() {
        return Ok(Periods::new());
    }
    reject_symlink_dir(&chet_state_root(home))?;
    if !storage_path(home).try_exists()? {
        reject_symlink_file(&storage_path(home))?;
        return Ok(Periods::new());
    }
    with_exclusive_lock(&lock_path(home), || {
        Ok(scoped_record(home)?.unattended_since.unwrap_or_default())
    })
}

/// A targeted edit preserves every other Group's period. An older client
/// omitting IDs acts on the current linked set only, never future links.
pub fn set_unattended(
    home: &HomeLayout,
    enabled: bool,
    group_ids: Option<&[String]>,
) -> Result<Periods, LinkedGroupsError> {
    if !home.is_first_chet() {
        return Err(LinkedGroupsError::Invalid(
            "Only the first Chet handles unattended messages".into(),
        ));
    }
    let requested = group_ids.map(normalize_input).transpose()?;
    if requested.as_ref().is_some_and(Vec::is_empty) {
        return Err(LinkedGroupsError::Invalid(
            "Select at least one linked Group".into(),
        ));
    }
    let store = GroupStore::new(home.clone())?;
    ensure_safe_state_dir(home)?;
    with_exclusive_lock(&lock_path(home), || {
        let mut record = scoped_record(home)?;
        let ids = requested.as_ref().unwrap_or(&record.group_ids);
        for id in ids {
            if !record.group_ids.contains(id) || (enabled && !group_exists(&store, id)?) {
                return Ok(Err(LinkedGroupsError::Invalid(
                    "Select only existing linked Groups".into(),
                )));
            }
        }
        let periods = record.unattended_since.get_or_insert_default();
        let now = cccc_contracts::utc_now();
        for id in ids {
            if enabled {
                periods.entry(id.clone()).or_insert_with(|| now.clone());
            } else {
                periods.remove(id);
            }
        }
        write_secret_json(&storage_path(home), &record)?;
        Ok(Ok(record.unattended_since.unwrap_or_default()))
    })?
}

fn group_exists(store: &GroupStore, group_id: &str) -> io::Result<bool> {
    match store.load(group_id) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn normalize_input(group_ids: &[String]) -> Result<Vec<String>, LinkedGroupsError> {
    if group_ids.len() > MAX_RAW_INPUT_ITEMS {
        return Err(LinkedGroupsError::Invalid(format!(
            "At most {MAX_LINKED_GROUPS} Groups may be linked"
        )));
    }
    let mut seen = HashSet::with_capacity(group_ids.len().min(MAX_LINKED_GROUPS));
    let mut normalized = Vec::with_capacity(group_ids.len().min(MAX_LINKED_GROUPS));
    for id in group_ids {
        if validate_group_id(id).is_err() {
            return Err(LinkedGroupsError::Invalid(format!(
                "Invalid Group ID: {id:?}"
            )));
        }
        if seen.insert(id.as_str()) {
            if normalized.len() >= MAX_LINKED_GROUPS {
                return Err(LinkedGroupsError::Invalid(format!(
                    "At most {MAX_LINKED_GROUPS} Groups may be linked"
                )));
            }
            normalized.push(id.clone());
        }
    }
    Ok(normalized)
}

/// Read the scoped Chet's linked Group IDs in saved order, omitting any Groups
/// that have since been deleted locally.
pub fn get(home: &HomeLayout) -> Result<Vec<String>, LinkedGroupsError> {
    ensure_scoped_chet_exists(home)?;
    let root = chet_state_root(home);
    reject_symlink_dir(&root)?;
    if !storage_path(home).exists() {
        // Still reject a dangling symlink at the storage path.
        reject_symlink_file(&storage_path(home))?;
        return Ok(Vec::new());
    }
    let stored = with_exclusive_lock(&lock_path(home), || read_stored(home))?.group_ids;
    let store = GroupStore::new(home.clone())?;
    let mut seen = HashSet::with_capacity(stored.len().min(MAX_LINKED_GROUPS));
    let mut result = Vec::with_capacity(stored.len().min(MAX_LINKED_GROUPS));
    for id in stored {
        if validate_group_id(&id).is_err() || !seen.insert(id.clone()) {
            continue;
        }
        if group_exists(&store, &id)? {
            result.push(id);
            if result.len() >= MAX_LINKED_GROUPS {
                break;
            }
        }
    }
    Ok(result)
}

/// Replace the scoped Chet's linked Group IDs after validating ID format,
/// deduplicating in order, enforcing the 10-Group cap, and confirming every
/// referenced Group exists locally.
pub fn set(home: &HomeLayout, group_ids: &[String]) -> Result<Vec<String>, LinkedGroupsError> {
    ensure_scoped_chet_exists(home)?;
    let normalized = normalize_input(group_ids)?;
    let store = GroupStore::new(home.clone())?;
    for id in &normalized {
        if !group_exists(&store, id)? {
            return Err(LinkedGroupsError::Invalid(format!(
                "Group does not exist: {id}"
            )));
        }
    }
    ensure_safe_state_dir(home)?;
    let path = storage_path(home);
    with_exclusive_lock(&lock_path(home), || {
        let mut record = scoped_record(home)?;
        record.group_ids.clone_from(&normalized);
        if let Some(periods) = &mut record.unattended_since {
            periods.retain(|id, _| normalized.contains(id));
        }
        write_secret_json(&path, &record)
    })?;
    Ok(normalized)
}

/// Delete the scoped Chet's linked Groups state when removing the Chet.
pub fn remove(home: &HomeLayout) -> io::Result<()> {
    let root = chet_state_root(home);
    reject_symlink_dir(&root)?;
    for path in [storage_path(home), lock_path(home)] {
        match fs::symlink_metadata(&path) {
            Ok(meta) => {
                if meta.file_type().is_symlink() || meta.is_file() {
                    fs::remove_file(&path)?;
                }
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use cccc_contracts::AgentRuntimeSettings;

    fn fixture() -> (tempfile::TempDir, HomeLayout, GroupStore) {
        let temp = tempfile::tempdir().expect("tempdir");
        let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
        home.initialize().expect("initialize");
        let store = GroupStore::new(home.clone()).expect("store");
        (temp, home, store)
    }

    #[test]
    fn unattended_migrates_only_preexisting_links_and_never_grants_a_new_link() {
        let (_temp, home, store) = fixture();
        let a = store.create("A", "").expect("a").group_id;
        let b = store.create("B", "").expect("b").group_id;
        let start = "2026-01-01T00:00:00Z";
        settings::update(&home, |s| {
            s.unattended.enabled = true;
            s.unattended.since = Some(start.into());
            Ok(())
        })
        .expect("legacy enabled");
        ensure_safe_state_dir(&home).expect("state");
        write_secret_json(
            &storage_path(&home),
            &serde_json::json!({"v":1,"group_ids":[a]}),
        )
        .expect("old links");
        // The first action after upgrading can be linking another Group.
        set(&home, &[b.clone(), a.clone()]).expect("add b");
        let only_a = Periods::from([(a.clone(), start.into())]);
        assert_eq!(unattended_periods(&home).expect("migrated"), only_a);
        assert!(!settings::load(&home).expect("settings").unattended.enabled);
        let both = set_unattended(&home, true, None).expect("all on");
        assert_eq!(both[&a], start);
        assert_ne!(both[&b], start);
        assert_eq!(
            set_unattended(&home, true, Some(std::slice::from_ref(&b))).expect("idempotent"),
            both
        );
        set(&home, std::slice::from_ref(&a)).expect("unlink");
        set(&home, &[a, b]).expect("relink");
        let reopened = HomeLayout::from_path(home.root().to_path_buf()).expect("home");
        assert_eq!(unattended_periods(&reopened).expect("reload"), only_a);
        assert!(
            set_unattended(&home, false, None)
                .expect("all off")
                .is_empty()
        );
    }

    #[test]
    fn concurrent_project_toggles_merge_and_invalid_batches_change_nothing() {
        let (_temp, home, store) = fixture();
        let a = store.create("A", "").expect("a").group_id;
        let b = store.create("B", "").expect("b").group_id;
        let other = store.create("Other", "").expect("other").group_id;
        set(&home, &[a.clone(), b.clone()]).expect("links");
        std::thread::scope(|scope| {
            for id in [&a, &b] {
                let home = &home;
                scope.spawn(move || {
                    set_unattended(home, true, Some(std::slice::from_ref(id))).expect("one");
                });
            }
        });
        let initial = unattended_periods(&home).expect("read");
        assert_eq!(initial.len(), 2);
        for ids in [vec![a.clone(), other], vec![], vec!["../bad".into()]] {
            assert!(set_unattended(&home, false, Some(&ids)).is_err());
            assert_eq!(unattended_periods(&home).expect("unchanged"), initial);
        }
        let one = set_unattended(&home, false, Some(&[a])).expect("disable a");
        assert_eq!(one.len(), 1);
        assert_eq!(one[&b], initial[&b]);
        let another =
            chets::create(&home, "Helper", AgentRuntimeSettings::default()).expect("chet");
        let secondary = home.for_chet(&another.id);
        set(&secondary, std::slice::from_ref(&b)).expect("independent links");
        assert!(set_unattended(&secondary, true, None).is_err());
        assert!(unattended_periods(&secondary).expect("off").is_empty());
        assert_eq!(unattended_periods(&home).expect("primary"), one);
    }

    #[test]
    fn default_and_further_chets_store_linked_groups_independently_and_persist() {
        let (_temp, home, store) = fixture();
        let g1 = store.create("Alpha", "").expect("g1").group_id;
        let g2 = store.create("Beta", "").expect("g2").group_id;
        let g3 = store.create("Gamma", "").expect("g3").group_id;
        let further = chets::create(&home, "Work", AgentRuntimeSettings::default()).expect("chet");
        let further_home = home.for_chet(&further.id);

        assert_eq!(get(&home).expect("default empty"), Vec::<String>::new());
        assert_eq!(
            get(&further_home).expect("further empty"),
            Vec::<String>::new()
        );

        let saved_default =
            set(&home, &[g2.clone(), g1.clone(), g2.clone()]).expect("save default");
        assert_eq!(saved_default, vec![g2.clone(), g1.clone()]);

        let saved_further = set(&further_home, &[g3.clone()]).expect("save further");
        assert_eq!(saved_further, vec![g3.clone()]);

        // Reopen from fresh HomeLayout to verify persistence across restarts.
        let reloaded = HomeLayout::from_path(home.root().to_path_buf()).expect("reloaded");
        assert_eq!(get(&reloaded).expect("reload default"), vec![g2, g1]);
        assert_eq!(
            get(&reloaded.for_chet(&further.id)).expect("reload further"),
            vec![g3]
        );
    }

    #[test]
    fn get_filters_deleted_groups_and_set_rejects_missing_or_invalid_ids() {
        let (_temp, home, store) = fixture();
        let g1 = store.create("One", "").expect("g1").group_id;
        let g2 = store.create("Two", "").expect("g2").group_id;

        set(&home, &[g1.clone(), g2.clone()]).expect("save");
        store.delete(&g1).expect("delete g1");
        assert_eq!(get(&home).expect("filtered"), vec![g2.clone()]);

        // PUT with a deleted/missing group must be rejected without clobbering.
        let err = set(&home, &[g2.clone(), g1.clone()]).expect_err("missing group rejected");
        assert!(matches!(err, LinkedGroupsError::Invalid(_)));
        assert_eq!(get(&home).expect("unchanged"), vec![g2.clone()]);

        // Invalid group ID formats are rejected.
        for bad in ["", " ", " g_abc", "../escape", "bad/id", "not-a-group"] {
            let err = set(&home, &[bad.to_owned()]).expect_err("invalid format rejected");
            assert!(matches!(err, LinkedGroupsError::Invalid(_)), "for {bad:?}");
        }
    }

    #[test]
    fn set_enforces_ten_group_limit_and_remove_cleans_on_chet_delete() {
        let (_temp, home, store) = fixture();
        let mut ids = Vec::new();
        for i in 0..11 {
            ids.push(store.create(&format!("G{i}"), "").expect("group").group_id);
        }

        let saved = set(&home, &ids[..10]).expect("ten allowed");
        assert_eq!(saved.len(), 10);

        let err = set(&home, &ids).expect_err("eleven rejected");
        assert!(matches!(err, LinkedGroupsError::Invalid(_)));

        // Deleting a further Chet removes its linked_groups.json file.
        let further = chets::create(&home, "Temp", AgentRuntimeSettings::default()).expect("chet");
        let further_home = home.for_chet(&further.id);
        set(&further_home, &[ids[0].clone()]).expect("save further");
        assert!(storage_path(&further_home).is_file());

        chets::remove(&home, &further.id).expect("remove chet");
        assert!(!storage_path(&further_home).exists());
        assert!(matches!(
            get(&further_home),
            Err(LinkedGroupsError::ChetNotFound)
        ));
    }
}
