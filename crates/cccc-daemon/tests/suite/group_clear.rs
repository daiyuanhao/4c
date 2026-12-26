//! Clearing a Group empties it without changing what points at it.
use cccc_contracts::{Actor, ActorRuntime, DaemonRequest, DaemonResponse, Event};
use cccc_core::{GroupStore, HomeLayout, group_prompts, im_state, ledger, ledger_archive};
use serde_json::{Value, json};

fn call(home: &HomeLayout, op: &str, args: Value) -> DaemonResponse {
    cccc_daemon::handle_request(
        home,
        &DaemonRequest {
            v: 1,
            op: op.into(),
            args: args.as_object().expect("args").clone(),
        },
    )
}

#[test]
fn a_cleared_group_keeps_its_identity_and_settings_but_no_data() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let store = GroupStore::new(home.clone()).expect("store");
    let mut group = store.create("project", "topic").expect("group");
    let group_id = group.group_id.clone();
    let dir = store.group_dir(&group_id).expect("dir");
    let mut lead = Actor::new("lead");
    lead.runtime = ActorRuntime::WebModel;
    lead.avatar_asset_path = "state/blobs/avatar.png".into();
    group.actors.push(lead);
    group.automation.insert("rules".into(), json!([{"id":"r"}]));
    group.extra.insert("features".into(), json!({"x":true}));
    group
        .extra
        .insert("runtime_states".into(), json!({"lead":{}}));
    store.save(&group).expect("save");
    let group = store.load(&group_id).expect("saved");
    std::fs::write(dir.join("state/blobs/avatar.png"), "avatar").expect("avatar");
    std::fs::write(dir.join("state/blobs/chat.png"), "attachment").expect("attachment");
    std::fs::write(dir.join("state/im_weixin_credentials.json"), "{}").expect("weixin");
    std::fs::write(dir.join("state/im_bridge.log"), "log").expect("log");
    group_prompts::write_help(&store, &group_id, "guidance").expect("help");
    im_state::update(&store, &group_id, |value| {
        *value = json!({"config":{"platform":"weixin"},"enabled":true,
            "authorized":[{"chat_id":"c"}],"subscribers":[{"chat_id":"c"}]});
        Ok(())
    })
    .expect("im");
    let im_before = im_state::load(&store, &group_id).expect("im");
    let browser = home
        .root()
        .join("state/presentation_browser")
        .join(&group_id);
    std::fs::create_dir_all(&browser).expect("browser");
    let created = call(
        &home,
        "context_sync",
        json!({"group_id":group_id,"by":"user","ops":[{"op":"task.create","title":"old"}]}),
    );
    assert!(created.ok, "{:?}", created.error);
    let path = store.ledger_path(&group_id).expect("ledger");
    ledger::append(&path, &Event::new("chat.message", &group_id)).expect("message");
    ledger_archive::compact(&home, &group_id, "test").expect("rotate");
    ledger::append(&path, &Event::new("chat.message", &group_id)).expect("message");
    let (mut follower, _) = ledger::LedgerFollower::at_end(&path).expect("follower");

    let refused = call(
        &home,
        "group_clear",
        json!({"group_id":group_id,"by":"user","confirm":"other"}),
    );
    assert_eq!(refused.error.expect("refused").code, "confirm_required");
    let cleared = call(
        &home,
        "group_clear",
        json!({"group_id":group_id,"by":"user","confirm":group_id}),
    );
    assert!(cleared.ok, "{:?}", cleared.error);
    assert_eq!(cleared.result["group_id"], json!(group_id));
    assert_eq!(cleared.result["cleanup_error"], Value::Null);

    let after = store.load(&group_id).expect("group");
    assert_eq!(after.generation, group.generation, "Connect checks this");
    assert_eq!(after.actors, group.actors);
    assert_eq!(after.automation["rules"], json!([{"id":"r"}]));
    assert_eq!(after.extra["features"], json!({"x":true}));
    assert!(!after.extra.contains_key("runtime_states"));
    assert_eq!(im_state::load(&store, &group_id).expect("im"), im_before);
    assert_eq!(
        group_prompts::read_help(&store, &group_id)
            .expect("help")
            .content
            .as_deref(),
        Some("guidance")
    );
    for (file, kept) in [
        ("state/blobs/avatar.png", true),
        ("state/im_weixin_credentials.json", true),
        ("state/blobs/chat.png", false),
        ("state/im_bridge.log", false),
        ("state/ledger/segments", false),
    ] {
        assert_eq!(dir.join(file).exists(), kept, "{file}");
    }
    assert!(!browser.exists());
    let tasks = call(&home, "task_list", json!({"group_id":group_id}));
    assert_eq!(tasks.result["tasks"], json!([]));

    // An open page keeps following the emptied ledger.
    let mut events = follower.poll(&path).expect("poll");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].kind, "group.create");
    assert_eq!(events[0].data["cleared"], true);
    ledger::append(&path, &Event::new("chat.message", &group_id)).expect("message");
    events = follower.poll(&path).expect("poll");
    assert_eq!(events.len(), 1);
    let hidden = std::fs::read_dir(home.groups_dir())
        .expect("groups")
        .filter(|entry| {
            let name = entry.as_ref().expect("entry").file_name();
            name.to_string_lossy().starts_with('.')
        })
        .count();
    assert_eq!(hidden, 0, "no old data is left behind");
}
