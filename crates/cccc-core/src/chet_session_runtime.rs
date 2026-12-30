//! The Runtime one Chet session uses instead of the one in the Chet's settings: either a
//! Runtime started the default way, or a Runtime Profile.
use crate::{
    HomeLayout,
    chet_sessions::{self, Session},
    codex_voice_settings as settings,
};
use cccc_contracts::{ActorRuntime, AgentRuntimeSettings};
use std::{collections::BTreeMap, io};

#[derive(Debug, thiserror::Error)]
pub enum Refused {
    #[error("this Runtime cannot run a Chet session: {0}")]
    Invalid(String),
    #[error("this Runtime Profile does not exist")]
    ProfileMissing,
    #[error("this Runtime is not installed on this computer")]
    NotInstalled,
}

/// A Runtime started the default way, in the mode Chet needs.
pub fn plain(runtime: ActorRuntime) -> AgentRuntimeSettings {
    AgentRuntimeSettings {
        runtime,
        runtime_mode: settings::default_runtime_mode(runtime),
        ..Default::default()
    }
}

/// Whether a session can be given `choice`. Nothing is started.
pub fn check(home: &HomeLayout, choice: &AgentRuntimeSettings) -> Result<(), Refused> {
    check_in_path(home, choice, None)
}

fn check_in_path(
    home: &HomeLayout,
    choice: &AgentRuntimeSettings,
    path: Option<&str>,
) -> Result<(), Refused> {
    let invalid = |error: io::Error| Refused::Invalid(error.to_string());
    let choice = settings::normalize(choice.clone()).map_err(invalid)?;
    // Without the session: its model must not matter here.
    let resolved = settings::resolve_existing(&home.main_session(), &choice, &BTreeMap::new())
        .map_err(|error| match error.kind() {
            io::ErrorKind::NotFound if choice.uses_profile() => Refused::ProfileMissing,
            _ => invalid(error),
        })?;
    let path = resolved
        .environment
        .get("PATH")
        .map(String::as_str)
        .or(path);
    let command = if resolved.command.is_empty() {
        cccc_runtime::default_command_for(resolved.runtime, resolved.runtime_mode)
    } else {
        resolved.command
    };
    let installed = (choice.command.is_empty()
        && resolved.runtime == ActorRuntime::Qoder
        && cccc_runtime::qoder_executable(path).is_some())
        || command.first().is_some_and(|program| {
            cccc_runtime::resolve_executable_in_path(program, path).is_some()
        });
    if installed {
        Ok(())
    } else {
        Err(Refused::NotInstalled)
    }
}

/// The session `home` is scoped to; none for a main one or one that is gone.
pub(crate) fn session(home: &HomeLayout) -> io::Result<Option<Session>> {
    let Some(id) = home.session() else {
        return Ok(None);
    };
    match chet_sessions::get(home, id) {
        Ok(session) => Ok(Some(session)),
        Err(chet_sessions::Error::NotFound) => Ok(None),
        Err(chet_sessions::Error::Io(error)) => Err(error),
        Err(error) => Err(io::Error::other(error)),
    }
}

pub(crate) fn chosen(home: &HomeLayout) -> io::Result<Option<AgentRuntimeSettings>> {
    Ok(session(home)?.and_then(|session| session.runtime))
}

/// The Chet's private environment may hold one provider's keys. A session gets it only
/// where it runs the very Runtime it was entered for.
pub(crate) fn shares_environment(chet: &AgentRuntimeSettings, own: &AgentRuntimeSettings) -> bool {
    !chet.uses_profile() && !own.uses_profile() && chet.runtime == own.runtime
}

#[cfg(test)]
#[path = "chet_session_runtime_tests.rs"]
mod tests;
