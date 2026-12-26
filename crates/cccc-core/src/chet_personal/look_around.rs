//! Looking around: a few times a day Chet reads the Groups it watches and tells the user, on
//! its own page only, what waits for them, what is stuck and what just got done. Following up
//! with members is `proactive`, a separate switch.
use super::proactive::{Briefing, GroupMemory, Patrol};
use super::{load, load_lines, locked, push_line};
use crate::HomeLayout;
use crate::fs::write_secret_json;
use chrono::{DateTime, Datelike, TimeZone, Timelike, Weekday};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io;

const SETTINGS: &str = "look_around.json";
const SEEN: &str = "look_around_seen.json";
const REPORTS: &str = "look_around_reports.jsonl";
const KEPT_REPORTS: usize = 100;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    pub enabled: bool,
    pub interval_hours: u32,
    pub weekdays_only: bool,
    /// Local time; the end hour itself is outside.
    pub start_hour: u32,
    pub end_hour: u32,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            interval_hours: 4,
            weekdays_only: true,
            start_hour: 8,
            end_hour: 20,
        }
    }
}

impl Settings {
    /// Whether the user wants to be told something at this local time.
    #[must_use]
    pub fn open_at<Z: TimeZone>(&self, now: &DateTime<Z>) -> bool {
        self.enabled
            && (self.start_hour..self.end_hour).contains(&now.hour())
            && !(self.weekdays_only && matches!(now.weekday(), Weekday::Sat | Weekday::Sun))
    }
}

pub fn settings(home: &HomeLayout) -> io::Result<Settings> {
    locked(home, "look_around", |root| load(&root.join(SETTINGS)))
}

pub fn save_settings(home: &HomeLayout, next: Settings) -> io::Result<()> {
    if !(1..=24).contains(&next.interval_hours)
        || next.start_hour >= next.end_hour
        || next.end_hour > 24
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "The interval or the hours are out of range",
        ));
    }
    locked(home, "look_around", |root| {
        let current: Settings = load(&root.join(SETTINGS))?;
        if next.enabled && !current.enabled {
            // What happened while it was off is not news.
            write_secret_json(&root.join(SEEN), &Patrol::default())?;
        }
        write_secret_json(&root.join(SETTINGS), &next)
    })
}

pub fn seen(home: &HomeLayout) -> io::Result<Patrol> {
    locked(home, "look_around", |root| load(&root.join(SEEN)))
}

/// Keep what a look found unless the user turned it off meanwhile.
pub fn commit(
    home: &HomeLayout,
    checked_at: String,
    groups: BTreeMap<String, GroupMemory>,
    report: Option<Briefing>,
) -> io::Result<()> {
    locked(home, "look_around", |root| {
        if !load::<Settings>(&root.join(SETTINGS))?.enabled {
            return Ok(());
        }
        let seen = Patrol {
            checked_at: Some(checked_at),
            groups,
        };
        write_secret_json(&root.join(SEEN), &seen)?;
        report.map_or(Ok(()), |report| {
            push_line(&root.join(REPORTS), report, KEPT_REPORTS)
        })
    })
}

/// Oldest first.
pub fn reports(home: &HomeLayout) -> io::Result<Vec<Briefing>> {
    locked(home, "look_around", |root| load_lines(&root.join(REPORTS)))
}
