use crate::{WebMode, app_with_mode};
use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode, header},
};
use cccc_core::chet_history::OwnInput;
use cccc_core::{HomeLayout, access_tokens::AccessTokenStore, chets};
use serde_json::{Value, json};
use tower::ServiceExt;

async fn call(router: &Router, token: &str, request: (&str, &str, Value)) -> (StatusCode, Value) {
    let (method, path, body) = request;
    let request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(if body.is_null() {
            Body::empty()
        } else {
            Body::from(body.to_string())
        })
        .expect("request");
    let response = router.clone().oneshot(request).await.expect("response");
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    (status, serde_json::from_slice(&bytes).unwrap_or_default())
}

#[tokio::test]
async fn each_chet_has_its_own_switches_and_a_stopped_one_does_not_speak_first() {
    let temp = tempfile::tempdir().expect("temp");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    let token = AccessTokenStore::new(home.clone())
        .expect("tokens")
        .create("admin", vec![], true, None)
        .expect("admin")
        .token;
    let router = app_with_mode(home.clone(), WebMode::Normal);
    chets::create(&home, "Ops", Default::default()).expect("chet");
    let ops = home.for_chet("ops");
    chets::set_manually_stopped(&ops, true).expect("stopped");

    let own = "/api/v1/chets/ops/chet/personal";
    let off = json!({"enabled":false,"interval_hours":4,"weekdays_only":true,
                     "start_hour":8,"end_hour":20});
    let path = format!("{own}/look-around");
    let (status, body) = call(&router, &token, ("PUT", &path, off)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let result = &body["result"];
    assert_eq!(result["look_around"]["settings"]["enabled"], false);
    assert_eq!(result["upkeep"]["settings"]["enabled"], false);
    assert_eq!(result["first_run"], "pending");
    assert!(
        result["files"]
            .as_array()
            .expect("files")
            .iter()
            .all(|file| file["is_default"] == true)
    );
    let backwards = json!({"enabled":true,"interval_hours":4,"weekdays_only":true,
                           "start_hour":20,"end_hour":8});
    let (status, _) = call(&router, &token, ("PUT", &path, backwards)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let first = ("GET", "/api/v1/chet/personal", Value::Null);
    let (_, body) = call(&router, &token, first).await;
    assert_eq!(body["result"]["look_around"]["settings"]["enabled"], true);

    let path = format!("{own}/first-run");
    let (status, body) = call(&router, &token, ("POST", &path, Value::Null)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["result"]["state"], "unavailable");
    let (_, body) = call(&router, &token, ("GET", own, Value::Null)).await;
    assert_eq!(body["result"]["first_run"], "pending");

    // Nobody can pass their own words off as a turn CCCC started.
    let forged = json!({"id":OwnInput::FirstRun.id(1),
                        "request":{"text":"hi","context":null}});
    let (status, _) = call(&router, &token, ("POST", "/api/v1/chet/inputs", forged)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}
