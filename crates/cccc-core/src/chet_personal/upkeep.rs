//! Memory upkeep: at a quiet hour Chet tidies MEMORY.md and GOALS.md in a turn of its own,
//! when there was something new to remember. `documents` records the outcome so the user can
//! undo it, and keeps lines that went away before from coming back.
use super::documents::{self, Origin};
use super::{OwnTurn, load, locked, own_turn, parse_time};
use crate::HomeLayout;
use crate::chet_history::{OwnInput, Record, Store};
use crate::fs::write_secret_json;
use chrono::{DateTime, Datelike, Days, Duration, NaiveDateTime, NaiveTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use std::io;
use uuid::Uuid;

#[cfg(test)]
#[path = "upkeep_tests.rs"]
mod tests;

const SETTINGS: &str = "upkeep.json";
const STATE: &str = "upkeep_state.json";
/// The user may still be talking to Chet, for example when it catches up in the morning.
const QUIET_MINUTES: i64 = 10;

/// What Chet is told to do.
pub const INSTRUCTIONS: &str = "CCCC started this scheduled memory upkeep; the user is not \
here. Read MEMORY.md and GOALS.md in your folder and tidy them: merge duplicates, correct what \
later conversation or a later line made untrue, shorten what is too long, and add a fact or \
progress from recent conversation with the user that is missing. Keep the format AGENTS.md \
describes and the language each file is written in. Never bring back something that was removed, \
never drop a fact that is still true, and never write a password, token or other secret. Change \
no other file, message nobody and start no other work. If nothing needs tidying, change nothing. \
Finish with one short sentence saying what you tidied, in the user's language.";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Every {
    Day,
    /// On Mondays.
    Week,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    /// On by default: runs only when there is new conversation/edits and after a quiet window.
    pub enabled: bool,
    pub every: Every,
    /// Local time.
    pub hour: u32,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            every: Every::Day,
            hour: 3,
        }
    }
}

impl Settings {
    /// The latest scheduled time that has come. One missed while the computer slept counts.
    fn latest(&self, now: NaiveDateTime) -> Option<NaiveDateTime> {
        let time = NaiveTime::from_hms_opt(self.hour, 0, 0)?;
        let mut day = now.date();
        if now.time() < time {
            day = day.checked_sub_days(Days::new(1))?;
        }
        if self.every == Every::Week {
            let since_monday = day.weekday().num_days_from_monday();
            day = day.checked_sub_days(Days::new(since_monday.into()))?;
        }
        Some(day.and_time(time))
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct State {
    /// Everything up to here was looked at.
    considered_at: Option<String>,
    last: Option<Last>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Last {
    at: String,
    input_id: Uuid,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Running,
    Changed,
    Unchanged,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LastRun {
    pub at: String,
    pub outcome: Outcome,
}

pub fn settings(home: &HomeLayout) -> io::Result<Settings> {
    locked(home, "upkeep", |root| load(&root.join(SETTINGS)))
}

pub fn save_settings(home: &HomeLayout, next: Settings) -> io::Result<()> {
    if next.hour > 23 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "The hour is out of range",
        ));
    }
    locked(home, "upkeep", |root| {
        let current: Settings = load(&root.join(SETTINGS))?;
        if next.enabled && next != current {
            // The first one comes at the next scheduled time, not right away.
            let mut state: State = load(&root.join(STATE))?;
            state.considered_at = Some(cccc_contracts::utc_now());
            write_secret_json(&root.join(STATE), &state)?;
        }
        write_secret_json(&root.join(SETTINGS), &next)
    })
}

/// Whether anybody talked to Chet or changed its files since then, and when last.
fn news(home: &HomeLayout, since: DateTime<Utc>) -> io::Result<Option<DateTime<Utc>>> {
    let page = Store::for_home(home)
        .page(None, 100)
        .map_err(io::Error::other)?;
    let talked = page.records.iter().filter_map(|record| match record {
        Record::Input { id, created_at, .. } if OwnInput::of(*id).is_none() => Some(created_at),
        Record::Result {
            created_at,
            input_ids,
            ..
        } if input_ids.iter().any(|id| OwnInput::of(*id).is_none()) => Some(created_at),
        Record::VoiceDelegation { created_at, .. }
        | Record::GroupInput { created_at, .. }
        | Record::ImInput { created_at, .. }
        | Record::Transcript { created_at, .. } => Some(created_at),
        _ => None,
    });
    let changes = documents::history(home)?;
    let changed = changes
        .iter()
        .filter(|change| !matches!(change.origin, Origin::Upkeep | Origin::Refused))
        .map(|change| &change.at);
    Ok(talked
        .chain(changed)
        .filter_map(|at| parse_time(at))
        .filter(|at| *at > since)
        .max())
}

/// The input to register when an upkeep is due. It is noted before anything starts, so a
/// crash loses one rather than repeating it.
pub fn begin<Z: TimeZone>(home: &HomeLayout, now: &DateTime<Z>) -> io::Result<Option<Uuid>> {
    locked(home, "upkeep", |root| {
        let settings: Settings = load(&root.join(SETTINGS))?;
        let mut state: State = load(&root.join(STATE))?;
        let since = state.considered_at.as_deref().and_then(parse_time);
        let considered = since.map(|at| at.with_timezone(&now.timezone()).naive_local());
        if !settings.enabled
            || settings
                .latest(now.naive_local())
                .is_none_or(|due| considered.is_some_and(|considered| considered >= due))
        {
            return Ok(None);
        }
        let now = now.with_timezone(&Utc);
        // This also records what changed until now, so the upkeep can be told apart. While a
        // file seems to hold a credential its changes are not recorded, and could be lost.
        let files = documents::list(home).map_err(io::Error::other)?;
        if files.iter().any(|file| file.has_secret) {
            return Ok(None);
        }
        let news = news(home, since.unwrap_or(DateTime::UNIX_EPOCH))?;
        if news.is_some_and(|at| now - at < Duration::minutes(QUIET_MINUTES)) {
            return Ok(None);
        }
        let input_id = news.map(|_| OwnInput::MemoryUpkeep.new_id());
        state.considered_at = Some(now.to_rfc3339());
        if let Some(input_id) = input_id {
            state.last = Some(Last {
                at: now.to_rfc3339(),
                input_id,
            });
        }
        write_secret_json(&root.join(STATE), &state)?;
        Ok(input_id)
    })
}

/// `live` tells whether the host still works on an input.
pub fn last_run(
    home: &HomeLayout,
    changes: &[documents::Change],
    live: &dyn Fn(Uuid) -> bool,
) -> io::Result<Option<LastRun>> {
    let state: State = locked(home, "upkeep", |root| load(&root.join(STATE)))?;
    let Some(last) = state.last else {
        return Ok(None);
    };
    let outcome = match own_turn(home, last.input_id, live)? {
        OwnTurn::Running => Outcome::Running,
        OwnTurn::Failed => Outcome::Failed,
        OwnTurn::Completed(result)
            if changes
                .iter()
                .any(|change| change.result_id == Some(result)) =>
        {
            Outcome::Changed
        }
        OwnTurn::Completed(_) => Outcome::Unchanged,
    };
    Ok(Some(LastRun {
        at: last.at,
        outcome,
    }))
}
