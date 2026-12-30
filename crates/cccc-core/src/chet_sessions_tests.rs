use super::*;
use crate::chet_history::{Outcome, Record, TextRequest};

fn fixture() -> (tempfile::TempDir, HomeLayout) {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    (temp, home)
}

fn ask(home: &HomeLayout, text: &str) -> Uuid {
    let id = Uuid::new_v4();
    Store::for_home(home)
        .register_input(
            id,
            TextRequest {
                text: text.into(),
                ..TextRequest::default()
            },
        )
        .expect("input");
    id
}

fn answer(home: &HomeLayout, input: Uuid, text: &str) -> Uuid {
    let id = Uuid::new_v4();
    Store::for_home(home)
        .record_result(
            id,
            vec![input],
            Outcome {
                generation: "g".into(),
                turn_id: id.to_string(),
                status: "completed".into(),
                text: text.into(),
                error: String::new(),
            },
        )
        .expect("result");
    id
}

fn texts(home: &HomeLayout) -> Vec<String> {
    Store::for_home(home)
        .page(None, 100)
        .expect("page")
        .records
        .into_iter()
        .filter_map(|record| match record {
            Record::Input { request, .. } => Some(request.text),
            Record::Result { outcome, .. } => Some(outcome.text),
            _ => None,
        })
        .collect()
}

#[test]
fn a_session_has_its_own_conversation_and_shares_the_rest_of_its_chet() {
    let (_temp, home) = fixture();
    let id = Uuid::new_v4();
    create(&home, id, "", None).expect("create");
    let session = scope(&home, &id.to_string()).expect("scope");

    ask(&home, "main question");
    ask(&session, "side question");
    assert_eq!(texts(&home), ["main question"]);
    assert_eq!(texts(&session), ["side question"]);
    assert_ne!(
        crate::chets::thread_receipt_path(&home),
        crate::chets::thread_receipt_path(&session)
    );
    assert_eq!(
        crate::chet_linked_groups::storage_path(&home),
        crate::chet_linked_groups::storage_path(&session)
    );
    assert_eq!(
        crate::chet_attachments::attachments_dir(&home),
        crate::chet_attachments::attachments_dir(&session)
    );
    assert_eq!(
        crate::codex_voice_settings::workdir_path(&home).expect("main folder"),
        crate::codex_voice_settings::workdir_path(&session).expect("session folder")
    );
    for unknown in ["../main", "", &Uuid::new_v4().to_string()] {
        assert!(matches!(scope(&home, unknown), Err(Error::NotFound)));
    }
}

#[test]
fn the_key_of_a_scope_restores_exactly_that_scope() {
    let (_temp, home) = fixture();
    let id = Uuid::new_v4();
    for scoped in [
        home.clone(),
        home.for_chet("ops"),
        home.for_session(id),
        home.for_chet("ops").for_session(id),
    ] {
        let restored = scoped
            .chet_key()
            .map_or_else(|| Some(home.clone()), |key| home.for_chet_key(&key));
        assert_eq!(restored, Some(scoped));
    }
    for invalid in ["ops/not-a-session", "../x", "ops/", "/"] {
        assert_eq!(home.for_chet_key(invalid), None, "{invalid}");
    }
}

#[test]
fn the_first_message_names_a_session_until_the_user_does() {
    let (_temp, home) = fixture();
    let id = Uuid::new_v4();
    create(&home, id, "", None).expect("create");
    let session = home.for_session(id);
    title_from_input(&session, "\n  Plan the release  \nmore").expect("title");
    title_from_input(&session, "Something else").expect("kept");
    assert_eq!(get(&home, id).expect("get").title, "Plan the release");

    let rename = |title: &str| {
        change(
            &home,
            Some(id),
            Update {
                title: Some(title.into()),
                archived: None,
                ..Update::default()
            },
        )
        .expect("rename");
    };
    rename("Mine");
    title_from_input(&session, "Not this").expect("kept");
    assert_eq!(get(&home, id).expect("get").title, "Mine");
    rename("");
    title_from_input(&session, "Again").expect("automatic");
    assert_eq!(get(&home, id).expect("get").title, "Again");

    let archive_main = Update {
        title: None,
        archived: Some(true),
        ..Update::default()
    };
    assert!(matches!(
        change(&home, None, archive_main),
        Err(Error::Invalid(_))
    ));
}

#[test]
fn a_branch_copies_only_ended_turns_up_to_the_message_and_leaves_the_source_alone() {
    let (_temp, home) = fixture();
    let first = ask(&home, "q1");
    let first_answer = answer(&home, first, "a1");
    let second = ask(&home, "q2");
    let waiting = ask(&home, "q3");
    answer(&home, second, "a2");
    let source = |record_id| {
        Some(BranchSource {
            session_id: MAIN.into(),
            record_id,
        })
    };
    let before = texts(&home);

    let early = Uuid::new_v4();
    create(&home, early, "", source(first_answer)).expect("branch from an answer");
    assert_eq!(texts(&home.for_session(early)), ["q1", "a1"]);

    // A question takes its own answer along, but not one still being worked on.
    let late = Uuid::new_v4();
    create(&home, late, "", source(second)).expect("branch from a question");
    assert_eq!(texts(&home.for_session(late)), ["q1", "a1", "q2", "a2"]);
    ask(&home.for_session(late), "only here");
    assert_eq!(texts(&home), before);

    // A retry neither copies again nor drops what was said since.
    create(&home, late, "", source(second)).expect("retry");
    assert_eq!(texts(&home.for_session(late)).len(), 5);

    let refused = Uuid::new_v4();
    assert!(matches!(
        create(&home, refused, "", source(waiting)),
        Err(Error::BranchNotReady)
    ));
    assert!(matches!(
        create(&home, refused, "", source(Uuid::new_v4())),
        Err(Error::BranchInvalid)
    ));
    assert!(matches!(get(&home, refused), Err(Error::NotFound)));
}

#[test]
fn a_runtime_is_told_the_newest_part_of_what_was_said_before() {
    let (_temp, home) = fixture();
    let first = ask(&home, "first question");
    answer(&home, first, "first answer");
    let second = ask(&home, "second question");
    let latest = answer(&home, second, "second answer");
    let current = ask(&home, "now");
    let store = Store::for_home(&home);
    let said = |limit| -> Vec<String> {
        store
            .earlier_text(current, limit)
            .expect("text")
            .into_iter()
            .map(|quote| quote.text)
            .collect()
    };
    assert_eq!(
        said(1000),
        [
            "first question",
            "first answer",
            "second question",
            "second answer"
        ]
    );
    assert_eq!(said(21), ["…question", "second answer"]);
    assert_eq!(store.latest_result().expect("latest"), Some(latest));
}

#[test]
fn a_session_can_use_its_own_model_without_changing_the_others() {
    use crate::codex_voice_settings::{resolve_existing, save};
    use cccc_contracts::{ActorRuntime, AgentRuntimeSettings};
    let (_temp, home) = fixture();
    let settings = AgentRuntimeSettings {
        runtime: ActorRuntime::Claude,
        command: ["claude", "--model", "sonnet"].map(str::to_owned).to_vec(),
        ..AgentRuntimeSettings::default()
    };
    save(&home, &settings).expect("save");
    let (own, other) = (Uuid::new_v4(), Uuid::new_v4());
    for id in [own, other] {
        create(&home, id, "", None).expect("session");
    }
    let command = |home: &HomeLayout, settings: &AgentRuntimeSettings| {
        let resolved = resolve_existing(home, settings, &Default::default()).expect("resolve");
        resolved.command.join(" ")
    };
    let choose = |id, model| {
        change(
            &home,
            id,
            Update {
                model: Some(model),
                ..Update::default()
            },
        )
    };
    let opus = SessionModel::new(ActorRuntime::Claude, "opus", "").expect("choice");
    choose(Some(own), Some(opus.clone())).expect("choose");
    assert!(
        choose(None, Some(opus)).is_err(),
        "the main one has the settings"
    );

    let own_home = home.for_session(own);
    assert_eq!(command(&own_home, &settings), "claude --model opus");
    for same in [&home, &home.for_session(other)] {
        assert_eq!(command(same, &settings), "claude --model sonnet");
    }
    // The name of a Claude model means nothing to Codex.
    let codex = AgentRuntimeSettings::default();
    assert_eq!(command(&own_home, &codex), command(&home, &codex));

    choose(Some(own), None).expect("follow the Chet again");
    assert_eq!(command(&own_home, &settings), "claude --model sonnet");
}
