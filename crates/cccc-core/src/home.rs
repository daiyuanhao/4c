use directories::BaseDirs;
use std::fs;
use std::path::{Path, PathBuf};
use thiserror::Error;

const MARKER: &str = ".cccc-rust-v1";

#[derive(Debug, Error)]
pub enum HomeError {
    #[error("cannot determine the current user's home directory")]
    MissingUserHome,
    #[error("refusing non-empty directory that is not a CCCC home: {0}")]
    UnmarkedDirectory(PathBuf),
    #[error("failed to access CCCC home {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HomeLayout {
    root: PathBuf,
    chet: Option<String>,
    session: Option<uuid::Uuid>,
    clone_group: Option<String>,
}

/// A CCCC context variable (CCCC_HOME, CCCC_GROUP_ID or CCCC_ACTOR_ID) as this
/// process received it. Two exact values are reserved as the variable's own
/// unresolved placeholder and count as unset, for an MCP server started outside
/// a CCCC member, where the variable is not defined: Cursor passes
/// `${env:NAME}` verbatim, and Auggie expands the `${NAME:-$NAME}` that CCCC
/// registers to `$NAME`. Any other value, even one containing either text, is
/// kept. Callers keep their own rules for empty values.
pub fn context_var_os(name: &str) -> Option<std::ffi::OsString> {
    without_own_placeholder(name, std::env::var_os(name))
}

fn without_own_placeholder(
    name: &str,
    value: Option<std::ffi::OsString>,
) -> Option<std::ffi::OsString> {
    value.filter(|value| {
        *value != std::ffi::OsString::from(format!("${{env:{name}}}"))
            && *value != std::ffi::OsString::from(format!("${name}"))
    })
}

/// [`context_var_os`] for a value that must be Unicode text.
pub fn context_var(name: &str) -> Option<String> {
    context_var_os(name)?.into_string().ok()
}

impl HomeLayout {
    pub fn resolve() -> Result<Self, HomeError> {
        let base = BaseDirs::new().ok_or(HomeError::MissingUserHome)?;
        let configured = context_var_os("CCCC_HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| base.home_dir().join(".cccc"));
        Self::from_path_with_user_home(configured, base.home_dir())
    }

    pub fn from_path(path: impl Into<PathBuf>) -> Result<Self, HomeError> {
        let base = BaseDirs::new().ok_or(HomeError::MissingUserHome)?;
        Self::from_path_with_user_home(path.into(), base.home_dir())
    }

    fn from_path_with_user_home(path: PathBuf, user_home: &Path) -> Result<Self, HomeError> {
        let root = absolute(expand_tilde(path, user_home))?;
        Ok(Self {
            root,
            chet: None,
            session: None,
            clone_group: None,
        })
    }

    pub fn initialize(&self) -> Result<(), HomeError> {
        if self.marker().is_file() && self.daemon_dir().is_dir() && self.groups_dir().is_dir() {
            return Ok(());
        }
        if self.root.exists() && !self.marker().exists() {
            let mut entries = fs::read_dir(&self.root).map_err(|source| self.io(source))?;
            if entries.next().is_some() && !self.is_existing_home() {
                return Err(HomeError::UnmarkedDirectory(self.root.clone()));
            }
        }
        for path in self.layout_dirs() {
            fs::create_dir_all(&path).map_err(|source| self.io(source))?;
        }
        if !self.marker().exists() {
            fs::write(self.marker(), b"CCCC Rust home v1\n").map_err(|source| self.io(source))?;
        }
        Ok(())
    }

    /// The directories a first initialization creates, in order. groups/ comes before
    /// daemon/: `is_existing_home` recognizes a root holding groups/, so a concurrent
    /// first initialization (two setups, or setup and the daemon) only ever finds an
    /// empty root or a recognized one.
    fn layout_dirs(&self) -> [PathBuf; 3] {
        [self.root.clone(), self.groups_dir(), self.daemon_dir()]
    }

    /// The same home, as one of the user's further Chets sees it. See `chets`.
    #[must_use]
    pub fn for_chet(&self, id: &str) -> Self {
        Self {
            root: self.root.clone(),
            chet: Some(id.to_owned()),
            session: None,
            clone_group: None,
        }
    }

    /// The same home, without any scope.
    #[must_use]
    pub fn root_layout(&self) -> Self {
        Self {
            root: self.root.clone(),
            chet: None,
            session: None,
            clone_group: None,
        }
    }

    /// The same home, as the private clones of one Group's members see it. `for_session`
    /// names one of them. See `group_clones`.
    #[must_use]
    pub fn for_group_clones(&self, group_id: &str) -> Self {
        Self {
            clone_group: Some(group_id.to_owned()),
            ..self.root_layout()
        }
    }

    /// The Group whose clones this home is scoped to; None is a Chet.
    #[must_use]
    pub fn clone_group(&self) -> Option<&str> {
        self.clone_group.as_deref()
    }

    /// The same Chet, in one of its other sessions. See `chet_sessions`.
    #[must_use]
    pub fn for_session(&self, id: uuid::Uuid) -> Self {
        Self {
            session: Some(id),
            ..self.clone()
        }
    }

    /// The same Chet, in its main session.
    #[must_use]
    pub fn main_session(&self) -> Self {
        Self {
            session: None,
            ..self.clone()
        }
    }

    /// Which of the Chet's other sessions this home is scoped to; None is its main one.
    #[must_use]
    pub fn session(&self) -> Option<uuid::Uuid> {
        self.session
    }

    /// Whether this is the first Chet's main session, the only one that Groups,
    /// private IM chats and voice reach.
    #[must_use]
    pub fn is_first_chet(&self) -> bool {
        self.chet.is_none() && self.session.is_none() && self.clone_group.is_none()
    }

    /// Names a running Chet session on this instance: `ops`, `ops/<session>` or
    /// `/<session>`; a clone is `@<group>/<session>`. None is the first Chet's main session.
    #[must_use]
    pub fn chet_key(&self) -> Option<String> {
        let clones = self.clone_group.as_ref().map(|group| format!("@{group}"));
        let chet = clones.as_deref().or(self.chet.as_deref());
        match self.session {
            None => chet.map(str::to_owned),
            Some(session) => Some(format!("{}/{session}", chet.unwrap_or_default())),
        }
    }

    /// The scope a [`chet_key`](Self::chet_key) names, whether or not it still exists.
    #[must_use]
    pub fn for_chet_key(&self, key: &str) -> Option<Self> {
        let (chet, session) = match key.split_once('/') {
            None => (key, None),
            Some((chet, session)) => {
                let id = uuid::Uuid::parse_str(session).ok()?;
                (chet, (id.to_string() == session).then_some(id).map(Some)?)
            }
        };
        if let Some(group) = chet.strip_prefix('@') {
            crate::group::validate_group_id(group).ok()?;
            return Some(self.for_group_clones(group).for_session(session?));
        }
        if !(crate::chets::valid_id(chet) || (chet.is_empty() && session.is_some())) {
            return None;
        }
        Some(Self {
            root: self.root.clone(),
            chet: (!chet.is_empty()).then(|| chet.to_owned()),
            session,
            clone_group: None,
        })
    }

    /// Which further Chet this home is scoped to; None is the first Chet.
    #[must_use]
    pub fn chet(&self) -> Option<&str> {
        self.chet.as_deref()
    }

    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }
    #[must_use]
    pub fn daemon_dir(&self) -> PathBuf {
        self.root.join("daemon")
    }
    #[must_use]
    pub fn acp_plugins_dir(&self) -> PathBuf {
        self.root.join("acp-plugins")
    }
    #[must_use]
    pub fn groups_dir(&self) -> PathBuf {
        self.root.join("groups")
    }
    #[must_use]
    pub fn registry_path(&self) -> PathBuf {
        self.root.join("registry.json")
    }
    #[must_use]
    pub fn marker(&self) -> PathBuf {
        self.root.join(MARKER)
    }

    fn is_existing_home(&self) -> bool {
        self.root.join(".initialized").is_file()
            || self.registry_path().is_file()
            || self.groups_dir().is_dir()
    }

    fn io(&self, source: std::io::Error) -> HomeError {
        HomeError::Io {
            path: self.root.clone(),
            source,
        }
    }
}

fn expand_tilde(path: PathBuf, user_home: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if raw == "~" {
        return user_home.to_path_buf();
    }
    raw.strip_prefix("~/")
        .map_or(path.clone(), |tail| user_home.join(tail))
}

fn absolute(path: PathBuf) -> Result<PathBuf, HomeError> {
    if path.is_absolute() {
        return Ok(path);
    }
    std::env::current_dir()
        .map(|cwd| cwd.join(path))
        .map_err(|source| HomeError::Io {
            path: PathBuf::from("."),
            source,
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_context_variables_own_unresolved_placeholder_counts_as_unset() {
        use std::ffi::OsString;
        let value = |text: &str| Some(OsString::from(text));
        for placeholder in ["${env:CCCC_HOME}", "$CCCC_HOME"] {
            assert_eq!(
                without_own_placeholder("CCCC_HOME", value(placeholder)),
                None
            );
        }
        assert_eq!(without_own_placeholder("CCCC_HOME", None), None);
        for kept in [
            "/srv/cccc",
            "",
            "${env:CCCC_GROUP_ID}",
            "${env:CCCC_HOME}/x",
            "$CCCC_GROUP_ID",
            "./$CCCC_HOME",
            "/tmp/$CCCC_HOME",
            "$CCCC_HOME ",
            "${CCCC_HOME:-$CCCC_HOME}",
        ] {
            assert_eq!(
                without_own_placeholder("CCCC_HOME", value(kept)),
                value(kept)
            );
        }
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStringExt;
            for bytes in [&b"/srv/\xffhome"[..], &b"$CCCC_HOME\xff"[..]] {
                let path = OsString::from_vec(bytes.to_vec());
                assert_eq!(
                    without_own_placeholder("CCCC_HOME", Some(path.clone())),
                    Some(path)
                );
            }
        }
    }

    #[test]
    fn every_step_of_a_first_initialization_is_accepted_by_a_concurrent_one() {
        let temp = tempfile::tempdir().expect("tempdir");
        for steps in 1..=3 {
            let root = temp.path().join(format!("rust-home-{steps}"));
            let home = HomeLayout::from_path(&root).expect("layout");
            for path in &home.layout_dirs()[..steps] {
                fs::create_dir_all(path).expect("partial layout");
            }
            home.initialize()
                .unwrap_or_else(|error| panic!("after {steps} of the steps: {error}"));
            assert!(root.join(MARKER).is_file());
        }
    }
}
