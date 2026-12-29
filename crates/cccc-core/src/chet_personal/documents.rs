//! `SOUL.md`, `MEMORY.md` and `GOALS.md`, with a history of how each one changed.
//!
//! The user edits them here, and such an edit is checked before it is written. Chet edits
//! them with its Runtime's own file tools, which nothing here can stop: `reconcile` finds
//! those changes afterwards and records them, so the user can see and undo each one.
//! Two limits hold for them. Text that seems to hold a credential never enters the history;
//! the file is reported until it is cleaned. A SOUL.md changed while Chet worked only on
//! another member's message is put back, whatever it holds. The change waits for the user in
//! the history, without its text when that may not be kept.
//!
//! A scheduled memory upkeep may only tidy MEMORY.md and GOALS.md. A line that went away
//! before does not come back through it, and it cannot change SOUL.md.
use super::{load, load_lines, locked, parse_time, push_line, secrets, write_lines};
use crate::chet_history::{OwnInput, Record, Store};
use crate::{HomeLayout, chet_home, chet_sessions, codex_voice_settings, fs as files};
use cccc_contracts::chet::GroupInputSender;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::{fs, io};
use thiserror::Error;
use uuid::Uuid;

#[cfg(test)]
#[path = "documents_tests.rs"]
mod tests;

pub const MAX_BYTES: usize = 64 * 1024;
const KEPT_CHANGES: usize = 200;
const EXCERPT_CHARS: usize = 80;
/// A Group message this old no longer explains a change to a file.
const GROUP_TURN_MINUTES: i64 = 60;
/// An input without a result no longer explains a change after this long.
const OPEN_TURN_HOURS: i64 = 6;
/// An upkeep that ended without a result is over after this long.
const UPKEEP_TURN_MINUTES: i64 = 60;
const HISTORY: &str = "evolution_history.jsonl";
const KNOWN: &str = "documents.json";

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum File {
    Goals,
    Soul,
    Memory,
}

impl File {
    pub const ALL: [Self; 3] = [Self::Goals, Self::Soul, Self::Memory];

    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Goals => "GOALS.md",
            Self::Soul => "SOUL.md",
            Self::Memory => "MEMORY.md",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Origin {
    /// Saved by the user in CCCC.
    User,
    /// Found in the folder: Chet's own edit, or the user's in another editor.
    Folder,
    /// The user went back to an earlier text.
    Restore,
    /// Not kept: only another member's message can explain it, or an upkeep overstepped.
    Refused,
    /// Chet's scheduled memory upkeep.
    Upkeep,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Change {
    pub id: Uuid,
    pub at: String,
    pub file: File,
    pub origin: Origin,
    /// The first line that is new, or else the first that went.
    pub excerpt: String,
    pub added: usize,
    pub removed: usize,
    /// What the user gets by restoring: the text before this change, or the refused text.
    pub snapshot: String,
    /// Why a refused text was not kept, so it cannot be restored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub withheld: Option<Withheld>,
    /// The reply whose turn made this change.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result_id: Option<Uuid>,
}

/// What one reply changed in one file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Receipt {
    pub result_id: Uuid,
    pub file: File,
    pub excerpt: String,
    pub added: usize,
    pub removed: usize,
    /// Restoring this change undoes all of them.
    pub change_id: Uuid,
    /// False once the file changed again: going back would lose that too.
    pub undoable: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Withheld {
    Secret,
    TooLong,
}

impl Withheld {
    fn of(text: &str) -> Option<Self> {
        if text.len() > MAX_BYTES {
            Some(Self::TooLong)
        } else {
            secrets::contains_secret(text).then_some(Self::Secret)
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Document {
    pub file: File,
    pub text: String,
    pub revision: String,
    /// It seems to hold a credential, so its changes are not recorded.
    pub has_secret: bool,
    /// Nobody has written anything into it yet.
    pub is_default: bool,
}

#[derive(Debug, Error)]
pub enum Error {
    #[error("This file changed since you opened it")]
    Conflict,
    #[error("This looks like it contains a password or key")]
    Secret,
    #[error("This file is too long")]
    TooLong,
    #[error("This file is a link, so CCCC does not write to it")]
    Linked,
    #[error("This change is no longer in the history")]
    UnknownChange,
    #[error(transparent)]
    Io(#[from] io::Error),
}

/// The last text of each file that the history accounts for.
type Known = BTreeMap<File, String>;

fn revision(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

fn read(folder: &Path, file: File) -> io::Result<Option<String>> {
    match fs::read(folder.join(file.name())) {
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn write(folder: &Path, file: File, text: &str) -> Result<(), Error> {
    let path = folder.join(file.name());
    if path.symlink_metadata().is_ok_and(|meta| !meta.is_file()) {
        return Err(Error::Linked);
    }
    Ok(files::atomic_write_preserving_mode(&path, text.as_bytes())?)
}

/// Undo a refused change. A link goes itself; the file it names stays as it is.
fn put_back(folder: &Path, file: File, text: &str) -> io::Result<()> {
    let path = folder.join(file.name());
    if path.symlink_metadata()?.is_symlink() {
        fs::remove_file(&path)?;
    }
    files::atomic_write_preserving_mode(&path, text.as_bytes())
}

fn change(file: File, origin: Origin, before: &str, after: &str) -> Change {
    let (mut added, mut removed) = (0, 0);
    let (mut first_added, mut first_removed) = (None, None);
    for hunk in diffy::create_patch(before, after).hunks() {
        for line in hunk.lines() {
            let (count, first, text) = match line {
                diffy::Line::Insert(text) => (&mut added, &mut first_added, text),
                diffy::Line::Delete(text) => (&mut removed, &mut first_removed, text),
                diffy::Line::Context(_) => continue,
            };
            *count += 1;
            let text = text.trim();
            if first.is_none() && !text.is_empty() {
                *first = Some(text.to_owned());
            }
        }
    }
    let excerpt = first_added.or(first_removed).unwrap_or_default();
    Change {
        id: Uuid::new_v4(),
        at: cccc_contracts::utc_now(),
        file,
        origin,
        excerpt: excerpt.chars().take(EXCERPT_CHARS).collect(),
        added,
        removed,
        snapshot: match origin {
            Origin::Refused => after,
            _ => before,
        }
        .to_owned(),
        withheld: None,
        result_id: None,
    }
}

/// Whether Chet was working only on another member's Group message at `at`. Any request of
/// the user's still open then may be why the file changed.
fn only_a_member_asked(records: &[Record], at: DateTime<Utc>) -> bool {
    let mut from_user = HashSet::new();
    let mut from_member = HashSet::new();
    let mut member_turn = None;
    for record in records {
        let created_at = match record {
            Record::Input { created_at, .. }
            | Record::VoiceDelegation { created_at, .. }
            | Record::GroupInput { created_at, .. }
            | Record::GroupDispatch { created_at, .. }
            | Record::ImInput { created_at, .. }
            | Record::Result { created_at, .. }
            | Record::NotStarted { created_at, .. } => parse_time(created_at),
            _ => continue,
        };
        let Some(created_at) = created_at.filter(|created_at| *created_at <= at) else {
            continue;
        };
        match record {
            Record::GroupInput { id, input, .. }
                if matches!(input.sender, GroupInputSender::Actor { .. }) =>
            {
                from_member.insert(*id);
            }
            // CCCC started this one; the user asked for nothing.
            Record::Input { id, .. } if OwnInput::of(*id).is_some() => {}
            Record::Input { id, .. }
            | Record::VoiceDelegation { id, .. }
            | Record::GroupInput { id, .. }
            | Record::ImInput { id, .. } => {
                from_user.insert(*id);
                member_turn = None;
            }
            Record::GroupDispatch { input_id, .. } if from_member.contains(input_id) => {
                member_turn = Some(created_at);
            }
            Record::Result { input_ids, .. } => {
                for id in input_ids {
                    from_user.remove(id);
                }
            }
            Record::NotStarted { input_id, .. } => {
                from_user.remove(input_id);
            }
            _ => {}
        }
    }
    from_user.is_empty()
        && member_turn.is_some_and(|turn| at - turn <= Duration::minutes(GROUP_TURN_MINUTES))
}

/// The upkeep turn that was under way at `at`, and whether it still is.
fn upkeep_at(records: &[Record], at: DateTime<Utc>) -> Option<bool> {
    let mut turn: Option<(Uuid, DateTime<Utc>, Option<DateTime<Utc>>)> = None;
    for record in records {
        let (created_at, ends) = match record {
            Record::Input { id, created_at, .. }
                if OwnInput::of(*id) == Some(OwnInput::MemoryUpkeep) =>
            {
                turn = parse_time(created_at)
                    .filter(|start| *start <= at)
                    .map(|start| (*id, start, None))
                    .or(turn);
                continue;
            }
            Record::GroupInput { input, .. }
                if matches!(input.sender, GroupInputSender::Actor { .. }) =>
            {
                continue;
            }
            // From here on a change may be what the user asked for.
            Record::Input { created_at, .. }
            | Record::VoiceDelegation { created_at, .. }
            | Record::GroupInput { created_at, .. }
            | Record::ImInput { created_at, .. } => (created_at, true),
            Record::Result {
                created_at,
                input_ids,
                ..
            } => (
                created_at,
                turn.is_some_and(|(id, ..)| input_ids.contains(&id)),
            ),
            Record::NotStarted {
                created_at,
                input_id,
                ..
            } => (created_at, turn.is_some_and(|(id, ..)| id == *input_id)),
            _ => continue,
        };
        if let Some((_, _, end @ None)) = &mut turn
            && ends
        {
            *end = parse_time(created_at);
        }
    }
    let (_, start, end) = turn?;
    let limit = start + Duration::minutes(UPKEEP_TURN_MINUTES);
    (at <= end.unwrap_or(limit)).then(|| end.is_none() && Utc::now() < limit)
}

/// What a line says, without its bullet, date, checkbox or punctuation.
fn gist(line: &str) -> Option<String> {
    let said = line
        .trim_start()
        .trim_start_matches("- [x]")
        .trim_start_matches("- [X]")
        .trim_start_matches(|letter: char| !letter.is_alphabetic())
        .chars()
        .filter(|letter| letter.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect::<String>();
    (!said.is_empty() && !line.starts_with('#')).then_some(said)
}

fn gists(text: &str) -> HashSet<String> {
    text.lines().filter_map(gist).collect()
}

/// The text of an upkeep without lines that went away before it. What an upkeep itself
/// dropped may come back, or a fact it once reworded could be lost.
fn without_revived(changes: &[Change], file: File, before: &str, text: &str) -> String {
    let present = gists(before);
    let mut gone = HashSet::new();
    let mut after = present.clone();
    for change in changes
        .iter()
        .rev()
        .filter(|change| change.file == file && change.origin != Origin::Refused)
    {
        let earlier = gists(&change.snapshot);
        if change.origin != Origin::Upkeep {
            gone.extend(earlier.difference(&after).cloned());
        }
        after = earlier;
    }
    text.split_inclusive('\n')
        .filter(|line| {
            gist(line).is_none_or(|said| present.contains(&said) || !gone.contains(&said))
        })
        .collect()
}

fn changed_at(folder: &Path, file: File) -> io::Result<DateTime<Utc>> {
    let path = folder.join(file.name());
    // A new link can name an old file, so the link's own time counts too.
    let changed_at = path
        .metadata()?
        .modified()?
        .max(path.symlink_metadata()?.modified()?);
    Ok(changed_at.into())
}

/// When this Chet's sessions other than `home`'s worked. Sessions run at the same time and
/// share the files, so a change during such a turn may come from either.
fn turns_elsewhere(home: &HomeLayout) -> io::Result<Vec<(DateTime<Utc>, DateTime<Utc>)>> {
    let (_, sessions) = chet_sessions::list(home)?;
    let mut turns = Vec::new();
    for other in std::iter::once(home.main_session())
        .chain(sessions.iter().map(|session| home.for_session(session.id)))
        .filter(|other| other.session() != home.session())
    {
        let mut open = BTreeMap::new();
        for record in recent(&other)? {
            match record {
                Record::Input { id, created_at, .. }
                | Record::VoiceDelegation { id, created_at, .. }
                // A message from elsewhere can wait long before Chet gets it.
                | Record::GroupDispatch { input_id: id, created_at, .. }
                | Record::ImDispatch { input_id: id, created_at, .. } => {
                    if let Some(start) = parse_time(&created_at) {
                        open.insert(id, start);
                    }
                }
                Record::Result { input_ids, created_at, .. } => {
                    if let Some(end) = parse_time(&created_at) {
                        turns.extend(
                            input_ids
                                .iter()
                                .filter_map(|id| Some((open.remove(id)?, end))),
                        );
                    }
                }
                Record::NotStarted { input_id, .. } => {
                    open.remove(&input_id);
                }
                _ => {}
            }
        }
        turns.extend(
            open.into_values()
                .map(|start| (start, start + Duration::hours(OPEN_TURN_HOURS))),
        );
    }
    Ok(turns)
}

fn recent(home: &HomeLayout) -> io::Result<Vec<Record>> {
    Ok(Store::for_home(home)
        .page(None, 100)
        .map_err(io::Error::other)?
        .records)
}

/// Record what changed in the folder since the history last saw it. An upkeep under way is
/// left alone until it is `over`, so its half-done edits are neither recorded nor corrected.
fn reconcile_locked(
    home: &HomeLayout,
    root: &Path,
    folder: &Path,
    over: bool,
) -> io::Result<Known> {
    let mut known: Known = load(&root.join(KNOWN))?;
    for file in File::ALL {
        let Some(mut text) = read(folder, file)? else {
            continue;
        };
        if known.get(&file) == Some(&text) {
            continue;
        }
        let withheld = Withheld::of(&text);
        // Members' messages and upkeeps reach only the main session.
        let main = home.main_session();
        let known_turns = recent(&main).and_then(|records| Ok((records, turns_elsewhere(&main)?)));
        let (records, elsewhere) = match known_turns {
            // Only SOUL.md may not be accepted without knowing who asked.
            Err(error) if file != File::Soul => {
                tracing::warn!(%error, "Chet's conversation could not be read");
                Default::default()
            }
            known_turns => known_turns?,
        };
        let at = changed_at(folder, file)?;
        // The user may have asked for it in another session: keep it.
        let asked_elsewhere = elsewhere
            .iter()
            .any(|(start, end)| *start <= at && at <= *end);
        let upkeep = upkeep_at(&records, at).filter(|_| !asked_elsewhere);
        if upkeep == Some(true) && !over {
            continue;
        }
        let refused = if upkeep.is_some() {
            file == File::Soul || withheld.is_some()
        } else {
            // Members' messages reach only the first Chet.
            file == File::Soul
                && home.chet().is_none()
                && !asked_elsewhere
                && only_a_member_asked(&records, at)
        };
        if let Some(before) = known.get(&file)
            && refused
        {
            if let Err(error) = put_back(folder, file, before) {
                // Never accepted: the next check tries again.
                tracing::warn!(%error, "a refused change could not be put back yet");
                continue;
            }
            let mut entry = change(file, Origin::Refused, before, &text);
            if withheld.is_some() {
                entry.withheld = withheld;
                entry.excerpt.clear();
                entry.snapshot.clear();
            }
            push_line(&root.join(HISTORY), entry, KEPT_CHANGES)?;
            continue;
        }
        if withheld.is_some() {
            continue;
        }
        if let Some(before) = known.get(&file) {
            let mut origin = Origin::Folder;
            if upkeep.is_some() {
                origin = Origin::Upkeep;
                let changes = load_lines::<Change>(&root.join(HISTORY))?;
                let kept = without_revived(&changes, file, before, &text);
                if kept != text {
                    if let Err(error) = put_back(folder, file, &kept) {
                        tracing::warn!(%error, "an upkeep could not be corrected yet");
                        continue;
                    }
                    text = kept;
                }
                if text == *before {
                    continue;
                }
            }
            let entry = change(file, origin, before, &text);
            push_line(&root.join(HISTORY), entry, KEPT_CHANGES)?;
        }
        known.insert(file, text);
        files::write_secret_json(&root.join(KNOWN), &known)?;
    }
    Ok(known)
}

/// Record changes made outside CCCC. A Chet that has no folder yet has none.
pub fn reconcile(home: &HomeLayout) -> io::Result<()> {
    let folder = codex_voice_settings::workdir_path(home)?;
    if !folder.is_dir() {
        return Ok(());
    }
    locked(home, "documents", |root| {
        reconcile_locked(home, root, &folder, false).map(drop)
    })
}

/// Tie what changed during a turn to its reply. Called before that result is recorded, so
/// whoever sees the reply also finds its changes. A change is tied to none while another
/// session worked at the same time.
pub fn settle_turn(home: &HomeLayout, result_id: Uuid, input_ids: &[Uuid]) -> io::Result<()> {
    let folder = codex_voice_settings::workdir_path(home)?;
    if !folder.is_dir() {
        return Ok(());
    }
    let mut started: Option<DateTime<Utc>> = None;
    for record in recent(home)? {
        match record {
            // A repeated result: later changes belong to later turns.
            Record::Result { input_ids: ids, .. }
                if ids.iter().any(|id| input_ids.contains(id)) =>
            {
                return Ok(());
            }
            Record::Input { id, created_at, .. }
            | Record::VoiceDelegation { id, created_at, .. }
            | Record::GroupInput { id, created_at, .. }
            | Record::ImInput { id, created_at, .. }
                if input_ids.contains(&id) =>
            {
                started = started.into_iter().chain(parse_time(&created_at)).min();
            }
            _ => {}
        }
    }
    let Some(started) = started else {
        return Ok(());
    };
    locked(home, "documents", |root| {
        // An upkeep is over only with its own reply, in the main session.
        reconcile_locked(home, root, &folder, home.session().is_none())?;
        let mut changes = load_lines::<Change>(&root.join(HISTORY))?;
        let mut found = false;
        let own = |change: &Change| {
            change.result_id.is_none()
                && matches!(change.origin, Origin::Folder | Origin::Upkeep)
                && parse_time(&change.at).is_some_and(|at| at >= started)
        };
        // A session's turns run one after another, so an earlier one has already taken its own.
        if changes.iter().any(own)
            && turns_elsewhere(home)?
                .iter()
                .any(|(_, end)| *end >= started)
        {
            return Ok(());
        }
        for change in changes.iter_mut().filter(|change| own(change)) {
            change.result_id = Some(result_id);
            found = true;
        }
        if found {
            write_lines(&root.join(HISTORY), &changes)?;
        }
        Ok(())
    })
}

/// What each reply changed, from the history, newest first.
#[must_use]
pub fn receipts(changes: &[Change]) -> Vec<Receipt> {
    let mut receipts = Vec::<Receipt>::new();
    let mut latest = BTreeMap::new();
    for change in changes
        .iter()
        .filter(|change| change.origin != Origin::Refused)
    {
        let newest = *latest.entry(change.file).or_insert(change.result_id);
        let Some(result_id) = change.result_id else {
            continue;
        };
        if let Some(receipt) = receipts
            .iter_mut()
            .find(|receipt| receipt.result_id == result_id && receipt.file == change.file)
        {
            receipt.added += change.added;
            receipt.removed += change.removed;
            receipt.change_id = change.id;
        } else {
            receipts.push(Receipt {
                result_id,
                file: change.file,
                excerpt: change.excerpt.clone(),
                added: change.added,
                removed: change.removed,
                change_id: change.id,
                undoable: newest == Some(result_id),
            });
        }
    }
    receipts
}

pub fn list(home: &HomeLayout) -> Result<Vec<Document>, Error> {
    let folder = codex_voice_settings::workdir(home)?;
    Ok(locked(home, "documents", |root| {
        reconcile_locked(home, root, &folder, false)?;
        File::ALL
            .into_iter()
            .map(|file| {
                let text = read(&folder, file)?.unwrap_or_default();
                Ok(Document {
                    file,
                    revision: revision(&text),
                    has_secret: secrets::contains_secret(&text),
                    is_default: chet_home::is_default(file, &text),
                    text,
                })
            })
            .collect()
    })?)
}

/// Newest first.
pub fn history(home: &HomeLayout) -> io::Result<Vec<Change>> {
    locked(home, "documents", |root| {
        let mut changes = load_lines::<Change>(&root.join(HISTORY))?;
        changes.reverse();
        Ok(changes)
    })
}

/// Save the user's own text over the revision they were editing.
pub fn save(home: &HomeLayout, file: File, text: &str, base: &str) -> Result<(), Error> {
    if text.len() > MAX_BYTES {
        return Err(Error::TooLong);
    }
    if secrets::contains_secret(text) {
        return Err(Error::Secret);
    }
    let folder = codex_voice_settings::workdir(home)?;
    replace(home, &folder, file, Origin::User, |_, current| {
        if revision(current) != base {
            return Err(Error::Conflict);
        }
        Ok(text.to_owned())
    })
}

/// Go back to the text before one change, or take a refused one. This is a change too, so it
/// can be undone the same way.
pub fn restore(home: &HomeLayout, id: Uuid) -> Result<(), Error> {
    let file = history(home)?
        .into_iter()
        .find(|change| change.id == id)
        .ok_or(Error::UnknownChange)?
        .file;
    let folder = codex_voice_settings::workdir(home)?;
    replace(home, &folder, file, Origin::Restore, |root, _| {
        let change = load_lines::<Change>(&root.join(HISTORY))?
            .into_iter()
            .find(|change| change.id == id)
            .ok_or(Error::UnknownChange)?;
        match change.withheld {
            Some(Withheld::Secret) => Err(Error::Secret),
            Some(Withheld::TooLong) => Err(Error::TooLong),
            None => Ok(change.snapshot),
        }
    })
}

fn replace(
    home: &HomeLayout,
    folder: &Path,
    file: File,
    origin: Origin,
    next: impl FnOnce(&Path, &str) -> Result<String, Error>,
) -> Result<(), Error> {
    locked(home, "documents", |root| {
        let mut known = reconcile_locked(home, root, folder, false)?;
        let replaced = (|| {
            let current = read(folder, file)?.unwrap_or_default();
            let text = next(root, &current)?;
            if text == current {
                return Ok(());
            }
            write(folder, file, &text)?;
            // `current` can hold a credential; the history knows the text before it.
            let before = known.get(&file).map_or("", String::as_str);
            let entry = change(file, origin, before, &text);
            push_line(&root.join(HISTORY), entry, KEPT_CHANGES)?;
            known.insert(file, text);
            files::write_secret_json(&root.join(KNOWN), &known)?;
            Ok(())
        })();
        Ok(replaced)
    })?
}

/// Goals still open: unchecked top-level list items.
#[must_use]
pub fn open_goals(text: &str) -> Vec<String> {
    text.lines()
        .filter_map(|line| {
            ["- ", "* "]
                .iter()
                .find_map(|bullet| line.strip_prefix(bullet))
        })
        .filter(|item| !item.starts_with("[x]") && !item.starts_with("[X]"))
        .map(|item| item.strip_prefix("[ ]").unwrap_or(item).trim())
        .filter(|goal| !goal.is_empty())
        .map(str::to_owned)
        .collect()
}
