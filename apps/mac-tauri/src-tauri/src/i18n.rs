//! Minimal UI localization for the macOS desktop shell (English / Simplified Chinese).
//!
//! Resolution order (cached once per process):
//! 1. Explicit `CCCC_LANG` environment override (`zh*` -> Chinese, anything else -> English).
//! 2. macOS per-app `AppleLanguages` preference (`ai.dweb.4c.mac`), then global `-g AppleLanguages`.
//! 3. Standard POSIX locale environment variables (`LC_ALL`, `LC_MESSAGES`, `LANG`).
//! 4. Fallback to English so non-Chinese systems match the English README and docs.

use std::env;
use std::process::Command;
use std::sync::OnceLock;

use crate::config::APP_IDENTIFIER;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum UiLang {
    En,
    Zh,
}

impl UiLang {
    pub fn as_code(self) -> &'static str {
        match self {
            Self::En => "en",
            Self::Zh => "zh",
        }
    }
}

static UI_LANG: OnceLock<UiLang> = OnceLock::new();

pub fn ui_lang() -> UiLang {
    *UI_LANG.get_or_init(detect_ui_lang)
}

pub fn is_zh() -> bool {
    ui_lang() == UiLang::Zh
}

pub fn pick<'a>(en: &'a str, zh: &'a str) -> &'a str {
    pick_for(ui_lang(), en, zh)
}

pub fn pick_for<'a>(lang: UiLang, en: &'a str, zh: &'a str) -> &'a str {
    match lang {
        UiLang::En => en,
        UiLang::Zh => zh,
    }
}

fn detect_ui_lang() -> UiLang {
    if let Ok(explicit) = env::var("CCCC_LANG")
        && let Some(lang) = parse_locale_tag(&explicit)
    {
        return lang;
    }

    #[cfg(target_os = "macos")]
    {
        for domain in [APP_IDENTIFIER, "-g"] {
            if let Some(lang) = read_macos_preferred_language(domain) {
                return lang;
            }
        }
    }

    for key in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(raw) = env::var(key)
            && let Some(lang) = parse_locale_tag(&raw)
        {
            return lang;
        }
    }

    UiLang::En
}

#[cfg(target_os = "macos")]
fn read_macos_preferred_language(domain: &str) -> Option<UiLang> {
    let output = Command::new("/usr/bin/defaults")
        .args(["read", domain, "AppleLanguages"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_apple_languages(&stdout)
}

pub(crate) fn parse_apple_languages(raw: &str) -> Option<UiLang> {
    for line in raw.lines() {
        let trimmed = line.trim().trim_end_matches(',').trim();
        if trimmed.is_empty() || trimmed == "(" || trimmed == ")" {
            continue;
        }
        let unquoted = trimmed.trim_matches('"').trim();
        if let Some(lang) = parse_locale_tag(unquoted) {
            return Some(lang);
        }
    }
    None
}

pub(crate) fn parse_locale_tag(raw: &str) -> Option<UiLang> {
    let cleaned = raw
        .trim()
        .split(['.', '@'])
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    if cleaned.is_empty() || cleaned == "c" || cleaned == "posix" {
        return None;
    }
    if cleaned == "zh" || cleaned.starts_with("zh-") || cleaned.starts_with("zh_") {
        Some(UiLang::Zh)
    } else {
        Some(UiLang::En)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_apple_languages_plist_first_entry() {
        let zh_first = "(\n    \"zh-Hans-CN\",\n    \"en-US\"\n)\n";
        let en_first = "(\n    \"en-US\",\n    \"zh-Hans-CN\"\n)\n";
        let ja_first = "(\n    \"ja-JP\",\n    \"en-US\"\n)\n";

        assert_eq!(parse_apple_languages(zh_first), Some(UiLang::Zh));
        assert_eq!(parse_apple_languages(en_first), Some(UiLang::En));
        assert_eq!(parse_apple_languages(ja_first), Some(UiLang::En));
        assert_eq!(parse_apple_languages("(\n)\n"), None);
    }

    #[test]
    fn parses_posix_and_bcp47_locale_tags() {
        assert_eq!(parse_locale_tag("zh_CN.UTF-8"), Some(UiLang::Zh));
        assert_eq!(parse_locale_tag("zh-Hant-TW"), Some(UiLang::Zh));
        assert_eq!(parse_locale_tag("ZH"), Some(UiLang::Zh));
        assert_eq!(parse_locale_tag("en_US.UTF-8"), Some(UiLang::En));
        assert_eq!(parse_locale_tag("ja_JP.UTF-8"), Some(UiLang::En));
        assert_eq!(parse_locale_tag("C.UTF-8"), None);
        assert_eq!(parse_locale_tag("POSIX"), None);
        assert_eq!(parse_locale_tag(""), None);
    }

    #[test]
    fn picks_expected_string_per_language() {
        assert_eq!(pick_for(UiLang::En, "Hosts", "主机"), "Hosts");
        assert_eq!(pick_for(UiLang::Zh, "Hosts", "主机"), "主机");
        assert_eq!(UiLang::En.as_code(), "en");
        assert_eq!(UiLang::Zh.as_code(), "zh");
    }
}
