//! 主机管理页只在本地专用窗口加载，不对远端网页提供资源。
use crate::hosts::HOST_MANAGER_WINDOW_LABEL;
use tauri::http::{Response, StatusCode, Uri, header};

pub const SHELL_PROTOCOL_SCHEME: &str = "ccccshell";
pub const HOST_MANAGER_URL: &str = "ccccshell://localhost/hosts.html";
pub const HOST_MANAGER_ADD_URL: &str = "ccccshell://localhost/hosts.html?focus=add";

pub fn handle_protocol_request(label: &str, uri: &Uri) -> Response<Vec<u8>> {
    let allowed = label == HOST_MANAGER_WINDOW_LABEL
        && uri.host() == Some("localhost")
        && uri.path() == "/hosts.html";
    Response::builder()
        .status(if allowed { StatusCode::OK } else { StatusCode::NOT_FOUND })
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::CONTENT_SECURITY_POLICY, "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src ipc: http://ipc.localhost; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
        .body(if allowed { include_bytes!("host_manager.html").to_vec() } else { Vec::new() })
        .unwrap_or_else(|_| Response::new(Vec::new()))
}
