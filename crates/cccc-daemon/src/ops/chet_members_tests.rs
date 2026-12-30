use super::*;
use cccc_contracts::{ActorRuntime, AgentRuntimeSettings, Event, RuntimeMode};
use cccc_core::GroupStore;

struct Fixture {
    _temp: tempfile::TempDir,
    home: HomeLayout,
    group_id: String,
}

fn fixture() -> Fixture {
    let temp = tempfile::tempdir().expect("temporary home");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let group = GroupStore::new(home.clone())
        .and_then(|store| store.create("Chets", ""))
        .expect("group");
    Fixture {
        _temp: temp,
        home,
        group_id: group.group_id,
    }
}

impl Fixture {
    fn call(&self, op: &str, mut args: Value) -> OpResult {
        args["group_id"] = json!(self.group_id);
        let request = DaemonRequest {
            v: 1,
            op: op.into(),
            args: args.as_object().cloned().expect("arguments"),
        };
        crate::ops::resolve_operation(&request)
            .expect("operation")
            .execute(&self.home, &request)
    }

    fn chet(&self, name: &str) -> String {
        let settings = AgentRuntimeSettings {
            runtime: ActorRuntime::Antigravity,
            runtime_mode: RuntimeMode::Acp,
            command: vec!["/nonexistent/agy".into(), "--model".into(), "fast".into()],
            ..Default::default()
        };
        chets::create(&self.home, name, settings).expect("chet").id
    }

    fn group(&self) -> GroupDoc {
        GroupStore::new(self.home.clone())
            .and_then(|store| store.load(&self.group_id))
            .expect("group")
    }

    fn message(&self, by: &str, to: &str) -> Event {
        let data = json!({"to":[to],"text":"hello","message_mode":"send"});
        crate::ops::messaging::append(
            &self.home,
            &self.group_id,
            "chat.message",
            by,
            data.as_object().cloned().expect("message"),
        )
        .expect("message")
    }

    fn listed(&self) -> Value {
        self.call("actor_list", json!({"by":"user"})).expect("list")["actors"][0].clone()
    }
}

#[test]
fn a_chet_joins_with_its_settings_and_its_secrets_stay_out_of_the_group() {
    let f = fixture();
    let ops = f.chet("Ops");
    let scoped = f.home.for_chet(&ops);
    let private = [("SERVICE_KEY".to_owned(), "fixture-value".to_owned())].into();
    codex_voice_settings::replace_private_environment(&scoped, &private).expect("private");

    let added = f
        .call(
            "chet_member_add",
            json!({"by":"user","chet":ops,"title":"Ops"}),
        )
        .expect("add");
    assert_eq!(added["actor"]["id"], "ops");
    assert_eq!(
        added["files"][2],
        json!({"file":"MEMORY.md","state":"empty"})
    );
    let actor = &f.group().actors[0];
    assert_eq!(actor.runtime, ActorRuntime::Antigravity);
    assert_eq!(actor.runtime_mode, RuntimeMode::Acp);
    assert_eq!(actor.command[1..], ["--model", "fast"]);
    assert!(!json!(f.group()).to_string().contains("fixture-value"));
    assert!(!json!(added).to_string().contains("fixture-value"));
    assert_eq!(
        crate::ops::actor_secrets::values(&f.home, &f.group_id, "ops").expect("secrets"),
        private
    );
    assert_eq!(
        f.listed()["chet"],
        json!({"id":ops,"name":"Ops","waiting":false})
    );

    // Agents may manage members, but not put the user's Chet out of the Group.
    let error = f
        .call("actor_remove", json!({"by":"ops","actor_id":"ops"}))
        .expect_err("not the user");
    assert_eq!(error.code, "permission_denied");

    // The same Chet can join twice, each with a session of its own.
    let again = f
        .call(
            "chet_member_add",
            json!({"by":"user","chet":ops,"title":"Ops B"}),
        )
        .expect("again");
    assert_eq!(again["actor"]["id"], "ops-1");

    // Its copies go with the Chet; what the user set on the member stays.
    let mut own = private;
    own.insert("MINE".into(), "kept".into());
    crate::ops::actor_secrets::replace(&f.home, &f.group_id, "ops", own).expect("own");
    f.call("chet_members_release", json!({"by":"user","chet":ops}))
        .expect("release");
    let left = crate::ops::actor_secrets::values(&f.home, &f.group_id, "ops").expect("secrets");
    assert_eq!(left.into_keys().collect::<Vec<_>>(), ["MINE"]);
}

#[test]
fn only_the_user_brings_chets_in_and_none_is_called_chet() {
    let f = fixture();
    let ops = f.chet("Ops");
    for by in [json!("ops"), json!("system"), Value::Null] {
        let error = f
            .call("chet_member_add", json!({"by":by,"chet":ops,"title":"Ops"}))
            .expect_err("not the user");
        assert_eq!(error.code, "permission_denied");
    }
    for title in ["Chet", " chet ", "@CHET"] {
        let error = f
            .call(
                "chet_member_add",
                json!({"by":"user","chet":ops,"title":title}),
            )
            .expect_err("reserved");
        assert_eq!(error.code, "chet_name_reserved");
    }
    assert!(f.group().actors.is_empty());

    f.call(
        "chet_member_add",
        json!({"by":"user","chet":ops,"title":"Ops"}),
    )
    .expect("add");
    let error = f
        .call(
            "actor_update",
            json!({"by":"user","actor_id":"ops","patch":{"title":"chet"}}),
        )
        .expect_err("reserved");
    assert_eq!(error.code, "chet_name_reserved");
}

#[test]
fn a_long_run_without_a_person_waits_and_tells_the_user_once() {
    let f = fixture();
    let ops = f.chet("Ops");
    f.call(
        "chet_member_add",
        json!({"by":"user","chet":ops,"title":"Ops"}),
    )
    .expect("add");
    let group = f.group();
    let actor = &group.actors[0];
    for _ in 0..MAX_WITHOUT_A_PERSON {
        assert_eq!(
            hear(
                &f.home,
                &group,
                actor,
                &Event::new("chat.message", &f.group_id)
            ),
            Heard::Deliver
        );
    }
    // From here on nothing is offered to the Runtime, and nothing is claimed for it.
    for _ in 0..3 {
        let event = f.message("peer", "ops");
        let report = actor_delivery::dispatch(&f.home, &group, &event);
        assert_eq!(report.queued, 0);
        assert!(
            cccc_core::inbox::latest_delivery_receipt(&f.home, &group, "ops", &event.id)
                .expect("receipt")
                .is_none()
        );
    }
    assert_eq!(actor_delivery::dispatch_unread(&f.home, &group, "ops"), 0);
    assert_eq!(f.listed()["chet"]["waiting"], true);
    let ledger = GroupStore::new(f.home.clone())
        .and_then(|store| store.ledger_path(&f.group_id))
        .and_then(std::fs::read_to_string)
        .expect("ledger");
    assert_eq!(ledger.matches("chet_member_waiting").count(), 1);

    let resumed = |by: &str| f.call("chet_members_resume", json!({"by":by}));
    assert_eq!(
        resumed("peer").expect_err("not the user").code,
        "permission_denied"
    );
    assert_eq!(resumed("user").expect("resume")["resumed"], json!(["ops"]));
    assert_eq!(f.listed()["chet"]["waiting"], false);
}

#[test]
fn deleting_a_chet_stops_its_members_and_leaves_them_as_ordinary_ones() {
    let f = fixture();
    let (ops, other) = (f.chet("Ops"), f.chet("Other"));
    for (chet, title) in [(&ops, "Ops"), (&other, "Other")] {
        f.call(
            "chet_member_add",
            json!({"by":"user","chet":chet,"title":title}),
        )
        .expect("add");
    }
    let released = f
        .call("chet_members_release", json!({"by":"user","chet":ops}))
        .expect("release");
    assert_eq!(released["released"][0]["actor_id"], "ops");
    let group = f.group();
    assert!(!group.actors[0].enabled && group.actors[1].enabled);
    assert!(field(&f.home, &records(&f.home), &f.group_id, &group.actors[0]).is_none());
    assert!(field(&f.home, &records(&f.home), &f.group_id, &group.actors[1]).is_some());

    f.call("actor_remove", json!({"by":"user","actor_id":"other"}))
        .expect("remove");
    assert!(members::list(&f.home).expect("members").is_empty());
}

#[test]
fn a_colleague_lets_only_the_chet_they_write_to_go_on() {
    let f = fixture();
    let ops = f.chet("Ops");
    for title in ["Ops", "Ops B"] {
        f.call(
            "chet_member_add",
            json!({"by":"user","chet":ops,"title":title}),
        )
        .expect("add");
    }
    let group = f.group();
    let hold = || {
        for actor in &group.actors {
            while hear(
                &f.home,
                &group,
                actor,
                &Event::new("chat.message", &f.group_id),
            ) != Heard::Waiting
            {}
        }
    };
    let waiting = || {
        let waits = |actor| waits(&f.home, &f.group_id, actor);
        [waits(&group.actors[0]), waits(&group.actors[1])]
    };
    hold();
    actor_delivery::dispatch(&f.home, &group, &f.message("user:ethan", "ops"));
    assert_eq!(waiting(), [false, true]);
    hold();
    actor_delivery::dispatch(&f.home, &group, &f.message("user", "ops"));
    assert_eq!(waiting(), [false, false]);
}

#[test]
fn sharing_a_group_ends_the_sessions_that_know_the_users_memory() {
    let f = fixture();
    let ops = f.chet("Ops");
    std::fs::write(
        chets::folder(&f.home, &ops).join("MEMORY.md"),
        "The user lives in Lisbon.",
    )
    .expect("memory");
    f.call(
        "chet_member_add",
        json!({"by":"user","chet":ops,"title":"Ops","memory_when_shared":true}),
    )
    .expect("add");
    let knows = || {
        let group = f.group();
        members::instructions(&f.home, &group, &group.actors[0])
            .expect("a Chet")
            .contains("Lisbon")
    };
    assert!(knows());
    // A conversation from before, which a restart would continue.
    let saved = f
        .home
        .groups_dir()
        .join(&f.group_id)
        .join("state/runners/headless/ops.json");
    std::fs::create_dir_all(saved.parent().expect("folder")).expect("folder");
    std::fs::write(&saved, "{}").expect("saved");

    // A failed share attempt must leave the local Chet's memory and saved session untouched.
    let identity = f.home.root().join("group_bridge_identity_key.yaml");
    std::fs::write(&identity, "not: [valid").expect("corrupt identity");
    assert!(f.call("shared_group_share", json!({"by":"user"})).is_err());
    assert!(knows() && saved.exists());
    std::fs::remove_file(&identity).expect("remove corrupt identity");

    f.call("shared_group_share", json!({"by":"user"}))
        .expect("share");
    assert!(!knows() && !saved.exists());
}

#[test]
fn agent_message_deliver_counts_toward_chet_cap_and_blocks_without_claiming() {
    let f = fixture();
    let ops = f.chet("Ops");
    f.call(
        "chet_member_add",
        json!({"by":"user","chet":ops,"title":"Ops"}),
    )
    .expect("add");
    let group = f.group();
    let actor = &group.actors[0];
    // Fill 19 of the 20 non-human slots first.
    for _ in 0..(MAX_WITHOUT_A_PERSON - 1) {
        assert_eq!(
            hear(
                &f.home,
                &group,
                actor,
                &Event::new("chat.message", &f.group_id)
            ),
            Heard::Deliver
        );
    }
    let mail = |text: &str| {
        let data = json!({"to":["ops"],"text":text,"message_mode":"mail"});
        crate::ops::messaging::append(
            &f.home,
            &f.group_id,
            "chat.message",
            "peer",
            data.as_object().cloned().expect("mail"),
        )
        .expect("mail")
    };
    // The 20th non-human delivery via agent `message_deliver` consumes the final slot.
    let twentieth = mail("twenty");
    assert!(
        f.call(
            "message_deliver",
            json!({"by":"peer","source_event_id":twentieth.id,"actor_ids":["ops"]})
        )
        .is_ok()
    );
    // The 21st via agent `message_deliver` must pause the Chet before taking any durable claim.
    let twenty_first = mail("twenty-one");
    let blocked = f
        .call(
            "message_deliver",
            json!({"by":"peer","source_event_id":twenty_first.id,"actor_ids":["ops"]}),
        )
        .expect_err("21st agent deliver must be blocked");
    assert_eq!(blocked.code, "delivery_blocked");
    assert_eq!(
        blocked.details.get("reason"),
        Some(&json!("waiting_for_user"))
    );
    assert!(
        cccc_core::inbox::latest_delivery_receipt(&f.home, &group, "ops", &twenty_first.id)
            .expect("receipt")
            .is_none()
    );
    assert!(waits(&f.home, &f.group_id, actor));
}

#[test]
fn a_group_stays_unshared_when_its_chets_could_not_be_reset() {
    let f = fixture();
    let ops = f.chet("Ops");
    f.call(
        "chet_member_add",
        json!({"by":"user","chet":ops,"title":"Ops"}),
    )
    .expect("add");
    let records = f.home.root().join("state/chets/members.json");
    let kept = std::fs::read(&records).expect("records");
    std::fs::write(&records, "broken").expect("break");
    let share = || f.call("shared_group_share", json!({"by":"user"}));
    let shared = || {
        cccc_core::shared_group::SharedGroupStore::for_local(&f.home, &f.group_id)
            .expect("store")
            .is_some()
    };
    assert!(share().is_err() && !shared());
    std::fs::write(&records, kept).expect("repair");
    share().expect("share");
    assert!(shared());
}
