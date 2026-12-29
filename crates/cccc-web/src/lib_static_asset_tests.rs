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
        let response = static_asset(
            axum::http::Method::POST,
            path.parse().expect("URI"),
            HeaderMap::new(),
        )
        .await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
        assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
    }
    let response = static_asset(
        axum::http::Method::POST,
        "/workspace".parse().expect("URI"),
        HeaderMap::new(),
    )
    .await;
    assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);

    // 路径穿越请求必须直接 404，不得回退 SPA index.html
    for bad in [
        "/../etc/passwd",
        "/ui/../../etc/passwd",
        "/ui/assets/%2e%2e/%2e%2e/secret",
    ] {
        let response = static_asset(
            axum::http::Method::GET,
            bad.parse().expect("URI"),
            HeaderMap::new(),
        )
        .await;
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

async fn body(response: Response) -> axum::body::Bytes {
    let body = response.into_body().collect().await.expect("body");
    body.to_bytes()
}

#[tokio::test]
async fn unchanged_pages_are_confirmed_without_sending_them_again() {
    let app = Router::new()
        .fallback(static_asset)
        .layer(http_compression_layer());
    let get = |path: &str, tag: Option<&str>| {
        let mut request = Request::builder()
            .uri(path)
            .header(header::ACCEPT_ENCODING, "br");
        if let Some(tag) = tag {
            request = request.header(header::IF_NONE_MATCH, tag);
        }
        app.clone()
            .oneshot(request.body(Body::empty()).expect("request"))
    };

    let full = get("/ui/", None).await.expect("response");
    assert_eq!(full.status(), StatusCode::OK);
    assert_eq!(full.headers()[header::CACHE_CONTROL], "no-cache");
    let etag = full.headers()[header::ETAG]
        .to_str()
        .expect("etag")
        .to_owned();
    let vary = full.headers()[header::VARY].clone();
    let page = body(full).await;
    assert!(!page.is_empty());

    // SPA 子路由返回同一份 index.html，标识也相同。
    for (path, tag) in [
        ("/ui/", etag.clone()),
        ("/", format!("W/{etag}")),
        ("/workspace", format!("\"other\", W/{etag} , \"more\"")),
        ("/ui/", "*".to_owned()),
    ] {
        let response = get(path, Some(&tag)).await.expect("response");
        assert_eq!(response.status(), StatusCode::NOT_MODIFIED, "{path} {tag}");
        assert_eq!(response.headers()[header::ETAG], etag.as_str());
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-cache");
        assert_eq!(response.headers()[header::VARY], vary);
        assert!(body(response).await.is_empty());
    }

    let unquoted = etag.trim_matches('"');
    for tag in ["\"other\"", "W/\"other\"", unquoted, ""] {
        let response = get("/ui/", Some(tag)).await.expect("response");
        assert_eq!(response.status(), StatusCode::OK, "{tag}");
        assert_eq!(body(response).await, page);
    }
}

#[tokio::test]
async fn hashed_assets_stay_immutable_and_disk_assets_follow_their_content() {
    let embedded = |data: &'static [u8]| {
        web_assets::Asset::embedded(rust_embed::EmbeddedFile {
            data: data.into(),
            metadata: rust_embed::Metadata::__rust_embed_new([7; 32], None, None),
        })
    };
    let mut any = HeaderMap::new();
    any.insert(header::IF_NONE_MATCH, "*".parse().expect("header"));
    let response = asset_response(embedded(b"app"), "assets/app-1.js", &any);
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::CACHE_CONTROL],
        "public, max-age=31536000, immutable"
    );
    assert!(!response.headers().contains_key(header::ETAG));
    assert_eq!(body(response).await, "app");

    // 开发模式直读磁盘：文件一变，旧标识就不再命中。
    let disk = |text: &str| web_assets::Asset::disk(text.into());
    let mut seen = HeaderMap::new();
    seen.insert(
        header::IF_NONE_MATCH,
        disk("v1").etag().parse().expect("header"),
    );
    for (text, status) in [("v1", StatusCode::NOT_MODIFIED), ("v2", StatusCode::OK)] {
        let response = asset_response(disk(text), "assets/app.js", &seen);
        assert_eq!(response.status(), status, "{text}");
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-cache");
    }
}
