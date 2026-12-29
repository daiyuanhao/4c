#![cfg(unix)]

// Included by the crate-level integration test harness.

use cccc_contracts::{ActorRuntime, DaemonError, DaemonRequest, DaemonResponse};
use cccc_core::actors::CHET_SERVICE_PRINCIPAL;
use cccc_core::{GroupStore, HomeLayout, voice_notifications};
use serde_json::{Map, Value, json};

struct Fixture {
    _temp: tempfile::TempDir,
    home: HomeLayout,
    group_id: String,
    origin: String,
}

impl Fixture {
    fn new() -> Self {
        let temp = tempfile::tempdir().expect("home");
        let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
        let created = call(&home, "group_create", json!({"title": "Chet obligations"}));
        let group_id = created.result["group"]["group_id"]
            .as_str()
            .expect("group id")
            .to_owned();
        let origin = "c".repeat(32);
        voice_notifications::register_origin(
            &home,
            &origin,
            "analyst",
            "thread",
            ActorRuntime::Codex,
        )
        .expect("origin");
        let fixture = Self {
            _temp: temp,
            home,
            group_id,
            origin,
        };
        fixture.ok(
            "actor_add",
            json!({"actor_id": "peer", "runtime": "custom", "by": "user"}),
        );
        fixture
    }

    fn ok(&self, op: &str, args: Value) -> Map<String, Value> {
        let mut args = args.as_object().cloned().expect("args");
        args.insert("group_id".into(), json!(self.group_id));
        call(&self.home, op, Value::Object(args)).result
    }

    fn send(&self, args: Value) -> String {
        self.ok("send", args)["event"]["id"]
            .as_str()
            .expect("id")
            .to_owned()
    }

    fn fail(&self, op: &str, args: Value) -> DaemonError {
        let mut args = args.as_object().cloned().expect("args");
        args.insert("group_id".into(), json!(self.group_id));
        let response = cccc_daemon::handle_request(
            &self.home,
            &DaemonRequest {
                v: 1,
                op: op.into(),
                args,
            },
        );
        assert!(!response.ok, "{op} should fail: {:?}", response.result);
        response.error.expect("error")
    }

    fn status(&self, event_id: &str) -> Value {
        self.ok("ledger_statuses", json!({"event_ids": [event_id]}))["statuses"][event_id].clone()
    }
}

#[test]
fn the_user_answers_chets_question_in_place_only_while_its_group_is_current() {
    let fixture = Fixture::new();
    let ask = || {
        fixture.send(json!({
            "by": "user", "to": ["user"], "message_mode": "request_reply",
            "text": "The release notes are ready.", "_voice_origin": fixture.origin,
            "question": {"v": 1, "prompt": "Publish them today?",
                         "options": [{"label": "Publish today"}, {"label": "Wait for review"}]}
        }))
    };
    let asked = ask();
    assert_eq!(
        fixture.status(&asked)["user_request"]["requester"],
        "available"
    );
    let answered = fixture.ok(
        "reply_request_answer",
        json!({"source_event_id": asked, "by": "user", "client_id": "chet-a",
               "answer": {"v": 1, "option_id": "A"}}),
    );
    assert_eq!(
        answered["event"]["data"]["to"],
        json!([CHET_SERVICE_PRINCIPAL])
    );
    assert_eq!(answered["event"]["data"]["reply_to"], json!(asked));
    assert_eq!(
        fixture.status(&asked)["obligation_status"]["user"]["replied"],
        true
    );

    // A copy or a re-created Group keeps the event, not the identity behind it.
    let earlier = ask();
    let groups = GroupStore::new(fixture.home.clone()).expect("groups");
    let mut group = groups.load(&fixture.group_id).expect("group");
    group.generation = "recreated".into();
    groups.save(&group).expect("new generation");
    assert_eq!(
        fixture.status(&earlier)["user_request"]["requester"],
        "unknown"
    );
    let refused = fixture.fail(
        "reply_request_answer",
        json!({"source_event_id": earlier, "by": "user", "client_id": "chet-b",
               "answer": {"v": 1, "option_id": "A"}}),
    );
    assert_eq!(refused.code, "requester_unknown");
}

#[test]
fn chet_and_local_members_exchange_local_only_messages_in_a_shared_group() {
    use cccc_core::shared_group::{SharedGroupStore, import::export};

    let fixture = Fixture::new();
    // 转为共享工作组，并模拟已有一位远端成员 bob 及其远端组员 bob-peer。
    SharedGroupStore::share(&fixture.home, &fixture.group_id, "owner").expect("share");
    let shared = SharedGroupStore::for_local(&fixture.home, &fixture.group_id)
        .expect("shared store")
        .expect("shared");
    let wire_group_id = shared.roster().expect("roster").group_id;

    let groups = GroupStore::new(fixture.home.clone()).expect("groups");
    let mut group = groups.load(&fixture.group_id).expect("group");
    {
        let sg = group
            .extra
            .get_mut(cccc_core::shared_group::store::SHARED_GROUP_KEY)
            .and_then(Value::as_object_mut)
            .expect("shared_group metadata");
        sg.insert(
            "people".into(),
            json!([
                {"handle": "owner", "name": "Owner", "owner": true, "removed": false},
                {"handle": "bob", "name": "Bob", "owner": false, "removed": false}
            ]),
        );
        sg.insert(
            "agents".into(),
            json!([
                {"id": "bob-peer", "handle": "bob", "title": "Bob Peer", "enabled": true, "foreman": false}
            ]),
        );
    }
    groups.save(&group).expect("save shared remote peer");

    // 1) 普通共享消息上签名链（seq 1）。
    let shared_msg = fixture.ok(
        "send",
        json!({"by": "user", "to": ["peer"], "message_mode": "send", "text": "shared hello"}),
    );
    let shared_event_id = shared_msg["event"]["id"].as_str().expect("id").to_owned();
    let seq_before = shared.state().expect("state").head("owner").seq;
    assert!(seq_before >= 1);

    // 2) Chet 给本机组员 send / tracked_send 成功，且无 sg、带 local_only=true、不推进签名链 seq。
    let chet_sent = fixture.ok(
        "send",
        json!({
            "by": "user", "to": ["peer"], "message_mode": "send",
            "text": "chet local send", "_voice_origin": fixture.origin
        }),
    );
    let chet_event_id = chet_sent["event"]["id"].as_str().expect("id").to_owned();
    assert_eq!(chet_sent["event"]["by"], CHET_SERVICE_PRINCIPAL);
    assert_eq!(chet_sent["event"]["data"]["local_only"], true);
    assert!(chet_sent["event"]["data"].get("sg").is_none());

    let chet_tracked = fixture.ok(
        "tracked_send",
        json!({
            "by": "user", "to": ["peer"], "title": "Local task from Chet",
            "text": "please handle locally", "_voice_origin": fixture.origin
        }),
    );
    assert_eq!(chet_tracked["message_sent"], true);
    assert_eq!(chet_tracked["task_created"], true);
    assert_eq!(chet_tracked["event"]["by"], CHET_SERVICE_PRINCIPAL);
    assert_eq!(chet_tracked["event"]["data"]["local_only"], true);
    assert!(chet_tracked["event"]["data"].get("sg").is_none());

    // 3) 本机组员 @chet、回复 Chet 本机消息、本机 user @chet 均落本机；Chet 回复共享消息与本机消息均成功。
    let peer_to_chet = fixture.ok(
        "send",
        json!({"by": "peer", "to": ["@chet"], "message_mode": "send", "text": "ping chet"}),
    );
    let peer_to_chet_id = peer_to_chet["event"]["id"].as_str().expect("id").to_owned();
    assert_eq!(
        peer_to_chet["event"]["data"]["to"],
        json!([CHET_SERVICE_PRINCIPAL])
    );
    assert_eq!(peer_to_chet["event"]["data"]["local_only"], true);
    assert!(peer_to_chet["event"]["data"].get("sg").is_none());

    let user_to_chet = fixture.ok(
        "send",
        json!({"by": "user", "to": ["@chet"], "message_mode": "send", "text": "user ping chet"}),
    );
    assert_eq!(user_to_chet["event"]["data"]["local_only"], true);
    assert!(user_to_chet["event"]["data"].get("sg").is_none());

    let peer_reply_chet = fixture.ok(
        "reply",
        json!({"by": "peer", "reply_to": chet_event_id, "text": "got it chet"}),
    );
    assert_eq!(
        peer_reply_chet["event"]["data"]["to"],
        json!([CHET_SERVICE_PRINCIPAL])
    );
    assert_eq!(peer_reply_chet["event"]["data"]["local_only"], true);
    assert!(peer_reply_chet["event"]["data"].get("sg").is_none());

    let chet_reply_shared = fixture.ok(
        "reply",
        json!({
            "by": "user", "reply_to": shared_event_id, "to": ["peer"],
            "text": "chet reply on shared msg", "_voice_origin": fixture.origin
        }),
    );
    assert_eq!(chet_reply_shared["event"]["data"]["local_only"], true);
    assert!(chet_reply_shared["event"]["data"].get("sg").is_none());

    let chet_reply_local = fixture.ok(
        "reply",
        json!({
            "by": "user", "reply_to": peer_to_chet_id,
            "text": "chet reply to peer", "_voice_origin": fixture.origin
        }),
    );
    assert_eq!(chet_reply_local["event"]["data"]["to"], json!(["peer"]));
    assert_eq!(chet_reply_local["event"]["data"]["local_only"], true);
    assert!(chet_reply_local["event"]["data"].get("sg").is_none());

    // 本机 Chet 往来完全不推进共享链 seq。
    assert_eq!(shared.state().expect("state").head("owner").seq, seq_before);

    // 4) 之后再发一条普通共享消息，签名链 seq 连续递增，export 绝不包含任何 Chet/local_only 消息。
    fixture.ok(
        "send",
        json!({"by": "user", "to": ["peer"], "message_mode": "send", "text": "shared after chet"}),
    );
    let seq_after = shared.state().expect("state").head("owner").seq;
    assert_eq!(seq_after, seq_before + 1);
    let exported = export(&fixture.home, &wire_group_id, "owner", 1, 100).expect("export");
    assert_eq!(exported.len() as u64, seq_after);
    assert!(exported.iter().all(|ev| ev.by != CHET_SERVICE_PRINCIPAL));
    assert!(
        exported
            .iter()
            .all(|ev| ev.data.get("local_only").is_none())
    );

    // 5) Chet 读取共享组历史仍可用，能看到共享链消息和本机 Chet 消息。
    let history = fixture.ok("message_history", json!({"actor_id": "user", "limit": 20}));
    let texts: Vec<&str> = history["messages"]
        .as_array()
        .expect("messages")
        .iter()
        .filter_map(|m| m["data"]["text"].as_str())
        .collect();
    assert!(texts.contains(&"shared hello"));
    assert!(texts.contains(&"chet local send"));
    assert!(texts.contains(&"ping chet"));

    // 6) 本机组员收件箱（mail）可读到 Chet 本机邮件，且 Chet 发给远端/含远端选择器均被拒绝、tracked_send 不留孤儿任务。
    fixture.ok(
        "send",
        json!({
            "by": "user", "to": ["peer"], "message_mode": "mail",
            "text": "chet local mail", "_voice_origin": fixture.origin
        }),
    );
    let inbox = fixture.ok("inbox_read", json!({"actor_id": "peer", "limit": 10}));
    let mail_texts: Vec<&str> = inbox["messages"]
        .as_array()
        .expect("mail messages")
        .iter()
        .filter_map(|m| m["data"]["text"].as_str())
        .collect();
    assert!(mail_texts.contains(&"chet local mail"));

    let task_count = || {
        cccc_core::context::ContextStore::new(fixture.home.clone())
            .expect("context store")
            .load(&fixture.group_id)
            .expect("context doc")
            .tasks
            .len()
    };
    let tasks_before = task_count();
    for bad_to in [
        json!(["user:bob"]),
        json!(["bob-peer"]),
        json!(["@all"]),
        json!(["@peers"]),
    ] {
        let err = fixture.fail(
            "send",
            json!({
                "by": "user", "to": bad_to, "message_mode": "send",
                "text": "should fail", "_voice_origin": fixture.origin
            }),
        );
        assert_eq!(err.code, "invalid_recipient");

        let tracked_err = fixture.fail(
            "tracked_send",
            json!({
                "by": "user", "to": bad_to, "title": "Must not remain",
                "text": "should fail before task create", "_voice_origin": fixture.origin
            }),
        );
        assert_eq!(tracked_err.code, "invalid_recipient");
    }
    assert_eq!(
        task_count(),
        tasks_before,
        "failed tracked_send must not leave orphan tasks"
    );

    // 7) 禁止外部伪造 local_only，禁止普通共享消息回复 local_only 的本机 Chet 消息。
    let forged = fixture.fail(
        "send",
        json!({
            "by": "user", "to": ["peer"], "message_mode": "send",
            "text": "forged", "local_only": true
        }),
    );
    assert!(matches!(
        forged.code.as_str(),
        "unknown_arguments" | "invalid_args"
    ));

    let cross_reply = fixture.fail(
        "reply",
        json!({
            "by": "user", "reply_to": chet_event_id, "to": ["peer"],
            "text": "must not quote local chet onto shared chain"
        }),
    );
    assert_eq!(cross_reply.code, "permission_denied");
}

fn call(home: &HomeLayout, op: &str, args: Value) -> DaemonResponse {
    let response = cccc_daemon::handle_request(
        home,
        &DaemonRequest {
            v: 1,
            op: op.into(),
            args: args.as_object().cloned().unwrap_or_else(Map::new),
        },
    );
    assert!(response.ok, "{op}: {:?}", response.error);
    response
}
