//! 系统原生通知分发：聚焦 `waiting_approval`、`waiting_reply` 与 `member_error` 需人工介入事件。
//!
//! 体验策略：
//! - 首次同步仅建立基线，不对启动前已积压的旧条目集中轰炸。
//! - 普通的 `done_unread` 不触发桌面弹窗，仅对强提醒分类的新增条目去重推送。
//! - 单批新增超过 3 条时自动合并为一条摘要通知。

use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

use crate::client_bridge::{
    NeedsYouItem, NeedsYouKind, NeedsYouSnapshot, NeedsYouSource, is_urgent_kind,
};

const BATCH_MERGE_THRESHOLD: usize = 3;

#[derive(Default)]
struct DispatcherState {
    seeded: bool,
    enabled: bool,
    notified_ids: HashSet<String>,
}

/// 线程安全的去重原生通知分发器。
#[derive(Clone)]
pub struct NotificationDispatcher {
    state: Arc<Mutex<DispatcherState>>,
}

impl Default for NotificationDispatcher {
    fn default() -> Self {
        Self::new(true)
    }
}

impl NotificationDispatcher {
    pub fn new(enabled: bool) -> Self {
        Self {
            state: Arc::new(Mutex::new(DispatcherState {
                seeded: false,
                enabled,
                notified_ids: HashSet::new(),
            })),
        }
    }

    pub fn set_enabled(&self, enabled: bool) {
        let mut guard = self.lock();
        guard.enabled = enabled;
    }

    pub fn is_enabled(&self) -> bool {
        self.lock().enabled
    }

    pub fn send_test(&self, app: &AppHandle) {
        send_native_notification(
            app,
            "4C 通知已就绪",
            "需要你审批或回复时，这里会第一时间提醒你。",
        );
    }

    /// 消费最新 `needs-you` 快照，按需发送 macOS 原生通知。
    pub fn process_snapshot(&self, app: &AppHandle, snapshot: &NeedsYouSnapshot) {
        if snapshot.source == NeedsYouSource::Offline {
            return;
        }

        let new_items = self.collect_new_items(snapshot);
        if !self.is_enabled() || new_items.is_empty() {
            return;
        }

        if new_items.len() > BATCH_MERGE_THRESHOLD {
            let approvals = new_items
                .iter()
                .filter(|item| item.kind == NeedsYouKind::WaitingApproval)
                .count();
            let replies = new_items
                .iter()
                .filter(|item| item.kind == NeedsYouKind::WaitingReply)
                .count();
            let errors = new_items
                .iter()
                .filter(|item| item.kind == NeedsYouKind::MemberError)
                .count();
            let mut parts = Vec::new();
            if approvals > 0 {
                parts.push(format!("{approvals} 项审批"));
            }
            if replies > 0 {
                parts.push(format!("{replies} 条待回复"));
            }
            if errors > 0 {
                parts.push(format!("{errors} 项成员异常"));
            }
            let body = format!("新增 {}", parts.join("、"));
            send_native_notification(app, "4C 有新的待处理事项", &body);
            return;
        }

        for item in new_items {
            let scope = match item.host_label.as_deref() {
                Some(label) if !label.is_empty() && label != "本机" => {
                    format!("[{label}] {}", item.group_title)
                }
                _ => item.group_title.clone(),
            };
            let title = match item.kind {
                NeedsYouKind::WaitingApproval => format!("需要你审批 · {scope}"),
                NeedsYouKind::WaitingReply => format!("等待你回复 · {scope}"),
                NeedsYouKind::MemberError => format!("成员异常 · {scope}"),
                NeedsYouKind::DoneUnread => continue,
            };
            let body = item
                .summary
                .as_deref()
                .filter(|text| !text.is_empty())
                .unwrap_or(item.title.as_str());
            let clean_body = strip_markdown_for_notification(body);
            let final_body = if clean_body.is_empty() {
                strip_markdown_for_notification(item.title.as_str())
            } else {
                clean_body
            };
            send_native_notification(app, &title, &final_body);
        }
    }

    /// 切换 daemon 后重置基线，避免不同实例之间的 ID 互相干扰。
    pub fn reset_baseline(&self) {
        let mut guard = self.lock();
        guard.seeded = false;
        guard.notified_ids.clear();
    }

    fn collect_new_items(&self, snapshot: &NeedsYouSnapshot) -> Vec<NeedsYouItem> {
        let mut guard = self.lock();
        let urgent_items: Vec<&NeedsYouItem> = snapshot
            .items
            .iter()
            .filter(|item| is_urgent_kind(item.kind))
            .collect();
        let current_ids: HashSet<String> =
            urgent_items.iter().map(|item| item.id.clone()).collect();

        if !guard.seeded {
            guard.seeded = true;
            guard.notified_ids = current_ids;
            return Vec::new();
        }

        let mut newly_added = Vec::new();
        for item in urgent_items {
            if !guard.notified_ids.contains(&item.id) {
                newly_added.push(item.clone());
            }
        }

        // 保留仍然活跃的强提醒条目并加入新条目，已解决的条目自动回收
        guard.notified_ids = current_ids;
        newly_added
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, DispatcherState> {
        match self.state.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }
}

fn send_native_notification(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

/// 将通知正文中的常见 Markdown 标记轻度清洗为自然可读的纯文本。
pub(crate) fn strip_markdown_for_notification(raw: &str) -> String {
    let mut lines = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            continue;
        }
        let mut s = trimmed;
        // 去除标题、引用与列表前缀
        while let Some(rest) = s.strip_prefix('#') {
            s = rest;
        }
        s = s.trim_start();
        while let Some(rest) = s.strip_prefix('>') {
            s = rest.trim_start();
        }
        if let Some(rest) = s.strip_prefix("- ").or_else(|| s.strip_prefix("* ")) {
            s = rest.trim_start();
        }
        let inline = strip_inline_markdown(s);
        if !inline.is_empty() {
            lines.push(inline);
        }
    }
    lines
        .join(" ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn strip_inline_markdown(input: &str) -> String {
    // 1. 先处理 Markdown 图片 ![alt](url) 与链接 [text](url)
    let mut linked = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let is_image = bytes[i] == b'!' && i + 1 < bytes.len() && bytes[i + 1] == b'[';
        let bracket_start = if is_image { i + 1 } else { i };
        if bytes[bracket_start] == b'['
            && let Some(close_rel) = input[bracket_start + 1..].find(']')
        {
            let close_bracket = bracket_start + 1 + close_rel;
            if close_bracket + 1 < bytes.len()
                && bytes[close_bracket + 1] == b'('
                && let Some(close_paren_rel) = input[close_bracket + 2..].find(')')
            {
                let label = &input[bracket_start + 1..close_bracket];
                linked.push_str(label);
                i = close_bracket + 2 + close_paren_rel + 1;
                continue;
            }
        }
        if let Some(ch) = input[i..].chars().next() {
            linked.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }

    // 2. 去掉常见强调、删除线和行内代码符号（保留单词内下划线，如 foo_bar）
    let mut out = String::with_capacity(linked.len());
    let chars: Vec<char> = linked.chars().collect();
    let mut idx = 0;
    while idx < chars.len() {
        let ch = chars[idx];
        if ch == '`' {
            idx += 1;
            continue;
        }
        if (ch == '*' || ch == '_' || ch == '~') && idx + 1 < chars.len() && chars[idx + 1] == ch {
            idx += 2;
            continue;
        }
        out.push(ch);
        idx += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::strip_markdown_for_notification;

    #[test]
    fn strips_common_markdown_syntax_into_clean_plain_text() {
        let raw = "### **请确认发布**\n> 已通过 `cargo test` 与 [PR #42](https://example.com/pr/42)，~~旧方案~~ 已替换，保留 `foo_bar`。\n```bash\necho ok\n```\n- 下一步：__合并上线__";
        assert_eq!(
            strip_markdown_for_notification(raw),
            "请确认发布 已通过 cargo test 与 PR #42，旧方案 已替换，保留 foo_bar。 echo ok 下一步：合并上线"
        );
        assert_eq!(
            strip_markdown_for_notification("![图](https://a.test/x.png) 普通文本"),
            "图 普通文本"
        );
        assert_eq!(strip_markdown_for_notification("   \n```\n```  "), "");
    }
}
