//! 主机管理页和更新卡片只在各自的本地窗口加载，不对远端网页提供资源。
use crate::hosts::HOST_MANAGER_WINDOW_LABEL;
use tauri::http::{Response, StatusCode, Uri, header};

pub const SHELL_PROTOCOL_SCHEME: &str = "ccccshell";
pub const HOST_MANAGER_URL: &str = "ccccshell://localhost/hosts.html";
pub const HOST_MANAGER_ADD_URL: &str = "ccccshell://localhost/hosts.html?focus=add";

pub const UPDATE_CARD_URL: &str = "ccccshell://localhost/update.html";

pub fn handle_protocol_request(label: &str, uri: &Uri) -> Response<Vec<u8>> {
    let page: Option<&[u8]> = match uri.path() {
        _ if uri.host() != Some("localhost") => None,
        "/hosts.html" if label == HOST_MANAGER_WINDOW_LABEL => {
            Some(include_bytes!("host_manager.html"))
        }
        "/update.html" if label.starts_with(crate::updater::CARD_LABEL_PREFIX) => {
            Some(include_bytes!("updater/card.html"))
        }
        _ => None,
    };
    Response::builder()
        .status(if page.is_some() { StatusCode::OK } else { StatusCode::NOT_FOUND })
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::CONTENT_SECURITY_POLICY, "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src ipc: http://ipc.localhost; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
        .body(page.map(<[u8]>::to_vec).unwrap_or_default())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}
