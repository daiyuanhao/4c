use super::*;
use axum::response::sse::{Event as SseEvent, Sse};
use axum::routing::get;
use http_body_util::BodyExt;
use std::convert::Infallible;
use tower::ServiceExt;

#[tokio::test]
async fn absent_api_routes_and_mutations_do_not_return_a_successful_spa_page() {
    for path in [
        "/api/v1/missing",
        "/api/group-bridge/session/send",
        "/mcp/group-bridge",
    ] {
        let response = static_asset(axum::http::Method::POST, path.parse().expect("URI")).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
        assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
    }
    let response = static_asset(axum::http::Method::POST, "/workspace".parse().expect("URI")).await;
    assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);

    // 路径穿越请求必须直接 404，不得回退 SPA index.html
    for bad in [
        "/../etc/passwd",
        "/ui/../../etc/passwd",
        "/ui/assets/%2e%2e/%2e%2e/secret",
    ] {
        let response = static_asset(axum::http::Method::GET, bad.parse().expect("URI")).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{bad}");
    }
}

#[tokio::test]
async fn compression_layer_negotiates_brotli_for_assets_and_bypasses_sse_streams() {
    let payload = "const greeting = 'hello cccc performance optimization';\n".repeat(40);
    let payload_for_js = payload.clone();
    let app = Router::new()
        .route(
            "/app.js",
            get(move || {
                let body = payload_for_js.clone();
                async move {
                    (
                        [(header::CONTENT_TYPE, "application/javascript")],
                        Body::from(body),
                    )
                }
            }),
        )
        .route(
            "/stream",
            get(|| async {
                // 发送首帧后保持流打开，验证压缩层不会缓冲卡死 SSE。
                let stream = async_stream::stream! {
                    yield Ok::<SseEvent, Infallible>(SseEvent::default().event("connected").data("{}"));
                    std::future::pending::<()>().await;
                };
                Sse::new(stream)
            }),
        )
        .layer(http_compression_layer());

    // 浏览器同时声明 gzip 与 br 时优先返回 br，且体积显著缩小。
    let br_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/app.js")
                .header(header::ACCEPT_ENCODING, "gzip, deflate, br")
                .body(Body::empty())
                .expect("request"),
        )
        .await
        .expect("response");
    assert_eq!(br_resp.status(), StatusCode::OK);
    assert_eq!(br_resp.headers()[header::CONTENT_ENCODING], "br");
    let br_bytes = br_resp
        .into_body()
        .collect()
        .await
        .expect("body")
        .to_bytes();
    assert!(
        br_bytes.len() < payload.len() / 2,
        "brotli payload should be much smaller than raw JS"
    );

    // 仅支持 gzip 的旧客户端保持 gzip 兼容。
    let gzip_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/app.js")
                .header(header::ACCEPT_ENCODING, "gzip")
                .body(Body::empty())
                .expect("request"),
        )
        .await
        .expect("response");
    assert_eq!(gzip_resp.status(), StatusCode::OK);
    assert_eq!(gzip_resp.headers()[header::CONTENT_ENCODING], "gzip");

    // SSE 响应不得附加 content-encoding，且首帧必须在流未关闭时立即到达。
    let sse_resp = app
        .oneshot(
            Request::builder()
                .uri("/stream")
                .header(header::ACCEPT_ENCODING, "br, gzip")
                .body(Body::empty())
                .expect("request"),
        )
        .await
        .expect("response");
    assert_eq!(sse_resp.status(), StatusCode::OK);
    assert!(
        sse_resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|ct| ct.starts_with("text/event-stream"))
    );
    assert!(
        sse_resp.headers().get(header::CONTENT_ENCODING).is_none(),
        "SSE must not be compressed"
    );
    let mut sse_body = sse_resp.into_body();
    let first_frame = tokio::time::timeout(std::time::Duration::from_secs(1), sse_body.frame())
        .await
        .expect("SSE first frame must arrive immediately without buffering")
        .expect("SSE stream must yield a frame")
        .expect("SSE frame must be Ok");
    let first_chunk = first_frame.into_data().expect("SSE data frame");
    let text = String::from_utf8_lossy(&first_chunk);
    assert!(
        text.contains("event: connected"),
        "unexpected SSE frame: {text}"
    );
}
