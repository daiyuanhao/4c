use super::*;
use crate::chet_sessions::{Update, change, create};
use uuid::Uuid;

fn choose(home: &HomeLayout, id: Uuid, runtime: Option<AgentRuntimeSettings>) {
    let next = Update {
        runtime: Some(runtime),
        ..Update::default()
    };
    change(home, Some(id), next).expect("choose");
}

#[test]
fn a_session_runs_its_own_runtime_and_nothing_else_changes() {
    let temp = tempfile::tempdir().expect("temp");
    let first = HomeLayout::from_path(temp.path()).expect("home");
    first.initialize().expect("initialize");
    crate::chets::create(&first, "Ops", Default::default()).expect("Chet");

    for home in [first.clone(), first.for_chet("ops")] {
        let codex = plain(ActorRuntime::Codex);
        settings::save(&home, &codex).expect("save");
        let keys = BTreeMap::from([("OPENAI_API_KEY".to_owned(), "k".to_owned())]);
        settings::replace_private_environment(&home, &keys).expect("environment");
        let [own, other] = [Uuid::new_v4(), Uuid::new_v4()];
        for id in [own, other] {
            create(&home, id, "", None).expect("session");
        }
        let runs = |home: &HomeLayout| {
            let saved = settings::load(home).expect("load");
            let environment = settings::private_environment(home).expect("environment");
            (saved.runtime, environment)
        };
        let scoped = home.for_session(own);

        choose(&home, own, Some(plain(ActorRuntime::Claude)));
        assert_eq!(runs(&scoped), (ActorRuntime::Claude, BTreeMap::new()));
        for unchanged in [home.clone(), home.for_session(other)] {
            assert_eq!(runs(&unchanged), (ActorRuntime::Codex, keys.clone()));
        }
        // The keys were entered for this Runtime.
        choose(&home, own, Some(codex));
        assert_eq!(runs(&scoped), (ActorRuntime::Codex, keys.clone()));
        choose(&home, own, None);
        settings::save(&home, &plain(ActorRuntime::Claude)).expect("save");
        assert_eq!(runs(&scoped).0, ActorRuntime::Claude);
    }
}

#[test]
fn only_an_installed_supported_runtime_can_be_chosen() {
    let temp = tempfile::tempdir().expect("temp");
    let home = HomeLayout::from_path(temp.path()).expect("home");
    home.initialize().expect("initialize");
    let nothing = temp.path().join("nothing").display().to_string();
    let check = |choice: &AgentRuntimeSettings| check_in_path(&home, choice, Some(&nothing));

    assert!(matches!(
        check(&plain(ActorRuntime::Claude)),
        Err(Refused::NotInstalled)
    ));
    assert!(matches!(
        check(&plain(ActorRuntime::Cursor)),
        Err(Refused::Invalid(_))
    ));
    let missing = AgentRuntimeSettings {
        profile_id: "gone".into(),
        ..Default::default()
    };
    assert!(matches!(check(&missing), Err(Refused::ProfileMissing)));
}
