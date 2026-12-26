//! A gateway outside CCCC names the person it speaks for.
use cccc_contracts::{Actor, ActorRuntime, DaemonRequest, DaemonResponse};
use cccc_core::{GroupStore, HomeLayout, group_scope, scope};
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

fn data(response: DaemonResponse) -> Value {
    assert!(response.ok, "{:?}", response.error);
    response.result["event"]["data"].clone()
}

fn with(mut args: Value, extra: &Value) -> Value {
    args.as_object_mut()
        .expect("args")
        .extend(extra.as_object().expect("extra").clone());
    args
}

/// A Group with one web-model member, which needs no process, and a project.
fn fixture() -> (tempfile::TempDir, HomeLayout, String) {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let store = GroupStore::new(home.clone()).expect("store");
    let mut group = store.create("gateway", "").expect("group");
    let mut lead = Actor::new("lead");
    lead.runtime = ActorRuntime::WebModel;
    group.actors.push(lead);
    store.save(&group).expect("save");
    let project = temp.path().join("project");
    std::fs::create_dir(&project).expect("project");
    std::fs::write(project.join("note.txt"), "note").expect("file");
    group_scope::attach(
        &store,
        &group.group_id,
        scope::detect(&project).expect("scope"),
    )
    .expect("attach");
    (temp, home, group.group_id)
}

fn source() -> Value {
    json!({
        "source_platform":"dingtalk", "source_user_id":"open-1",
        "source_user_name":"水榜", "source_message_id":"m-1"
    })
}

#[test]
fn send_reply_and_files_keep_the_sender_a_gateway_names() {
    let (_temp, home, group_id) = fixture();
    let ping = call(&home, "ping", json!({}));
    assert_eq!(ping.result["capabilities"]["message_source_metadata"], true);
    let sent = call(
        &home,
        "send",
        with(
            json!({"group_id":group_id,"by":"dingtalk-bridge-7","to":["lead"],
                "text":"hello","message_mode":"send"}),
            &source(),
        ),
    );
    let parent = sent.result["event"]["id"].clone();
    let stored = data(sent);
    let reply = call(
        &home,
        "reply",
        with(
            json!({"group_id":group_id,"by":"dingtalk-bridge-7","to":["lead"],
                "reply_to":parent,"text":"more","transport":"im","im_platform":"dingtalk",
                "im_chat_id":"c","im_thread_id":"t"}),
            &source(),
        ),
    );
    let reply = data(reply);
    let files = call(
        &home,
        "send_files",
        with(
            json!({"group_id":group_id,"by":"system","to":["lead"],"paths":["note.txt"],
                "message_mode":"send","reply_to":parent,"quote_text":"hello"}),
            &source(),
        ),
    );
    assert_eq!(files.result["event"]["by"], "system");
    let files = data(files);
    for (key, value) in source().as_object().expect("source") {
        for data in [&stored, &reply, &files] {
            assert_eq!(&data[key], value, "{key}");
        }
    }
    for key in ["transport", "im_platform", "im_chat_id", "im_thread_id"] {
        assert!(reply.get(key).is_none(), "{key} would stop IM delivery");
    }
    assert_eq!(files["reply_to"], parent);
    assert_eq!(files["quote_text"], "hello");
}

#[test]
fn a_member_reply_does_not_pass_as_the_sender_it_answers() {
    let (_temp, home, group_id) = fixture();
    let parent = call(
        &home,
        "send",
        json!({"group_id":group_id,"by":"user","to":["lead"],"text":"hi","message_mode":"send"}),
    )
    .result["event"]["id"]
        .clone();
    let reply = data(call(
        &home,
        "reply",
        with(
            json!({"group_id":group_id,"by":"lead","to":["user"],"reply_to":parent,"text":"ok"}),
            &source(),
        ),
    ));
    for key in source().as_object().expect("source").keys() {
        assert!(reply.get(key).is_none(), "{key}");
    }
}

#[test]
fn source_labels_are_one_line_and_cannot_claim_a_cccc_platform() {
    let (_temp, home, group_id) = fixture();
    let send = |extra: Value| {
        call(
            &home,
            "send",
            with(
                json!({"group_id":group_id,"by":"system","to":["lead"],"text":"hi",
                    "message_mode":"send"}),
                &extra,
            ),
        )
    };
    let cleaned = data(send(json!({
        "source_platform":" ding\ntalk ", "source_user_name":"水\r\n榜\u{202e}", "source_user_id":"  "
    })));
    assert_eq!(cleaned["source_platform"], "ding talk");
    assert_eq!(cleaned["source_user_name"], "水 榜");
    assert!(cleaned.get("source_user_id").is_none());

    let claimed = data(send(
        json!({"source_platform":"cccc_connect","source_user_name":"Remote"}),
    ));
    assert!(claimed.get("source_platform").is_none());
    assert!(claimed.get("source_user_name").is_none());

    let refused = send(json!({"source_user_name":{"name":"x"}}));
    assert_eq!(refused.error.expect("error").code, "invalid_args");
}

#[test]
fn a_file_reply_to_a_missing_participant_stores_nothing() {
    let (_temp, home, group_id) = fixture();
    let parent = call(
        &home,
        "send",
        json!({"group_id":group_id,"by":"gone","to":["lead"],"text":"hi","message_mode":"send"}),
    )
    .result["event"]["id"]
        .clone();
    let refused = call(
        &home,
        "send_files",
        json!({"group_id":group_id,"by":"system","to":["gone"],"paths":["note.txt"],
            "message_mode":"send","reply_to":parent}),
    );
    assert_eq!(refused.error.expect("error").code, "invalid_recipient");
    let blobs = GroupStore::new(home)
        .expect("store")
        .group_dir(&group_id)
        .expect("dir")
        .join("state/blobs");
    let stored = std::fs::read_dir(blobs).map_or(0, |dir| dir.count());
    assert_eq!(stored, 0, "a refused send keeps no file");
}
