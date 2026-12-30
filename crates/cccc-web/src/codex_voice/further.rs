//! One manager for each of the user's further Chets, and for each session of any Chet but
//! its main one. The first Chet's manager keeps them, so a Web restart, update or shutdown
//! that prepares it prepares every one.
use super::restart::VoiceGateError;
use super::*;
use crate::api::ApiError;
use anyhow::Result;
use std::collections::BTreeMap;

/// By `HomeLayout::chet_key`.
pub(super) type Managers = BTreeMap<String, Arc<CodexVoiceSessions>>;
pub(super) type Further = Arc<StdMutex<Managers>>;

/// The sessions of `home`'s Chet but its main one. For a clone of a Group's member they are
/// the clones of every Group: those run beside the Chets and share their own places.
pub(super) fn side_sessions(
    managers: &Managers,
    home: &HomeLayout,
) -> Vec<(HomeLayout, Arc<CodexVoiceSessions>)> {
    managers
        .iter()
        .filter_map(|(key, sessions)| Some((home.for_chet_key(key)?, Arc::clone(sessions))))
        .filter(|(side, _)| {
            side.session().is_some()
                && side.chet() == home.chet()
                && side.clone_group().is_some() == home.clone_group().is_some()
        })
        .collect()
}

impl CodexVoiceSessions {
    fn further_chets(&self) -> Vec<Arc<CodexVoiceSessions>> {
        self.further
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .values()
            .cloned()
            .collect()
    }

    /// Where the first Chet's manager keeps the others; `None` once it is gone.
    pub(super) fn family(&self) -> Option<Further> {
        match &self.kept_in {
            Some(kept_in) => kept_in.upgrade(),
            None => Some(Arc::clone(&self.further)),
        }
    }

    pub(super) fn own_side_sessions(
        &self,
        home: &HomeLayout,
    ) -> Vec<(HomeLayout, Arc<CodexVoiceSessions>)> {
        self.family().map_or_else(Vec::new, |family| {
            let family = family
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            side_sessions(&family, home)
        })
    }

    /// The manager of this Chet session if it has been used since Web started.
    pub(crate) fn known(&self, home: &HomeLayout) -> Option<Arc<CodexVoiceSessions>> {
        self.further
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(&home.chet_key()?)
            .cloned()
    }

    /// The manager of the Chet session that `home` is scoped to.
    pub(crate) async fn further(
        &self,
        home: &HomeLayout,
    ) -> Result<Arc<CodexVoiceSessions>, VoiceGateError> {
        let id = home.chet_key().ok_or(VoiceGateError::Restarting)?;
        let (sessions, added) = {
            let mut further = self
                .further
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            // Checked under the lock: closing first and then listing misses none.
            if self.ensure_open().is_err() {
                return Err(VoiceGateError::Restarting);
            }
            match further.get(&id) {
                Some(sessions) => (Arc::clone(sessions), false),
                None => {
                    // Also under the lock: deleting takes a Chet off the list before it
                    // drops the manager here, so a late request cannot bring one back.
                    if cccc_core::chets::scoped(home).is_err() {
                        return Err(VoiceGateError::ChetGone);
                    }
                    if let Some(session) = home.session()
                        && cccc_core::chet_sessions::get(home, session).is_err()
                    {
                        return Err(VoiceGateError::ChetSessionGone);
                    }
                    let sessions = Arc::new(Self {
                        kept_in: Some(Arc::downgrade(&self.further)),
                        ..Self::with_process_recovery(self.process_recovery.clone())
                    });
                    sessions.daemon_owned.store(true, Ordering::Release);
                    further.insert(id, Arc::clone(&sessions));
                    (sessions, true)
                }
            }
        };
        if added {
            sessions.attach_held_chet(home).await;
        }
        Ok(sessions)
    }

    /// Reconnect to every further Chet and session that kept running without this Web.
    pub(crate) async fn attach_further_chets(&self, home: &HomeLayout) {
        let chets = match cccc_core::chets::list(home) {
            Ok(chets) => chets,
            Err(error) => {
                tracing::warn!(%error, "the list of Chets could not be read");
                Vec::new()
            }
        };
        self.attach_side_sessions(home).await;
        for chet in chets {
            let home = home.for_chet(&chet.id);
            let _ = self.further(&home).await;
            self.attach_side_sessions(&home).await;
        }
    }

    /// Reconnect to every clone of a Group's member that kept running, and finish the
    /// deletions that a restart interrupted.
    pub(crate) async fn attach_group_clones(&self, home: &HomeLayout) {
        let groups = match cccc_core::group_clones::groups(home) {
            Ok(groups) => groups,
            Err(error) => {
                tracing::warn!(%error, "the clones of Group members could not be read");
                return;
            }
        };
        for group in groups {
            let deleted = cccc_core::group_clones::group_is_gone(home, &group);
            let home = home.for_group_clones(&group);
            if deleted {
                if let Err(error) = self.remove_orphans(&home, &group).await {
                    tracing::warn!(%error, "the clones of a deleted Group remain");
                }
                continue;
            }
            self.attach_side_sessions(&home).await;
            let sessions = cccc_core::chet_sessions::list(&home).map(|(_, sessions)| sessions);
            for session in sessions.unwrap_or_default() {
                if session.deleting
                    && let Err(error) = self.remove_clone(&home.for_session(session.id)).await
                {
                    tracing::warn!(?error, "a clone is not deleted yet");
                }
            }
        }
    }

    /// Clones whose Group was deleted while they could not be.
    async fn remove_orphans(&self, home: &HomeLayout, group: &str) -> Result<()> {
        for session in cccc_core::chet_sessions::list(home)?.1 {
            let home = home.for_session(session.id);
            if let Ok(manager) = self.further(&home).await {
                manager.sleep_chet(&home, true).await?;
            }
            cccc_daemon::experimental_codex_voice::remove_claude_chet_settings(&home)?;
        }
        Ok(cccc_core::group_clones::purge(home, group)?)
    }

    /// Stop a clone of a Group's member and delete everything CCCC kept of it. `false`:
    /// there is none. After a failure it is still listed, takes no message and can be
    /// deleted again.
    pub(crate) async fn remove_clone(&self, home: &HomeLayout) -> Result<bool, ApiError> {
        let failed = |error: String| {
            tracing::warn!(%error, "a clone could not be deleted");
            ApiError::unavailable(
                "group_clone_delete_failed",
                "This clone is not deleted yet. Please try again.",
            )
        };
        let id = home
            .session()
            .ok_or_else(|| failed("a clone needs a session".into()))?;
        let sessions = self.clone();
        let home = home.clone();
        // Finish even if the browser disconnects.
        tokio::spawn(async move {
            if !cccc_core::group_clones::begin_delete(&home, id)
                .map_err(|error| failed(error.to_string()))?
            {
                return Ok(false);
            }
            let manager = sessions
                .further(&home)
                .await
                .map_err(VoiceGateError::into_api_error)?;
            manager
                .sleep_chet(&home, true)
                .await
                .map_err(|error| failed(error.to_string()))?;
            cccc_daemon::experimental_codex_voice::remove_claude_chet_settings(&home)
                .map_err(|error| failed(error.to_string()))?;
            cccc_core::group_clones::finish_delete(&home, id)
                .map_err(|error| failed(error.to_string()))?;
            sessions
                .further
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(&home.chet_key().unwrap_or_default());
            Ok(true)
        })
        .await
        .map_err(|error| failed(error.to_string()))?
    }

    async fn attach_side_sessions(&self, home: &HomeLayout) {
        match cccc_core::chet_sessions::list(home) {
            Ok((_, sessions)) => {
                for session in sessions.iter().filter(|session| !session.archived) {
                    let _ = self.further(&home.for_session(session.id)).await;
                }
            }
            Err(error) => tracing::warn!(%error, "the sessions of a Chet could not be read"),
        }
    }

    /// Stop a further Chet and take it off the list. Its folder and conversation stay.
    pub(crate) async fn remove_further(&self, home: &HomeLayout) -> Result<(), ApiError> {
        let sessions = self
            .further(home)
            .await
            .map_err(VoiceGateError::into_api_error)?;
        // Its other sessions first: once it is off the list nothing leads to them.
        sessions.stop_chet(home).await?;
        let id = home.chet().unwrap_or_default().to_owned();
        let removed = id.clone();
        sessions
            .stop_chet_then(home, move |home| {
                // Its secrets go first: a failure leaves it on the list to try again.
                remove_claude_settings(home)
                    .and_then(|()| cccc_core::chets::remove(home, &removed))
                    .map_err(|error| {
                        tracing::warn!(%error, "a Chet could not be removed");
                        ApiError::unavailable(
                            "chet_remove_failed",
                            "The Chet could not be deleted.",
                        )
                    })
            })
            .await?;
        let mut further = self
            .further
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for (side, _) in side_sessions(&further, home) {
            further.remove(&side.chet_key().unwrap_or_default());
        }
        further.remove(&id);
        Ok(())
    }

    pub(super) async fn prepare_further_restart(&self) -> Result<(), VoiceGateError> {
        for sessions in self.further_chets() {
            // Each further Chet keeps none of its own, so this does not recurse further.
            if let Err(error) = Box::pin(sessions.prepare_web_restart()).await {
                self.cancel_further_restart();
                return Err(error);
            }
        }
        Ok(())
    }

    pub(super) fn cancel_further_restart(&self) {
        for sessions in self.further_chets() {
            sessions.cancel_prepared_restart();
        }
    }

    pub(super) async fn shutdown_further(&self) -> Result<()> {
        let mut result = Ok(());
        for sessions in self.further_chets() {
            if let Err(error) = Box::pin(sessions.shutdown()).await {
                result = Err(error);
            }
        }
        result
    }
}

fn remove_claude_settings(home: &HomeLayout) -> std::io::Result<()> {
    use cccc_daemon::experimental_codex_voice::remove_claude_chet_settings;
    for session in cccc_core::chet_sessions::list(home)?.1 {
        remove_claude_chet_settings(&home.for_session(session.id))?;
    }
    remove_claude_chet_settings(home)
}
