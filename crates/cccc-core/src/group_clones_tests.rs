use super::*;
use cccc_contracts::{ActorRole, ActorRuntime};
use serde_json::json;

struct Fixture {
    temp: tempfile::TempDir,
    home: HomeLayout,
    store: GroupStore,
    group: String,
}

fn member_actor(id: &str, title: &str, runtime: ActorRuntime) -> Actor {
    let mut actor = Actor::new(id);
    actor.title = title.into();
    actor.runtime = runtime;
    actor.created_at = "2026-01-01T00:00:00Z".into();
    actor
}

fn fixture() -> Fixture {
    let temp = tempfile::tempdir().expect("temp");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    let store = GroupStore::new(home.clone()).expect("store");
    let group = store.create("Project", "").expect("group").group_id;
    let folder = temp.path().join("project");
    std::fs::create_dir(&folder).expect("folder");
    let scope = crate::scope::detect(&folder).expect("scope");
    crate::group_scope::attach(&store, &group, scope).expect("attach");
    store
        .mutate(&group, |document| {
            let mut lead = member_actor("lead", "Lead", ActorRuntime::Codex);
            lead.role = Some(ActorRole::Foreman);
            let mut peer = member_actor("peer", "Peer", ActorRuntime::Claude);
            peer.env.insert("PLAIN".into(), "1".into());
            document.actors = vec![
                lead,
                peer,
                member_actor("web", "Web", ActorRuntime::WebModel),
            ];
            Ok(())
        })
        .expect("members");
    Fixture {
        temp,
        home,
        store,
        group,
    }
}

impl Fixture {
    fn say(&self, by: &str, to: &[&str], text: &str, reply_to: Option<&str>) -> String {
        let mut data = json!({"text":text,"to":to});
        if !by.starts_with("user") {
            // As the daemon records them.
            data["sender_title"] = json!("Peer");
            data["sender_runtime"] = json!("antigravity");
            data["attachments"] = json!([{"title":"plan.pdf"}]);
        }
        if let Some(event) = reply_to {
            data["reply_to"] = json!(event);
        }
        let mut event = Event::new("chat.message", &self.group);
        event.by = by.into();
        event.data = data.as_object().expect("data").clone();
        let path = self.store.ledger_path(&self.group).expect("ledger");
        ledger::append(&path, &event).expect("append");
        event.id
    }

    fn create(&self, event: &str) -> Result<Session, CreateError> {
        create(&self.home, &self.group, Uuid::new_v4(), event, "")
    }

    fn source_of(&self, event: &str) -> String {
        let session = self.create(event).expect("clone");
        session.clone_of.expect("source").actor_id
    }

    fn scope(&self, session: &Session) -> HomeLayout {
        self.home
            .for_group_clones(&self.group)
            .for_session(session.id)
    }
}

#[test]
fn a_message_names_the_member_to_clone_and_never_someone_else() {
    let f = fixture();
    assert_eq!(f.source_of(&f.say("peer", &["user"], "done", None)), "peer");
    assert_eq!(f.source_of(&f.say("user", &["peer"], "go", None)), "peer");
    assert_eq!(f.source_of(&f.say("user", &[], "anyone", None)), "lead");
    assert_eq!(f.source_of(&f.say("user", &["@all"], "all", None)), "lead");

    f.store
        .mutate(&f.group, |document| {
            document.extra.insert(
                crate::shared_group::store::SHARED_GROUP_KEY.into(),
                json!({"agents":[{"id":"far","title":"Far"}]}),
            );
            Ok(())
        })
        .expect("remote");
    for (event, error) in [
        (f.say("user", &["far"], "x", None), SourceError::Remote),
        (f.say("far", &["user"], "x", None), SourceError::Remote),
        (f.say("user", &["gone"], "x", None), SourceError::Missing),
        (f.say("web", &["user"], "x", None), SourceError::Unsupported),
        ("absent".into(), SourceError::MessageMissing),
    ] {
        match f.create(&event) {
            Err(CreateError::Source(found)) => assert_eq!(found, error),
            other => panic!("{error:?}: {other:?}"),
        }
    }
}

#[test]
fn it_starts_with_what_the_user_and_the_member_said_up_to_that_message() {
    let f = fixture();
    let quoted = f.say("lead", &["web"], "between others, quoted later", None);
    f.say("lead", &["web"], "between others", None);
    f.say("user", &["peer"], "first question", None);
    f.say("peer", &["user"], "password=hunter2hunter2hunter2", None);
    let at = f.say("peer", &["user"], "the answer", Some(&quoted));
    f.say("user", &["peer"], "said later", None);

    let home = f.scope(&f.create(&at).expect("clone"));
    let context = starting_context(&home).expect("context");
    let texts: Vec<_> = context.iter().map(|m| m.text.as_str()).collect();
    assert_eq!(
        texts,
        [
            "between others, quoted later\n[Attachment: plan.pdf]",
            "first question",
            OMITTED,
            "the answer\n[Attachment: plan.pdf]"
        ]
    );
    assert_eq!(context[3].by_title, "Peer");

    let long = "é".repeat(MAX_CONTEXT_BYTES);
    let at = f.say("peer", &["user"], &long, None);
    let home = f.scope(&f.create(&at).expect("clone"));
    let context = starting_context(&home).expect("context");
    assert_eq!(context.len(), 1);
    assert!(context[0].text.len() <= MAX_CONTEXT_BYTES + "…".len());
}

#[test]
fn it_runs_like_its_member_and_apart_from_every_chet() {
    let f = fixture();
    let session = f
        .create(&f.say("peer", &["user"], "hi", None))
        .expect("clone");
    let home = f.scope(&session);
    assert!(!home.is_first_chet());
    let key = home.chet_key().expect("key");
    assert_eq!(key, format!("@{}/{}", f.group, session.id));
    assert_eq!(
        f.home.for_chet_key(&key).and_then(|h| h.chet_key()),
        Some(key)
    );

    let settings = crate::codex_voice_settings::load(&home).expect("settings");
    assert_eq!(settings.runtime, ActorRuntime::Claude);
    let folder = f.temp.path().join("project").canonicalize().expect("path");
    let before = std::fs::read_dir(&folder).expect("folder").count();
    assert_eq!(
        crate::codex_voice_settings::workdir(&home).expect("workdir"),
        folder
    );
    assert_eq!(std::fs::read_dir(&folder).expect("folder").count(), before);

    let secrets = actor_secret_path(&f.home, &f.group, "peer");
    std::fs::create_dir_all(secrets.parent().expect("directory")).expect("directory");
    std::fs::write(&secrets, r#"{"TOKEN":"fake"}"#).expect("private");
    let environment = crate::codex_voice_settings::private_environment(&home).expect("values");
    assert_eq!(environment["PLAIN"], "1");
    assert_eq!(environment["TOKEN"], "fake");
    let registry = std::fs::read_to_string(root(&f.home, &f.group).join("registry.json"));
    assert!(!registry.expect("registry").contains("fake"));

    assert!(crate::codex_voice_settings::save(&home, &settings).is_err());
    assert!(chet_sessions::list(&f.home).expect("Chet").1.is_empty());

    // A member added again under the same ID is not the one it was made from.
    assert!(has_source(&home).expect("source"));
    f.store
        .mutate(&f.group, |document| {
            document.actors[1].created_at = "2026-02-02T00:00:00Z".into();
            Ok(())
        })
        .expect("replace");
    assert!(!has_source(&home).expect("source"));
    assert!(crate::codex_voice_settings::private_environment(&home).is_err());
}

#[test]
fn creating_again_is_the_same_clone_and_deleting_leaves_nothing() {
    let f = fixture();
    let event = f.say("peer", &["user"], "hi", None);
    let other = f.say("peer", &["user"], "again", None);
    let id = Uuid::new_v4();
    let make = |event: &str| create(&f.home, &f.group, id, event, "");
    let first = make(&event).expect("clone");
    assert_eq!(make(&event).expect("again"), first);
    assert!(make(&other).is_err());

    let clones = f.home.for_group_clones(&f.group);
    let directory = chet_sessions::state_dir(&clones, id);
    assert!(directory.join("context.json").exists());
    assert!(begin_delete(&clones, id).expect("begin"));
    assert!(
        make(&event).is_err(),
        "one being deleted does not come back"
    );
    finish_delete(&clones, id).expect("finish");
    assert!(!directory.exists());
    assert!(!begin_delete(&clones, id).expect("already gone"));

    for _ in 0..MAX_CLONES {
        f.create(&event).expect("clone");
    }
    assert!(matches!(
        f.create(&event),
        Err(CreateError::Session(Error::TooMany))
    ));
    assert_eq!(groups(&f.home).expect("groups").join(","), f.group);
    assert!(!group_is_gone(&f.home, &f.group));
    f.store.delete(&f.group).expect("delete");
    assert!(group_is_gone(&f.home, &f.group));
    assert!(f.create(&event).is_err());
    purge(&f.home, &f.group).expect("purge");
    assert!(groups(&f.home).expect("groups").is_empty());
}
