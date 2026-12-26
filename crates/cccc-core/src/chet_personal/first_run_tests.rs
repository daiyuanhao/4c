use super::*;
use crate::chet_history::{Outcome, StartFailure, TextRequest};
use crate::codex_voice_settings;
use serde_json::Map;

fn home() -> (tempfile::TempDir, HomeLayout) {
    let temp = tempfile::tempdir().expect("home");
    let home = HomeLayout::from_path(temp.path()).expect("layout");
    (temp, home)
}

fn now(home: &HomeLayout, live: bool) -> FirstRun {
    let files = documents::list(home).expect("files");
    state(home, &files, &|_| live).expect("state")
}

fn ask(home: &HomeLayout, id: Uuid) {
    let request = TextRequest {
        text: "hello".into(),
        context: None,
        groups: vec![],
        attachments: vec![],
    };
    Store::for_home(home)
        .register_input(id, request)
        .expect("input");
}

fn end(home: &HomeLayout, id: Uuid, status: &str) {
    let outcome = Outcome {
        generation: "g".into(),
        turn_id: id.to_string(),
        status: status.into(),
        text: "Hi".into(),
        error: String::new(),
    };
    Store::for_home(home)
        .record_result(Uuid::new_v4(), vec![id], outcome)
        .expect("result");
}

#[test]
fn an_interrupted_opening_is_offered_once_more_and_a_finished_one_never() {
    let (_temp, home) = home();
    let FirstRun::Pending(first) = now(&home, false) else {
        panic!("a new Chet speaks first");
    };
    ask(&home, first);
    assert_eq!(now(&home, true), FirstRun::Running(first));
    end(&home, first, "interrupted");
    let FirstRun::Pending(second) = now(&home, false) else {
        panic!("one more try");
    };
    assert_ne!(first, second);
    ask(&home, second);
    Store::for_home(&home)
        .record_not_started(Uuid::new_v4(), second, StartFailure::AssistantUnavailable)
        .expect("not started");
    assert_eq!(now(&home, false), FirstRun::Done);

    let ops = tempfile::tempdir().expect("home");
    let other = HomeLayout::from_path(ops.path()).expect("layout");
    ask(&other, first);
    end(&other, first, "completed");
    assert_eq!(now(&other, false), FirstRun::Done);
}

#[test]
fn chet_does_not_speak_first_once_the_user_talked_or_wrote_a_file() {
    let (_temp, talked) = home();
    ask(&talked, Uuid::new_v4());
    assert_eq!(now(&talked, false), FirstRun::Done);

    let (_temp, wrote) = home();
    documents::list(&wrote).expect("files");
    let folder = codex_voice_settings::workdir(&wrote).expect("folder");
    std::fs::write(folder.join("GOALS.md"), "- [ ] Ship\n").expect("goal");
    assert_eq!(now(&wrote, false), FirstRun::Done);
    let files = documents::list(&wrote).expect("files");
    let touched = files
        .iter()
        .filter(|file| !file.is_default)
        .map(|file| file.file)
        .collect::<Vec<_>>();
    assert_eq!(touched, [documents::File::Goals]);
}

#[test]
fn suggestions_use_what_groups_say_about_themselves_without_credentials() {
    let (_temp, home) = home();
    let store = GroupStore::new(home.clone()).expect("store");
    let shop = store.create("Shop", "Online shop").expect("group");
    let secret = format!("api_key = {}", "abc12345");
    store.create("Keys", &secret).expect("group");
    let mut brief = Map::new();
    brief.insert("op".into(), json!("coordination.brief.update"));
    brief.insert("objective".into(), json!("Open in\nMarch"));
    ContextStore::new(home.clone())
        .expect("contexts")
        .sync(&shop.group_id, &[brief], None, "user", false)
        .expect("objective");

    let found = suggestions(&home, "2026-01-02").expect("suggestions");
    assert_eq!(found.goals.len(), 1);
    assert_eq!(found.goals[0].text, "Open in March");
    assert_eq!(
        found.memory_draft,
        "# Memory\n\n- 2026-01-02 Shop: Online shop\n"
    );
    let opening = opening(&home, Some("zh-CN")).expect("opening");
    assert!(opening.contains("zh-CN") && opening.contains("Online shop"));
    assert!(!opening.contains("abc12345"));

    let goals = documents::list(&home).expect("files").remove(0);
    let next = "- [ ] Open in March\n";
    documents::save(&home, goals.file, next, &goals.revision).expect("goal");
    assert!(
        suggestions(&home, "2026-01-02")
            .expect("again")
            .goals
            .is_empty()
    );
}
