//! The model one Chet session uses instead of the one in the Chet's settings.
use cccc_contracts::{ActorRuntime, RuntimeMode};
use serde::{Deserialize, Serialize};

const MAX_MODEL_CHARS: usize = 200;

/// An empty model or effort is the Runtime's own default.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionModel {
    /// Model names belong to one Runtime: under another one the session follows the Chet.
    pub runtime: ActorRuntime,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub effort: String,
}

impl SessionModel {
    pub fn new(runtime: ActorRuntime, model: &str, effort: &str) -> Result<Self, &'static str> {
        let (model, effort) = (model.trim(), effort.trim());
        if !matches!(
            runtime,
            ActorRuntime::Codex | ActorRuntime::Claude | ActorRuntime::Antigravity
        ) {
            return Err("this Runtime has no model choice for a session");
        }
        // Both become launch arguments: neither may read as another option.
        if model.starts_with('-')
            || model.chars().count() > MAX_MODEL_CHARS
            || model
                .chars()
                .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '"' | '\''))
        {
            return Err("the model ID is not valid");
        }
        if effort.starts_with('-')
            || !effort
                .chars()
                .all(|c| c.is_ascii_alphabetic() || matches!(c, '-' | '_'))
            || (runtime == ActorRuntime::Antigravity && !effort.is_empty())
        {
            return Err("the reasoning effort is not valid");
        }
        Ok(Self {
            runtime,
            model: model.into(),
            effort: effort.into(),
        })
    }

    /// `command` with this model and effort in place of its own.
    pub(crate) fn applied_to(&self, command: &[String], mode: RuntimeMode) -> Vec<String> {
        let mut next = if command.is_empty() {
            // Chet starts Codex and Claude from the bare program.
            match self.runtime {
                ActorRuntime::Codex | ActorRuntime::Claude => {
                    vec![self.runtime.wire_name().to_owned()]
                }
                runtime => cccc_runtime::default_command_for(runtime, mode),
            }
        } else {
            command.to_vec()
        };
        let tail = next
            .iter()
            .position(|arg| arg == "--")
            .map(|at| next.split_off(at))
            .unwrap_or_default();
        let mut kept = Vec::with_capacity(next.len() + 4);
        let mut args = next.into_iter().peekable();
        while let Some(arg) = args.next() {
            let (flag, inline) = match arg.split_once('=') {
                Some((flag, value)) => (flag, Some(value)),
                None => (arg.as_str(), None),
            };
            if self.chooses_model(flag, inline.or(args.peek().map(String::as_str))) {
                if inline.is_none() {
                    args.next();
                }
            } else {
                kept.push(arg);
            }
        }
        if !self.model.is_empty() {
            let flag = if self.runtime == ActorRuntime::Codex {
                "-m"
            } else {
                "--model"
            };
            kept.extend([flag.to_owned(), self.model.clone()]);
        }
        if !self.effort.is_empty() {
            kept.extend(if self.runtime == ActorRuntime::Codex {
                [
                    "-c".to_owned(),
                    format!("model_reasoning_effort={}", self.effort),
                ]
            } else {
                ["--effort".to_owned(), self.effort.clone()]
            });
        }
        kept.extend(tail);
        kept
    }

    fn chooses_model(&self, flag: &str, value: Option<&str>) -> bool {
        let Some(value) = value else { return false };
        match flag {
            "--model" => true,
            "-m" => self.runtime != ActorRuntime::Claude,
            "--effort" => self.runtime == ActorRuntime::Claude,
            "-c" | "--config" => {
                self.runtime == ActorRuntime::Codex
                    && value
                        .split_once('=')
                        .is_some_and(|(key, _)| key.trim() == "model_reasoning_effort")
            }
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn applied(runtime: ActorRuntime, model: &str, effort: &str, command: &str) -> String {
        let command: Vec<String> = command.split_whitespace().map(str::to_owned).collect();
        SessionModel::new(runtime, model, effort)
            .expect("choice")
            .applied_to(&command, RuntimeMode::Default)
            .join(" ")
    }

    #[test]
    fn a_choice_replaces_only_the_model_and_effort() {
        use ActorRuntime::{Antigravity, Claude, Codex};
        for (runtime, model, effort, command, expected) in [
            (
                Codex,
                "b",
                "low",
                "codex -m a -c model_reasoning_effort=high -c x=1 --search",
                "codex -c x=1 --search -m b -c model_reasoning_effort=low",
            ),
            (
                Codex,
                "",
                "",
                "codex --model=a --config=x=1",
                "codex --config=x=1",
            ),
            (Codex, "b", "", "codex -- -m a", "codex -m b -- -m a"),
            (Codex, "b", "", "", "codex -m b"),
            (
                Claude,
                "opus",
                "max",
                "claude --effort low --verbose",
                "claude --verbose --model opus --effort max",
            ),
            (
                Antigravity,
                "neon-low",
                "",
                "",
                "agy --dangerously-skip-permissions --model neon-low",
            ),
        ] {
            assert_eq!(applied(runtime, model, effort, command), expected);
        }
    }

    #[test]
    fn a_choice_cannot_carry_another_option() {
        for (runtime, model, effort) in [
            (ActorRuntime::Codex, "--search", ""),
            (ActorRuntime::Codex, "a b", ""),
            (ActorRuntime::Claude, "opus", "-x"),
            (ActorRuntime::Claude, "opus", "high low"),
            (ActorRuntime::Antigravity, "neon", "high"),
            (ActorRuntime::Grok, "grok", ""),
        ] {
            assert!(
                SessionModel::new(runtime, model, effort).is_err(),
                "{model}"
            );
        }
    }
}
