//! On-demand host login for the admin usage popover. Keep it out of the shared
//! usage projection, actor records, logs and persistent storage.
use cccc_contracts::ActorRuntime;
use cccc_core::{HomeLayout, usage_limits};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::Duration;
use tokio::sync::Mutex;

const TIMEOUT: Duration = Duration::from_secs(4);

// A configuration directory can be reused after signing in as somebody else.
// A different login must wait for a new report before it can label that quota.
struct Binding {
    report: [u8; 32],
    login: [u8; 32],
}

impl Binding {
    const EMPTY: Self = Self {
        report: [0; 32],
        login: [0; 32],
    };

    fn matches(&mut self, scope: &str, updated_at: &str, email: &str) -> bool {
        let report = Sha256::digest(format!("{scope}\0{updated_at}")).into();
        let login = Sha256::digest(email).into();
        if self.report != report {
            *self = Self { report, login };
        }
        self.login == login
    }
}

pub(super) async fn lookup(home: &HomeLayout, name: &str) -> Value {
    // Only the host's default scope can be verified with these commands. The
    // global bar may otherwise be showing another profile's most recent report.
    static CLAUDE: Mutex<Binding> = Mutex::const_new(Binding::EMPTY);
    static CODEX: Mutex<Binding> = Mutex::const_new(Binding::EMPTY);
    static AGY: Mutex<Binding> = Mutex::const_new(Binding::EMPTY);
    let (runtime, program, gate) = match name {
        "claude" => (ActorRuntime::Claude, "claude", &CLAUDE),
        "codex" => (ActorRuntime::Codex, "codex", &CODEX),
        "antigravity" => (ActorRuntime::Antigravity, "agy", &AGY),
        _ => return Value::Null,
    };
    let Ok(mut binding) = tokio::time::timeout(Duration::from_secs(1), gate.lock()).await else {
        return Value::Null;
    };
    let home = home.clone();
    let read = tokio::task::spawn_blocking(move || {
        let scope = usage_limits::account_scope_key(runtime, &Default::default())?;
        let record = usage_limits::read_account(&home, &scope)?;
        usage_limits::source_matches_runtime(&record.source, runtime)
            .then_some((scope, record.updated_at))
    });
    let Ok(Some((scope, updated_at))) = read.await else {
        return Value::Null;
    };
    let Some(email) = login_email(runtime, program, &scope).await else {
        return Value::Null;
    };
    if !binding.matches(&scope, &updated_at, &email) {
        return Value::Null;
    }
    json!({"account_email":email,"reported_at":updated_at})
}

async fn login_email(runtime: ActorRuntime, name: &str, scope: &str) -> Option<String> {
    let program = cccc_runtime::resolve_executable_in_path(name, None)?;
    // Avoid loading settings, hooks or plugins from the current repository.
    let cwd = tempfile::tempdir().ok()?;
    let email = if runtime == ActorRuntime::Codex {
        cccc_runtime::codex_login_email(&program, cwd.path())
            .await
            .ok()??
    } else {
        let mut cmd = cccc_runtime::background_command(program);
        cmd.current_dir(cwd.path())
            .env("NO_COLOR", "1")
            .env("TERM", "dumb");
        match runtime {
            ActorRuntime::Claude => cmd.args(["auth", "status", "--json"]),
            ActorRuntime::Antigravity => cmd.args(["login", "--status"]),
            _ => return None,
        };
        let result = cccc_runtime::capture_command(&mut cmd, None, TIMEOUT, 32 * 1024)
            .await
            .ok()?;
        if !result.status.success() || result.stdout_truncated {
            return None;
        }
        parse_login(runtime, std::str::from_utf8(&result.stdout).ok()?, scope)?
    };
    checked_email(&email).map(str::to_owned)
}

fn parse_login(runtime: ActorRuntime, output: &str, scope: &str) -> Option<String> {
    match runtime {
        ActorRuntime::Claude => {
            let state: Value = serde_json::from_str(output).ok()?;
            if state["loggedIn"] != true
                || state["authMethod"] != "claude.ai"
                || state["apiProvider"]
                    .as_str()
                    .is_some_and(|p| p != "firstParty")
            {
                return None;
            }
            if let Some(directory) = state["configDirectory"].as_str()
                && usage_limits::account_scope_key_from_dir(runtime, directory.as_ref(), None)?
                    != scope
            {
                return None;
            }
            state["email"].as_str().map(str::to_owned)
        }
        ActorRuntime::Antigravity => output.lines().find_map(|line| {
            line.trim()
                .strip_prefix("Signed in as ")?
                .split_whitespace()
                .next()
                .map(str::to_owned)
        }),
        _ => None,
    }
}

// Accept only an email address, never arbitrary CLI output or an error string.
fn checked_email(value: &str) -> Option<&str> {
    let value = value.trim();
    let (local, domain) = value.split_once('@')?;
    (value.len() <= 254
        && !local.is_empty()
        && domain.contains('.')
        && local
            .chars()
            .all(|c| c.is_alphanumeric() || ".!#$%&'*+-/=?^_`{|}~".contains(c))
        && domain
            .split('.')
            .all(|part| !part.is_empty() && part.chars().all(|c| c.is_alphanumeric() || c == '-')))
    .then_some(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_commands_only_identify_a_verified_login() {
        let agy = ActorRuntime::Antigravity;
        let email = "demo+work@example.test";
        assert_eq!(
            parse_login(agy, &format!("Signed in as {email} (tier: example)"), "").as_deref(),
            Some(email)
        );
        assert!(parse_login(agy, "Not signed in. Contact help@example.test", "").is_none());
        assert!(checked_email("demo@example.test\nextra").is_none());
        assert!(checked_email("https://user@example.test").is_none());
        assert_eq!(checked_email(email), Some(email));

        let claude = ActorRuntime::Claude;
        let dir = tempfile::tempdir().unwrap();
        let scope = usage_limits::account_scope_key_from_dir(claude, dir.path(), None).unwrap();
        let mut status = json!({"loggedIn":true,"authMethod":"claude.ai","email":email,
                                "configDirectory":dir.path()});
        assert_eq!(
            parse_login(claude, &status.to_string(), &scope).as_deref(),
            Some(email)
        );
        assert!(parse_login(claude, &status.to_string(), "other").is_none());
        status["authMethod"] = json!("api_key");
        assert!(parse_login(claude, &status.to_string(), &scope).is_none());
    }

    #[test]
    fn a_different_login_cannot_relabel_the_last_report() {
        let mut binding = Binding::EMPTY;
        assert!(binding.matches("scope", "first", "one@example.test"));
        assert!(!binding.matches("scope", "first", "two@example.test"));
        assert!(!binding.matches("scope", "first", "two@example.test"));
        assert!(binding.matches("scope", "next", "two@example.test"));
    }
}
