//! A task that waits for the user stops waiting once the user writes about it.
use cccc_contracts::{Actor, ActorRuntime, DaemonRequest, DaemonResponse};
use cccc_core::{GroupStore, HomeLayout};
use serde_json::{Value, json};

fn call(home: &HomeLayout, op: &str, args: Value) -> DaemonResponse {
    let response = cccc_daemon::handle_request(
        home,
        &DaemonRequest {
            v: 1,
            op: op.into(),
            args: args.as_object().expect("args").clone(),
        },
    );
    assert!(response.ok, "{op}: {:?}", response.error);
    response
}

#[test]
fn only_the_users_word_on_a_task_ends_its_wait() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let store = GroupStore::new(home.clone()).expect("store");
    let mut group = store.create("tasks", "").expect("group");
    let mut lead = Actor::new("lead");
    lead.runtime = ActorRuntime::WebModel;
    group.actors.push(lead);
    store.save(&group).expect("save");
    let group_id = group.group_id;
    let create = |title: &str, waiting_on: &str| json!({"op":"task.create","title":title,"status":"active","waiting_on":waiting_on});
    call(
        &home,
        "context_sync",
        json!({"group_id":group_id,"by":"user","ops":[
            create("named", "user"), create("asked", "user"),
            create("untouched", "user"), create("outside", "external"),
        ]}),
    );
    let waits = || {
        ["T001", "T002", "T003", "T004"].map(|id| {
            call(
                &home,
                "task_list",
                json!({"group_id":group_id,"task_id":id}),
            )
            .result["task"]["waiting_on"]
                .as_str()
                .expect("waiting_on")
                .to_owned()
        })
    };

    let question = call(
        &home,
        "send",
        json!({"group_id":group_id,"by":"lead","to":["user"],"message_mode":"send",
            "text":"Keep T001 too?","refs":[{"kind":"task_ref","task_id":"T002"}]}),
    )
    .result["event"]["id"]
        .clone();
    assert_eq!(waits(), ["user", "user", "user", "external"]);

    call(
        &home,
        "send",
        json!({"group_id":group_id,"by":"user","to":["lead"],"message_mode":"send",
            "text":"\u{5173}\u{4e8e} T001\u{ff1a}keep it, like T004"}),
    );
    assert_eq!(waits(), ["none", "user", "user", "external"]);

    call(
        &home,
        "reply",
        json!({"group_id":group_id,"by":"user","to":["lead"],"reply_to":question,"text":"yes"}),
    );
    assert_eq!(waits(), ["none", "none", "user", "external"]);
}
