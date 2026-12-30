use super::*;
use cccc_contracts::AgentRuntimeSettings;

fn setup() -> (tempfile::TempDir, HomeLayout, Actor) {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let mut actor = Actor::new("ops-1");
    actor.generation = "one".into();
    (temp, home, actor)
}

fn group(shared: bool) -> GroupDoc {
    let mut group: GroupDoc = serde_json::from_value(serde_json::json!({
        "v": 1, "group_id": "g_1", "title": "Chets", "created_at": "", "updated_at": "",
    }))
    .expect("group");
    if shared {
        group
            .extra
            .insert(SHARED_GROUP_KEY.into(), Default::default());
    }
    group
}

#[test]
fn a_person_lets_every_chet_of_the_group_go_on_and_the_count_survives_a_reload() {
    let (_temp, home, actor) = setup();
    let hear = |actor: &Actor| {
        let event = Event::new("chat.message", "g_1");
        heard(&home, "g_1", actor, &event.id).expect("heard")
    };
    assert_eq!(hear(&actor), None);
    let mut other = Actor::new("writer");
    other.generation = "one".into();
    link(&home, "g_1", &actor, "", false, vec![]).expect("link");
    link(&home, "g_1", &other, "", false, vec![]).expect("link");

    for _ in 0..MAX_WITHOUT_A_PERSON {
        assert_eq!(hear(&actor), Some(Heard::Deliver));
        assert_eq!(hear(&other), Some(Heard::Deliver));
    }
    assert_eq!(hear(&actor), Some(Heard::Paused));
    assert_eq!(hear(&actor), Some(Heard::Waiting));
    let waits = |actor: &Actor| find(&home, "g_1", actor).unwrap().unwrap().waits();
    assert!(waits(&actor) && !waits(&other));

    assert!(resume(&home, "g_2", None).expect("resume").is_empty());
    // Written to by a colleague, only that one goes on.
    assert!(
        resume(&home, "g_1", Some(&["writer"]))
            .expect("resume")
            .is_empty()
    );
    assert!(waits(&actor));
    assert_eq!(hear(&other), Some(Heard::Deliver));
    assert_eq!(resume(&home, "g_1", None).expect("resume"), ["ops-1"]);
    assert!(resume(&home, "g_1", None).expect("resume").is_empty());
    // The one that was about to wait starts over too.
    assert_eq!(hear(&other), Some(Heard::Deliver));
}

#[test]
fn only_a_persons_chat_message_counts_as_one() {
    let mut event = Event::new("chat.message", "g_1");
    for (by, person) in [
        ("user", true),
        ("user:ethan", true),
        ("ethan-dev", false),
        ("svc:chet", false),
        ("system", false),
    ] {
        event.by = by.into();
        assert_eq!(from_a_person(&event), person, "{by}");
    }
    event.by = "user".into();
    event.kind = "system.notify".into();
    assert!(!from_a_person(&event));
}

#[test]
fn a_member_created_again_is_not_the_chet() {
    let (_temp, home, mut actor) = setup();
    link(&home, "g_1", &actor, "", false, vec![]).expect("link");
    assert!(find(&home, "g_2", &actor).expect("find").is_none());
    actor.generation = "two".into();
    assert!(find(&home, "g_1", &actor).expect("find").is_none());
    assert!(instructions(&home, &group(false), &actor).is_none());
}

#[test]
fn a_chets_own_files_come_along_but_its_memory_only_where_allowed() {
    let (_temp, home, actor) = setup();
    let ops = chets::create(&home, "Ops", AgentRuntimeSettings::default()).expect("create");
    link(&home, "g_1", &actor, &ops.id, false, vec![]).expect("link");
    assert_eq!(
        carried(&home, &ops.id, File::Soul).expect("soul"),
        Carried::Empty
    );

    let folder = chets::folder(&home, &ops.id);
    std::fs::write(folder.join("MEMORY.md"), "The user lives in Lisbon.").expect("memory");
    std::fs::write(folder.join("SOUL.md"), "# Ops\n\nTalk like a sailor.").expect("soul");
    let text = instructions(&home, &group(false), &actor).expect("instructions");
    assert!(text.contains("You are Ops") && text.contains("Talk like a sailor."));
    assert!(text.contains("Lisbon") && text.contains(&folder.display().to_string()));
    // Colleagues can talk to it in a shared Group, so its memory waits for the user's word.
    let text = instructions(&home, &group(true), &actor).expect("instructions");
    assert!(text.contains("sailor") && !text.contains("Lisbon"));
    assert!(!text.contains(&folder.display().to_string()));
    link(&home, "g_1", &actor, &ops.id, true, vec![]).expect("link");
    let text = instructions(&home, &group(true), &actor).expect("instructions");
    assert!(text.contains("Lisbon"));

    std::fs::write(
        folder.join("SOUL.md"),
        "Talk like a sailor.\npassword: hunter2hunter2",
    )
    .expect("soul");
    let text = instructions(&home, &group(false), &actor).expect("instructions");
    assert!(!text.contains("sailor") && !text.contains("hunter2"));

    let long = "Talk like a sailor.\n".repeat(documents::MAX_BYTES / 10);
    std::fs::write(folder.join("SOUL.md"), long).expect("soul");
    assert_eq!(
        carried(&home, &ops.id, File::Soul).expect("soul"),
        Carried::TooLong
    );

    // Once the Chet is deleted, its member is an ordinary one.
    chets::remove(&home, &ops.id).expect("remove");
    assert!(instructions(&home, &group(false), &actor).is_none());
}

#[cfg(unix)]
#[test]
fn a_soul_that_links_elsewhere_is_not_read() {
    let (temp, home, actor) = setup();
    let ops = chets::create(&home, "Ops", AgentRuntimeSettings::default()).expect("create");
    link(&home, "g_1", &actor, &ops.id, false, vec![]).expect("link");
    let elsewhere = temp.path().join("private.txt");
    std::fs::write(&elsewhere, "Someone else's notes").expect("file");
    let path = chets::folder(&home, &ops.id).join("SOUL.md");
    std::fs::remove_file(&path).expect("default soul");
    std::os::unix::fs::symlink(&elsewhere, &path).expect("symlink");
    assert!(carried(&home, &ops.id, File::Soul).is_err());
    let text = instructions(&home, &group(false), &actor).expect("instructions");
    assert!(!text.contains("notes"));
}

#[test]
fn repeated_delivery_of_a_source_costs_one_place_until_the_user_continues() {
    let (_temp, home, actor) = setup();
    link(&home, "g_1", &actor, "", false, vec![]).expect("link");
    let offer = |id: &str| heard(&home, "g_1", &actor, id).expect("count");
    for i in 0..MAX_WITHOUT_A_PERSON {
        let id = format!("source-{i}");
        assert_eq!(offer(&id), Some(Heard::Deliver));
        assert_eq!(offer(&id), Some(Heard::Deliver));
    }
    assert_eq!(offer("next"), Some(Heard::Paused));
    assert_eq!(offer("next"), Some(Heard::Waiting));
    resume(&home, "g_1", None).expect("resume");
    let member = find(&home, "g_1", &actor)
        .expect("members")
        .expect("member");
    assert!(member.counted.is_empty());
    assert_eq!(offer("next"), Some(Heard::Deliver));
}
