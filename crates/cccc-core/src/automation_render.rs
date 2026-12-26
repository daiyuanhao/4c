use cccc_contracts::{Actor, Event};
use chrono::{DateTime, TimeDelta, Utc};
use serde_json::{Map, Value, json};

use crate::automation::STANDUP_SNIPPET;
use crate::{GroupDoc, actors, inbox};

/// 一次性 `at` 规则超过原定时间该宽限期后，不再通过兜底给 `@foreman` 补发，
/// 避免把积压已久的过期旧提醒突然轰炸给领班。
pub const FALLBACK_ONE_SHOT_GRACE_SECONDS: i64 = 15 * 60;

/// 通知规则收件人解析结果（运行态投递与状态预览同口径）。
pub struct ResolvedRecipients<'a> {
    pub actors: Vec<&'a Actor>,
    pub fell_back_to_foreman: bool,
}

pub fn notify_events(
    group: &GroupDoc,
    rule_id: &str,
    rule: &Map<String, Value>,
    action: Option<&Map<String, Value>>,
    scheduled_at: &str,
    run_kind: &str,
) -> Vec<Event> {
    let template = snippet(group, action).or_else(|| {
        action
            .and_then(|action| action.get("message"))
            .and_then(Value::as_str)
            .filter(|message| !message.trim().is_empty())
            .map(str::to_owned)
    });
    let Some(template) = template else {
        return Vec::new();
    };
    let interval_seconds = rule
        .get("trigger")
        .and_then(|trigger| trigger.get("every_seconds"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let actor_names = actors::visible(group)
        .filter(|actor| actor.enabled && actor.id != "user")
        .map(|actor| {
            if actor.title.trim().is_empty() {
                actor.id.as_str()
            } else {
                actor.title.as_str()
            }
        })
        .collect::<Vec<_>>()
        .join(", ");
    let message = render(
        &template,
        &[
            (
                "interval_minutes",
                if interval_seconds >= 60 {
                    (interval_seconds / 60).to_string()
                } else {
                    "0".into()
                },
            ),
            ("group_title", group.title.clone()),
            ("actor_names", actor_names),
            ("scheduled_at", scheduled_at.to_owned()),
        ],
    )
    .trim()
    .to_owned();
    if message.is_empty() {
        return Vec::new();
    }
    let resolved = resolve_recipients_at(group, rule, Utc::now(), run_kind == "manual");
    let fell_back = resolved.fell_back_to_foreman;
    resolved
        .actors
        .into_iter()
        .map(|actor| {
            let mut event = Event::new("system.notify", &group.group_id);
            event.by = "system".into();
            let mut context = json!({"rule_id": rule_id, "run_kind": run_kind});
            if fell_back {
                context["fallback_to_foreman"] = json!(true);
            }
            event.data = json!({
                "kind": "automation",
                "title": action.and_then(|action| action.get("title")).and_then(Value::as_str)
                    .filter(|title| !title.trim().is_empty()).unwrap_or("Reminder"),
                "message": message,
                "target_actor_id": actor.id.as_str(),
                "to": [actor.id.as_str()],
                "im_visibility": "public",
                "priority": action.and_then(|action| action.get("priority")).cloned().unwrap_or_else(|| json!("normal")),
                "context": context,
            })
            .as_object()
            .cloned()
            .unwrap_or_default();
            event
        })
        .collect()
}

/// The enabled members a notification rule reaches directly by its own `to` field.
fn direct_recipients<'a>(group: &'a GroupDoc, rule: &Map<String, Value>) -> Vec<&'a Actor> {
    let to = rule
        .get("to")
        .cloned()
        .unwrap_or_else(|| json!(["@foreman"]));
    let mut routing = Event::new("system.notify", &group.group_id);
    routing.by = "system".into();
    routing.data = json!({"to":to}).as_object().cloned().unwrap_or_default();
    actors::visible(group)
        .filter(move |actor| actor.enabled && inbox::is_for_actor(group, &routing, &actor.id))
        .collect()
}

/// 本群当前可用的 `@foreman` 成员（用于原收件人不可达时兜底）。
fn foreman_recipients(group: &GroupDoc) -> Vec<&Actor> {
    let mut routing = Event::new("system.notify", &group.group_id);
    routing.by = "system".into();
    routing.data = json!({"to": ["@foreman"]})
        .as_object()
        .cloned()
        .unwrap_or_default();
    actors::visible(group)
        .filter(move |actor| actor.enabled && inbox::is_for_actor(group, &routing, &actor.id))
        .collect()
}

/// 判断一次性 `at` 规则是否已超过兜底宽限期（防止把过时的陈旧提醒补发给领班）。
fn is_stale_one_shot(rule: &Map<String, Value>, now: DateTime<Utc>) -> bool {
    let Some(trigger) = rule.get("trigger").and_then(Value::as_object) else {
        return false;
    };
    if trigger.get("kind").and_then(Value::as_str) != Some("at") {
        return false;
    }
    trigger
        .get("at")
        .and_then(Value::as_str)
        .and_then(|raw| DateTime::parse_from_rfc3339(raw).ok())
        .map(|at| at.with_timezone(&Utc))
        .is_some_and(|at| at + TimeDelta::seconds(FALLBACK_ONE_SHOT_GRACE_SECONDS) < now)
}

/// 解析通知规则的实际接收成员：先按原 `to` 匹配，无可用成员时自动兜底给 `@foreman`
/// （非手动触发且已超过宽限期的陈旧一次性 `at` 规则不走兜底，守住防骚扰边界）。
pub fn resolve_recipients_at<'a>(
    group: &'a GroupDoc,
    rule: &Map<String, Value>,
    now: DateTime<Utc>,
    allow_stale_one_shot_fallback: bool,
) -> ResolvedRecipients<'a> {
    let direct = direct_recipients(group, rule);
    if !direct.is_empty() {
        return ResolvedRecipients {
            actors: direct,
            fell_back_to_foreman: false,
        };
    }
    if !allow_stale_one_shot_fallback && is_stale_one_shot(rule, now) {
        return ResolvedRecipients {
            actors: Vec::new(),
            fell_back_to_foreman: false,
        };
    }
    let foreman = foreman_recipients(group);
    if !foreman.is_empty() {
        return ResolvedRecipients {
            actors: foreman,
            fell_back_to_foreman: true,
        };
    }
    ResolvedRecipients {
        actors: Vec::new(),
        fell_back_to_foreman: false,
    }
}

/// 细化通知规则无人可接收的具体原因，供前端生成可读提示。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecipientSuppression {
    pub kind: &'static str,
    pub targets: Vec<String>,
}

/// Whether a rule only notifies and nobody (including fallback `@foreman`) can receive it.
pub fn lacks_recipient(group: &GroupDoc, rule: &Map<String, Value>) -> bool {
    lacks_recipient_at(group, rule, Utc::now())
}

pub fn lacks_recipient_at(group: &GroupDoc, rule: &Map<String, Value>, now: DateTime<Utc>) -> bool {
    rule.get("action")
        .and_then(|action| action.get("kind"))
        .and_then(Value::as_str)
        .unwrap_or("notify")
        == "notify"
        && resolve_recipients_at(group, rule, now, false)
            .actors
            .is_empty()
}

/// 诊断通知规则缺少可用收件人的具体原因（未指定收件人 / 目标未运行 / 目标不存在 / 选择器无运行成员）。
pub fn recipient_suppression(
    group: &GroupDoc,
    rule: &Map<String, Value>,
) -> Option<RecipientSuppression> {
    recipient_suppression_at(group, rule, Utc::now())
}

pub fn recipient_suppression_at(
    group: &GroupDoc,
    rule: &Map<String, Value>,
    now: DateTime<Utc>,
) -> Option<RecipientSuppression> {
    if !lacks_recipient_at(group, rule, now) {
        return None;
    }
    let raw_targets: Vec<String> = match rule.get("to") {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|item| !item.is_empty())
            .map(str::to_owned)
            .collect(),
        Some(_) => Vec::new(),
        None => vec!["@foreman".to_owned()],
    };
    if raw_targets.is_empty() {
        return Some(RecipientSuppression {
            kind: "no_targets",
            targets: Vec::new(),
        });
    }
    let mut disabled_targets = Vec::new();
    let mut missing_targets = Vec::new();
    let mut selectors = Vec::new();
    for target in raw_targets {
        if matches!(target.as_str(), "@foreman" | "@peers" | "@all") {
            if !selectors.contains(&target) {
                selectors.push(target);
            }
            continue;
        }
        if target == "user" || target == "@user" {
            if !missing_targets.contains(&target) {
                missing_targets.push(target);
            }
            continue;
        }
        let matched = actors::visible(group).find(|actor| actor.id == target);
        match matched {
            Some(actor) if !actor.enabled => {
                if !disabled_targets.contains(&target) {
                    disabled_targets.push(target);
                }
            }
            None => {
                if !missing_targets.contains(&target) {
                    missing_targets.push(target);
                }
            }
            Some(_) => {}
        }
    }
    if !disabled_targets.is_empty() {
        return Some(RecipientSuppression {
            kind: "targets_disabled",
            targets: disabled_targets,
        });
    }
    if !missing_targets.is_empty() {
        return Some(RecipientSuppression {
            kind: "targets_missing",
            targets: missing_targets,
        });
    }
    if !selectors.is_empty() {
        return Some(RecipientSuppression {
            kind: "selector_empty",
            targets: selectors,
        });
    }
    Some(RecipientSuppression {
        kind: "no_targets",
        targets: Vec::new(),
    })
}

fn snippet(group: &GroupDoc, action: Option<&Map<String, Value>>) -> Option<String> {
    let reference = action
        .and_then(|action| action.get("snippet_ref"))
        .and_then(Value::as_str)?;
    let custom = group
        .automation
        .get("snippets")
        .and_then(|value| value.get(reference));
    let overrides = group
        .automation
        .get("snippet_overrides")
        .and_then(|value| value.get(reference));
    if reference == "standup" {
        return overrides
            .or(custom)
            .and_then(Value::as_str)
            .map(str::to_owned)
            .or_else(|| Some(STANDUP_SNIPPET.into()));
    }
    custom
        .or(overrides)
        .and_then(Value::as_str)
        .map(str::to_owned)
}

fn render(template: &str, context: &[(&str, String)]) -> String {
    let mut output = String::with_capacity(template.len());
    let mut remaining = template;
    while let Some(start) = remaining.find("{{") {
        output.push_str(&remaining[..start]);
        let after_open = &remaining[start + 2..];
        let Some(end) = after_open.find("}}") else {
            output.push_str(&remaining[start..]);
            return output;
        };
        let raw_key = &after_open[..end];
        let key = raw_key.trim();
        if !key.is_empty()
            && key
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
        {
            if let Some((_, value)) = context.iter().find(|(name, _)| *name == key) {
                output.push_str(value);
            }
        } else {
            output.push_str("{{");
            output.push_str(raw_key);
            output.push_str("}}");
        }
        remaining = &after_open[end + 2..];
    }
    output.push_str(remaining);
    output
}
