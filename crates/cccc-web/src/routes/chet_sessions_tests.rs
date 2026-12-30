use crate::{WebMode, app_with_mode};
use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode, header},
};
use cccc_core::{HomeLayout, access_tokens::AccessTokenStore, chets};
use serde_json::{Value, json};
use tower::ServiceExt;
use uuid::Uuid;

struct Fixture {
    _temp: tempfile::TempDir,
    home: HomeLayout,
    router: Router,
    token: String,
}

fn fixture() -> Fixture {
    let temp = tempfile::tempdir().expect("temp");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    let token = AccessTokenStore::new(home.clone())
        .expect("tokens")
        .create("admin", vec![], true, None)
        .expect("admin")
        .token;
    Fixture {
        router: app_with_mode(home.clone(), WebMode::Normal),
        _temp: temp,
        home,
        token,
    }
}

impl Fixture {
    async fn call(&self, method: &str, path: &str, body: Value) -> (StatusCode, Value) {
        let body = if body.is_null() {
            Body::empty()
        } else {
            Body::from(body.to_string())
        };
        let request = Request::builder()
            .method(method)
            .uri(path)
            .header(header::AUTHORIZATION, format!("Bearer {}", self.token))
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
}

#[tokio::test]
async fn sessions_of_either_kind_of_chet_are_listed_changed_and_reached() {
    let f = fixture();
    let mut daemons = super::super::remote_maintenance_test_daemon::TestDaemons::new();
    let daemon = daemons.spawn(f.home.clone());
    daemons
        .started(&cccc_client::DaemonClient::new(f.home.clone()))
        .await;
    chets::create(&f.home, "Ops", Default::default()).expect("create");

    for base in ["/api/v1/chet/sessions", "/api/v1/chets/ops/chet/sessions"] {
        let id = Uuid::new_v4();
        let own = format!("{base}/{id}");
        for _ in 0..2 {
            let (status, body) = f.call("POST", base, json!({"id":id})).await;
            assert_eq!(status, StatusCode::OK, "{body}");
            assert_eq!(body["result"]["session"]["id"], json!(id));
        }
        let (_, body) = f.call("GET", base, Value::Null).await;
        let sessions = body["result"]["sessions"].as_array().expect("sessions");
        assert_eq!(sessions.len(), 2, "{body}");
        assert_eq!(sessions[0]["id"], "main");
        assert!(sessions[1]["status"]["generation"].is_null());

        for (path, code) in [
            (format!("{own}/chet/history"), StatusCode::OK),
            (format!("{own}/chet/status"), StatusCode::OK),
            (format!("{own}/codex_voice/calls/active"), StatusCode::OK),
            (format!("{base}/main/chet/history"), StatusCode::OK),
            (
                format!("{own}/codex_voice/analyst-settings"),
                StatusCode::NOT_FOUND,
            ),
            (
                format!("{base}/{}/chet/status", Uuid::new_v4()),
                StatusCode::NOT_FOUND,
            ),
        ] {
            assert_eq!(f.call("GET", &path, Value::Null).await.0, code, "{path}");
        }

        let (_, body) = f.call("PATCH", &own, json!({"title":"Trip"})).await;
        assert_eq!(body["result"]["session"]["title"], "Trip");
        let main = format!("{base}/main");
        let (status, _) = f.call("PATCH", &main, json!({"archived":true})).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        let input = json!({"id":Uuid::new_v4(),"request":{"text":"hello"}});
        let send = format!("{own}/chet/inputs");
        f.call("PATCH", &own, json!({"archived":true})).await;
        let (status, body) = f.call("POST", &send, input.clone()).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body["error"]["code"], "chet_session_archived");

        // A stopped Chet has no running session, and one cannot start it.
        f.call("PATCH", &own, json!({"archived":false})).await;
        let chet = base.trim_end_matches("/sessions");
        let (status, body) = f.call("POST", &format!("{chet}/stop"), Value::Null).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        for (path, body) in [(send, input), (format!("{own}/chet/start"), Value::Null)] {
            let (status, body) = f.call("POST", &path, body).await;
            assert_eq!(status, StatusCode::CONFLICT, "{path}");
            assert_eq!(body["error"]["code"], "chet_stopped", "{path}");
        }
    }

    let base = "/api/v1/chets/ops/chet/sessions";
    let id = Uuid::new_v4();
    f.call("POST", base, json!({"id":id})).await;
    let own = format!("{base}/{id}");
    let choice = json!({"model":{"model":"gpt-x","effort":"low"}});
    let saved = json!({"runtime":"codex","model":"gpt-x","effort":"low"});
    for (path, body, status, model) in [
        (own.clone(), choice.clone(), StatusCode::OK, saved.clone()),
        // Leaving it out is not the same as following the Chet again.
        (own.clone(), json!({"title":"Trip"}), StatusCode::OK, saved),
        (
            own.clone(),
            json!({"model":null}),
            StatusCode::OK,
            Value::Null,
        ),
        (
            own.clone(),
            json!({"model":{"model":"--search"}}),
            StatusCode::BAD_REQUEST,
            Value::Null,
        ),
        (
            format!("{base}/main"),
            choice,
            StatusCode::BAD_REQUEST,
            Value::Null,
        ),
    ] {
        let (answered, answer) = f.call("PATCH", &path, body).await;
        assert_eq!(answered, status, "{answer}");
        assert_eq!(answer["result"]["session"]["model"], model, "{answer}");
    }
    daemon.abort();
}

#[cfg(unix)]
#[tokio::test]
async fn a_session_changes_its_own_runtime_and_stays_usable_when_that_is_refused() {
    let f = fixture();
    let mut daemons = super::super::remote_maintenance_test_daemon::TestDaemons::new();
    let daemon = daemons.spawn(f.home.clone());
    let client = cccc_client::DaemonClient::new(f.home.clone());
    daemons.started(&client).await;
    let profiles = cccc_core::profiles::ProfileStore::new(f.home.clone()).expect("profiles");
    for (id, program) in [("own", "/bin/sh"), ("absent", "/nonexistent/claude")] {
        let profile = json!({"id":id,"name":id,"runtime":"claude","command":[program]});
        let profile = profile.as_object().expect("object").clone();
        profiles.upsert(profile, None).expect("profile");
    }
    chets::create(&f.home, "Ops", Default::default()).expect("create");

    for base in ["/api/v1/chet/sessions", "/api/v1/chets/ops/chet/sessions"] {
        let [id, other] = [Uuid::new_v4(), Uuid::new_v4()];
        for id in [id, other] {
            f.call("POST", base, json!({"id":id})).await;
        }
        let own = format!("{base}/{id}");
        let (_, body) = f.call("GET", base, Value::Null).await;
        let chet = body["result"]["sessions"][0]["effective_runtime"].clone();
        assert!(body["result"]["sessions"][1]["runtime"].is_null(), "{body}");
        assert_eq!(body["result"]["sessions"][1]["effective_runtime"], chet);

        let linked = json!({"profile_id":"own","profile_scope":"global","profile_owner":""});
        let choice = json!({"runtime":{"profile_id":"own"},"model":{"model":"opus"}});
        let (status, body) = f.call("PATCH", &own, choice).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let session = &body["result"]["session"];
        assert_eq!(session["runtime"], linked);
        assert_eq!(session["effective_runtime"], "claude");
        assert_eq!(session["model"]["runtime"], "claude");

        let main = format!("{base}/main");
        for (path, choice, status, code) in [
            (
                &main,
                json!({"profile_id":"own"}),
                400,
                "chet_session_runtime_main",
            ),
            (
                &own,
                json!({"runtime":"nope"}),
                400,
                "chet_session_runtime_invalid",
            ),
            (
                &own,
                json!({"runtime":"cursor"}),
                400,
                "chet_session_runtime_invalid",
            ),
            (
                &own,
                json!({"runtime":"claude","command":["x"]}),
                400,
                "chet_session_runtime_invalid",
            ),
            (
                &own,
                json!({"profile_id":"gone"}),
                404,
                "chet_session_profile_missing",
            ),
            (
                &own,
                json!({"profile_id":"absent"}),
                409,
                "chet_session_runtime_unavailable",
            ),
        ] {
            let (answered, body) = f.call("PATCH", path, json!({"runtime":choice})).await;
            assert_eq!(answered.as_u16(), status, "{choice}: {body}");
            assert_eq!(body["error"]["code"], code, "{choice}");
        }

        // Nothing above changed it or anything else, and its Profile cannot go now.
        let (_, body) = f.call("GET", base, Value::Null).await;
        let sessions = &body["result"]["sessions"];
        assert_eq!(sessions[0]["effective_runtime"], chet);
        assert_eq!(sessions[1]["runtime"], linked);
        assert_eq!(sessions[1]["model"]["model"], "opus");
        assert!(sessions[2]["runtime"].is_null());
        let usage = profiles.usage("own").expect("usage");
        assert_eq!(usage.len(), 1, "{usage:?}");
        assert_eq!(usage[0]["consumer"], "chet");

        let (_, body) = f.call("PATCH", &own, json!({"runtime":null})).await;
        let session = &body["result"]["session"];
        assert!(
            session["runtime"].is_null() && session["model"].is_null(),
            "{body}"
        );
        assert_eq!(session["effective_runtime"], chet);
    }
    daemon.abort();
}
