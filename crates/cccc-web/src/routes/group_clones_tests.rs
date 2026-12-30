use crate::{WebMode, app_with_mode};
use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode, header},
};
use cccc_contracts::{Actor, ActorRole, ActorRuntime, Event};
use cccc_core::{GroupStore, HomeLayout, access_tokens::AccessTokenStore, chet_sessions};
use serde_json::{Value, json};
use tower::ServiceExt;
use uuid::Uuid;

struct Fixture {
    _temp: tempfile::TempDir,
    home: HomeLayout,
    router: Router,
    admin: String,
    reader: String,
    group: String,
    event: String,
}

fn fixture() -> Fixture {
    let temp = tempfile::tempdir().expect("temp");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    let store = GroupStore::new(home.clone()).expect("store");
    let group = store.create("Project", "").expect("group").group_id;
    let folder = temp.path().join("project");
    std::fs::create_dir(&folder).expect("folder");
    let scope = cccc_core::scope::detect(&folder).expect("scope");
    cccc_core::group_scope::attach(&store, &group, scope).expect("attach");
    store
        .mutate(&group, |document| {
            let mut lead = Actor::new("lead");
            lead.title = "Lead".into();
            lead.runtime = ActorRuntime::Codex;
            lead.role = Some(ActorRole::Foreman);
            document.actors = vec![lead];
            Ok(())
        })
        .expect("member");
    let mut event = Event::new("chat.message", &group);
    event.by = "lead".into();
    event.data = json!({"text":"the plan","to":["user"]})
        .as_object()
        .expect("data")
        .clone();
    cccc_core::ledger::append(&store.ledger_path(&group).expect("ledger"), &event).expect("append");
    let tokens = AccessTokenStore::new(home.clone()).expect("tokens");
    let token = |name: &str, groups, admin| {
        tokens
            .create(name, groups, admin, None)
            .expect("token")
            .token
    };
    Fixture {
        admin: token("admin", vec![], true),
        reader: token("reader", vec![group.clone()], false),
        router: app_with_mode(home.clone(), WebMode::Normal),
        _temp: temp,
        home,
        group,
        event: event.id,
    }
}

impl Fixture {
    async fn call_as(
        &self,
        token: &str,
        method: &str,
        path: &str,
        body: Value,
    ) -> (StatusCode, Value) {
        let body = if body.is_null() {
            Body::empty()
        } else {
            Body::from(body.to_string())
        };
        let request = Request::builder()
            .method(method)
            .uri(path)
            .header(header::AUTHORIZATION, format!("Bearer {token}"))
            .header(header::CONTENT_TYPE, "application/json")
            .body(body)
            .expect("request");
        let response = self.router.clone().oneshot(request).await.expect("answer");
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("body");
        (status, serde_json::from_slice(&bytes).unwrap_or_default())
    }

    async fn call(&self, method: &str, path: &str, body: Value) -> (StatusCode, Value) {
        self.call_as(&self.admin, method, path, body).await
    }

    fn base(&self) -> String {
        format!("/api/v1/groups/{}/clones", self.group)
    }

    async fn create(&self) -> Uuid {
        let id = Uuid::new_v4();
        let body = json!({"id":id,"source_event_id":self.event});
        let (status, body) = self.call("POST", &self.base(), body).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        id
    }

    fn directory(&self) -> std::path::PathBuf {
        self.home
            .root()
            .join("state/group_clones")
            .join(&self.group)
    }
}

#[tokio::test]
async fn a_clone_is_made_talked_to_and_deleted_without_the_group_noticing() {
    let f = fixture();
    let mut daemons = super::super::remote_maintenance_test_daemon::TestDaemons::new();
    let daemon = daemons.spawn(f.home.clone());
    let client = cccc_client::DaemonClient::new(f.home.clone());
    daemons.started(&client).await;
    let ledger = GroupStore::new(f.home.clone())
        .and_then(|store| store.ledger_path(&f.group))
        .expect("ledger");
    let before = std::fs::read(&ledger).expect("ledger");
    let base = f.base();

    let id = f.create().await;
    let own = format!("{base}/{id}");
    let (_, body) = f.call("GET", &own, Value::Null).await;
    let clone = &body["result"]["clone"];
    assert_eq!(clone["source"]["actor_title"], "Lead");
    assert_eq!(clone["source"]["available"], true);
    assert_eq!(clone["has_user_turns"], false);
    assert!(clone["status"]["generation"].is_null(), "{clone}");
    assert_eq!(body["result"]["context"][0]["text"], "the plan");
    for path in ["chet/history", "chet/status", "codex_voice/calls/active"] {
        let (status, body) = f.call("GET", &format!("{own}/{path}"), Value::Null).await;
        assert_eq!(status, StatusCode::OK, "{path}: {body}");
    }
    let settings = format!("{own}/codex_voice/analyst-settings");
    let (status, _) = f.call("GET", &settings, Value::Null).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let change = json!({"title":"Plan B","model":{"model":"some-model","effort":"high"}});
    let (status, body) = f.call("PATCH", &own, change).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["result"]["clone"]["title"], "Plan B");
    assert_eq!(body["result"]["clone"]["model"]["model"], "some-model");
    // It is no session of a Chet.
    let (_, body) = f.call("GET", "/api/v1/chet/sessions", Value::Null).await;
    assert_eq!(body["result"]["sessions"].as_array().map(Vec::len), Some(1));

    // Without its member it can only be read and deleted.
    GroupStore::new(f.home.clone())
        .expect("store")
        .mutate(&f.group, |document| {
            document.actors.clear();
            Ok(())
        })
        .expect("remove the member");
    let (_, body) = f.call("GET", &base, Value::Null).await;
    assert_eq!(body["result"]["clones"][0]["source"]["available"], false);
    let input = json!({"id":Uuid::new_v4(),"request":{"text":"hello"}});
    let (status, body) = f.call("POST", &format!("{own}/chet/inputs"), input).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "group_clone_source_gone");

    for _ in 0..2 {
        let (status, body) = f.call("DELETE", &own, Value::Null).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["result"]["deleted"], true);
    }
    let (status, body) = f.call("GET", &own, Value::Null).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"]["code"], "group_clone_not_found");
    // The page takes a plain `not_found` for a server without clones.
    let (_, body) = f
        .call("GET", "/api/v1/groups/g_absent/clones", Value::Null)
        .await;
    assert_eq!(body["error"]["code"], "group_not_found");
    assert!(!f.directory().join(id.to_string()).exists());
    assert_eq!(std::fs::read(&ledger).expect("ledger"), before);
    daemon.abort();
}

#[tokio::test]
async fn only_the_owner_of_the_instance_reaches_clones() {
    let f = fixture();
    let id = f.create().await;
    let own = format!("{}/{id}", f.base());
    let group = format!("/api/v1/groups/{}", f.group);
    let rest = [
        ("GET", f.base()),
        ("POST", f.base()),
        ("GET", own.clone()),
        ("GET", format!("{own}/chet/history")),
        ("POST", format!("{own}/chet/inputs")),
        ("DELETE", own),
        ("GET", format!("{group}/clones/")),
    ];
    for (method, path) in rest {
        let (status, _) = f.call_as(&f.reader, method, &path, Value::Null).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{method} {path}");
    }
}

#[tokio::test]
async fn clones_end_with_their_group_or_its_messages() {
    let f = fixture();
    let mut daemons = super::super::remote_maintenance_test_daemon::TestDaemons::new();
    let daemon = daemons.spawn(f.home.clone());
    let client = cccc_client::DaemonClient::new(f.home.clone());
    daemons.started(&client).await;
    let listed = || {
        chet_sessions::list(&f.home.for_group_clones(&f.group))
            .expect("clones")
            .1
            .len()
    };
    let id = f.create().await;

    let stop = format!("/api/v1/groups/{}/stop", f.group);
    let (status, body) = f.call("POST", &stop, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(listed(), 1, "stopping a Group deletes nothing");

    let clear = format!("/api/v1/groups/{}/clear?confirm={}", f.group, f.group);
    let (status, body) = f.call("POST", &clear, json!({"confirm":f.group})).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(listed(), 0);
    assert!(!f.directory().join(id.to_string()).exists());

    let store = GroupStore::new(f.home.clone()).expect("store");
    let mut event = Event::new("chat.message", &f.group);
    event.by = "lead".into();
    event.data = json!({"text":"new","to":["user"]})
        .as_object()
        .expect("data")
        .clone();
    cccc_core::ledger::append(&store.ledger_path(&f.group).expect("ledger"), &event)
        .expect("append");
    let body = json!({"id":Uuid::new_v4(),"source_event_id":event.id});
    let (status, body) = f.call("POST", &f.base(), body).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let group = format!("/api/v1/groups/{}?confirm={}", f.group, f.group);
    let (status, body) = f.call("DELETE", &group, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(!f.directory().exists());
    daemon.abort();
}
