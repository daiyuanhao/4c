//! Chet as the user's long-term assistant: the files it lives by (`documents`), and how it
//! follows up on Groups by itself (`proactive`).
//!
//! `SOUL.md`, `MEMORY.md` and `GOALS.md` stay in the folder the user and Chet share. Their
//! change history and everything about follow-up are private records of that Chet.
use crate::chet_history::{Record, Store};
use crate::{HomeLayout, chets};
use chrono::{DateTime, Duration, Utc};
use std::io;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub mod documents;
pub mod first_run;
pub mod look_around;
pub mod proactive;
pub mod secrets;
pub mod upkeep;

/// The Groups this Chet watches: the ones linked to it, or for the first Chet every one.
pub fn watched_groups(home: &HomeLayout) -> io::Result<Vec<String>> {
    let linked = crate::chet_linked_groups::get(home).map_err(io::Error::other)?;
    if !linked.is_empty() || home.chet().is_some() {
        return Ok(linked);
    }
    crate::automation::group_ids(home)
}

fn parse_time(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|time| time.with_timezone(&Utc))
}

/// How a turn that CCCC started by itself went.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum OwnTurn {
    Running,
    /// The result it ended with.
    Completed(Uuid),
    Failed,
}

/// A turn that the host lost, for example in a restart, has no result and is not `live`.
fn own_turn(home: &HomeLayout, id: Uuid, live: &dyn Fn(Uuid) -> bool) -> io::Result<OwnTurn> {
    let records = Store::for_home(home)
        .find_input(id)
        .map_err(io::Error::other)?
        .unwrap_or_default();
    let mut turn = None;
    let mut started = None;
    for record in records {
        match record {
            Record::Result { id, outcome, .. } => {
                turn = Some(if outcome.status == "completed" {
                    OwnTurn::Completed(id)
                } else {
                    OwnTurn::Failed
                });
            }
            Record::NotStarted { .. } => turn = Some(OwnTurn::Failed),
            Record::Input { created_at, .. } => started = parse_time(&created_at),
            _ => {}
        }
    }
    // Between its registration and its preparation the host does not list it yet.
    let just_now = started.is_some_and(|at| Utc::now() - at < Duration::seconds(15));
    Ok(turn.unwrap_or(if just_now || live(id) {
        OwnTurn::Running
    } else {
        OwnTurn::Failed
    }))
}

fn state_root(home: &HomeLayout) -> PathBuf {
    match home.chet() {
        Some(id) => chets::state_dir(home, id),
        None => home.root().join("state").join("chet"),
    }
    .join("personal")
}

/// Run `operation` as the only reader and writer of this Chet's records.
fn locked<T>(
    home: &HomeLayout,
    name: &str,
    operation: impl FnOnce(&Path) -> io::Result<T>,
) -> io::Result<T> {
    // A deleted Chet's late request must not bring its records back.
    chets::scoped(home)?;
    let root = state_root(home);
    std::fs::create_dir_all(&root)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700))?;
    }
    crate::fs::with_exclusive_lock(&root.join(format!("{name}.lock")), || operation(&root))
}

/// The value in a private JSON record, or its default while there is none.
fn load<T: serde::de::DeserializeOwned + Default>(path: &Path) -> io::Result<T> {
    match crate::fs::read_json(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(T::default()),
        value => value,
    }
}

/// Every readable line of a private JSONL record, oldest first.
fn load_lines<T: serde::de::DeserializeOwned>(path: &Path) -> io::Result<Vec<T>> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(text
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok())
            .collect()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error),
    }
}

/// Add a line, keeping only the newest `keep`.
fn push_line<T>(path: &Path, item: T, keep: usize) -> io::Result<()>
where
    T: serde::Serialize + serde::de::DeserializeOwned,
{
    let mut items = load_lines::<T>(path)?;
    items.push(item);
    write_lines(path, &items[items.len().saturating_sub(keep)..])
}

fn write_lines<T: serde::Serialize>(path: &Path, items: &[T]) -> io::Result<()> {
    let mut text = String::new();
    for item in items {
        text.push_str(&serde_json::to_string(item).map_err(io::Error::other)?);
        text.push('\n');
    }
    // The replacement starts out readable by its owner only.
    crate::fs::atomic_write(path, text.as_bytes())
}
