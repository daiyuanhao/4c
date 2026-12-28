//! 4C 自己的小窗口（主机菜单、管理页、缩略图栏）沿用当前主机页面的主题颜色。

use std::time::Duration;

use tauri::WebviewWindow;
use tokio::sync::mpsc;

const READ: &str = r#"(() => {
  const root = document.documentElement;
  const css = getComputedStyle(root);
  const first = (...names) => names.map((n) => css.getPropertyValue(n).trim()).find(Boolean) ?? "";
  return {
    dark: root.classList.contains("dark"),
    vars: {
      bg: first("--color-bg-primary"),
      panel: first("--preview-modal-bg", "--glass-panel-bg"),
      line: first("--preview-modal-border", "--glass-border-subtle"),
      field: first("--preview-field-bg", "--color-bg-secondary"),
      ink: first("--color-text-primary"),
      quiet: first("--color-text-tertiary"),
      hover: first("--glass-tab-bg-hover"),
    },
  };
})()"#;

const NAMES: [&str; 7] = ["bg", "panel", "line", "field", "ink", "quiet", "hover"];

/// 当前主题，可直接作为参数交给页面的 `look()`。
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Look {
    pub dark: bool,
    vars: serde_json::Map<String, serde_json::Value>,
}

impl Look {
    pub(crate) fn json(&self) -> String {
        serde_json::json!({ "dark": self.dark, "vars": self.vars }).to_string()
    }

    /// 主机页面不可信，只接受普通颜色写法。
    fn parse(raw: &str) -> Option<Self> {
        let value: serde_json::Value = serde_json::from_str(raw).ok()?;
        let vars = NAMES
            .iter()
            .filter_map(|name| {
                let color = value["vars"][name].as_str()?;
                is_color(color).then(|| ((*name).to_owned(), color.into()))
            })
            .collect();
        Some(Self {
            dark: value["dark"].as_bool()?,
            vars,
        })
    }
}

fn is_color(raw: &str) -> bool {
    let known = [
        "#",
        "rgb(",
        "rgba(",
        "hsl(",
        "hsla(",
        "oklch(",
        "color-mix(",
    ];
    raw.len() <= 120
        && known.iter().any(|start| raw.starts_with(start))
        && !raw.contains("url")
        && raw
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "#%.,()/- ".contains(c))
}

pub(crate) async fn read(window: &WebviewWindow) -> Option<Look> {
    let (tx, mut rx) = mpsc::channel(1);
    window
        .eval_with_callback(READ, move |raw| {
            let _ = tx.try_send(raw);
        })
        .ok()?;
    let raw = tokio::time::timeout(Duration::from_millis(250), rx.recv())
        .await
        .ok()??;
    Look::parse(&raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_plain_colors_and_drops_anything_else() {
        let look = Look::parse(
            r##"{"dark":true,"vars":{"bg":"#141415","line":"rgba(255, 255, 255, 0.055)","panel":"url(https://x.test/a)","ink":"red; } body { x","evil":"#fff"}}"##,
        )
        .expect("valid look");
        assert!(look.dark);
        assert_eq!(look.vars.len(), 2);
        assert_eq!(look.vars["bg"], "#141415");
        assert_eq!(Look::parse("null"), None);
    }
}
