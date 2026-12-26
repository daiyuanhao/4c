use super::*;
use crate::chet_history::TextRequest;
use chrono::FixedOffset;

fn at(text: &str) -> NaiveDateTime {
    text.parse().expect("time")
}

#[test]
fn the_latest_scheduled_time_counts_even_when_the_computer_slept_through_it() {
    let daily = Settings {
        enabled: true,
        ..Settings::default()
    };
    // 2026-01-07 is a Wednesday.
    let latest = |settings: Settings, now| settings.latest(at(now)).expect("slot");
    assert_eq!(
        latest(daily, "2026-01-07T09:30:00"),
        at("2026-01-07T03:00:00")
    );
    assert_eq!(
        latest(daily, "2026-01-07T02:59:00"),
        at("2026-01-06T03:00:00")
    );
    let weekly = Settings {
        every: Every::Week,
        ..daily
    };
    assert_eq!(
        latest(weekly, "2026-01-07T02:00:00"),
        at("2026-01-05T03:00:00")
    );
    assert_eq!(
        latest(weekly, "2026-01-05T02:00:00"),
        at("2025-12-29T03:00:00")
    );
}

#[test]
fn an_upkeep_starts_once_and_only_after_something_new_and_a_quiet_moment() {
    let temp = tempfile::tempdir().expect("home");
    let home = HomeLayout::from_path(temp.path()).expect("layout");
    let zone = FixedOffset::east_opt(8 * 3600).expect("zone");
    let in_days =
        |days: i64| Utc::now().with_timezone(&zone) + Duration::days(days) + Duration::minutes(20);
    let talk = || {
        let request = TextRequest {
            text: "I moved to Kyoto".into(),
            context: None,
            groups: vec![],
            attachments: vec![],
        };
        Store::for_home(&home)
            .register_input(Uuid::new_v4(), request)
            .expect("input");
    };
    talk();
    assert!(settings(&home).expect("default").enabled);
    save_settings(
        &home,
        Settings {
            enabled: false,
            ..Settings::default()
        },
    )
    .expect("off");
    assert_eq!(begin(&home, &in_days(2)).expect("off"), None);
    let on = Settings {
        enabled: true,
        ..Settings::default()
    };
    save_settings(&home, on).expect("on");
    // What was said before it was turned on is not new.
    assert_eq!(begin(&home, &in_days(2)).expect("nothing new"), None);

    save_settings(&home, Settings { hour: 4, ..on }).expect("again");
    talk();
    let soon = Utc::now().with_timezone(&zone) + Duration::minutes(1);
    assert_eq!(begin(&home, &soon).expect("still talking"), None);
    let memory = crate::codex_voice_settings::workdir(&home)
        .expect("folder")
        .join("MEMORY.md");
    let clean = std::fs::read(&memory).expect("memory");
    std::fs::write(&memory, format!("api_key = {}\n", "abc12345")).expect("a key");
    assert_eq!(begin(&home, &in_days(2)).expect("unrecorded text"), None);
    std::fs::write(&memory, clean).expect("cleaned");
    let id = begin(&home, &in_days(2)).expect("due").expect("an upkeep");
    assert_eq!(OwnInput::of(id), Some(OwnInput::MemoryUpkeep));
    assert_eq!(begin(&home, &in_days(2)).expect("once"), None);
    assert_eq!(begin(&home, &in_days(3)).expect("nothing new"), None);
    let last = last_run(&home, &[], &|_| false)
        .expect("last")
        .expect("run");
    assert_eq!(last.outcome, Outcome::Failed);
}
