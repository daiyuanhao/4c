//! How many sessions of one Chet run at the same time, and putting them to sleep.
//! A sleeping session keeps its conversation; its next message starts it again.
use super::analyst_settings::ModelRejected;
use super::chet_lifecycle::ChetAdmissionGate;
use super::*;
use crate::api::ApiError;
use anyhow::Result;
use cccc_daemon::experimental_codex_voice::LiveSwitch;

/// Besides the main session, which always has its own place.
const MAX_AWAKE: usize = 3;

static LAST_USE: AtomicU64 = AtomicU64::new(0);

/// Holds a session's place from its admission until its Runtime runs. The main session
/// needs none.
pub(crate) struct ChetSlot(Option<Arc<AtomicUsize>>);

impl Drop for ChetSlot {
    fn drop(&mut self) {
        if let Some(waking) = &self.0 {
            waking.fetch_sub(1, Ordering::AcqRel);
        }
    }
}

impl CodexVoiceSessions {
    fn awake(&self) -> bool {
        self.waking.load(Ordering::Acquire) > 0
            || self
                .registration_owner
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .strong_count()
                > 0
    }

    /// Keep the place of a session whose Runtime is about to be replaced.
    pub(super) fn keep_chet_slot(&self) -> ChetSlot {
        self.waking.fetch_add(1, Ordering::AcqRel);
        ChetSlot(Some(Arc::clone(&self.waking)))
    }

    /// Reserve a place for the session `home` is scoped to, putting the idle session that
    /// was used longest ago to sleep if there is none left.
    pub(crate) async fn claim_chet_slot(
        &self,
        home: &HomeLayout,
    ) -> Result<ChetSlot, ChetAdmissionGate> {
        let Some(key) = home.chet_key().filter(|_| home.session().is_some()) else {
            return Ok(ChetSlot(None));
        };
        chet_lifecycle::require_session_open(home)?;
        // It follows the Chet's settings: idle, it simply starts again with the new ones.
        if self.chet_needs_restart() && !self.sleep_chet(home, false).await.unwrap_or(false) {
            return Err(ChetAdmissionGate::RestartRequired);
        }
        // Each pass frees at most one place, and another session may take it.
        for _ in 0..=MAX_AWAKE {
            let others = {
                let family = self.family().ok_or(ChetAdmissionGate::Stopped)?;
                // Counting and reserving under one lock: two sessions cannot both take the last.
                let family = family.lock().unwrap_or_else(|error| error.into_inner());
                let mut others = further::side_sessions(&family, home);
                others.retain(|(home, sessions)| {
                    home.chet_key().as_deref() != Some(&key) && sessions.awake()
                });
                if others.len() < MAX_AWAKE {
                    self.last_used.store(
                        LAST_USE.fetch_add(1, Ordering::Relaxed) + 1,
                        Ordering::Release,
                    );
                    return Ok(self.keep_chet_slot());
                }
                others
            };
            if !sleep_one(others).await {
                break;
            }
        }
        Err(ChetAdmissionGate::SessionLimit)
    }

    /// Stop this session's Runtime and keep its conversation. Unless `force`, only when
    /// nothing is running, waiting or asking for permission; `false` means it is still awake.
    pub(super) async fn sleep_chet(&self, home: &HomeLayout, force: bool) -> Result<bool> {
        let (_cleanup, mut state) = if force {
            let cleanup = self.cleanup_gate.lock().await;
            self.reconnect(home).await?;
            (cleanup, self.state.lock().await)
        } else {
            let Ok(cleanup) = self.cleanup_gate.try_lock() else {
                return Ok(false);
            };
            let Ok(state) = self.state.try_lock() else {
                return Ok(false);
            };
            (cleanup, state)
        };
        if force {
            // Inputs still waiting for this session must not start it again.
            self.chet_admission_epoch.fetch_add(1, Ordering::AcqRel);
            self.chet_confirmation.close();
            state.fresh_start = None;
        }
        let Some(owner) = state.analyst.clone() else {
            return Ok(true);
        };
        if owner.analyst.holder_gone() {
            self.set_chet_owner(&mut state, None);
            return Ok(true);
        }
        if !force {
            let preparing = !self
                .chet_preparing
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .is_empty();
            if preparing
                || self.waking.load(Ordering::Acquire) > 0
                || !owner.analyst.permissions().is_empty()
                || owner.analyst.is_busy_for_replacement().await
            {
                return Ok(false);
            }
        }
        self.retire_chet_owner(home, &mut state, true).await?;
        Ok(true)
    }

    /// Stop every session of this Chet but its main one.
    pub(super) async fn stop_side_sessions(&self, home: &HomeLayout) -> Result<()> {
        let stops: Vec<_> = self
            .own_side_sessions(home)
            .into_iter()
            .map(|(home, sessions)| {
                tokio::spawn(async move { sessions.sleep_chet(&home, true).await })
            })
            .collect();
        let mut result = Ok(());
        for stop in stops {
            if let Err(error) = stop
                .await
                .map_err(anyhow::Error::from)
                .and_then(|slept| slept)
            {
                result = Err(error);
            }
        }
        result
    }

    /// Let idle sessions start again with what the main one was just given: all of them
    /// after a restart, otherwise those the new settings differ for. Busy ones finish first.
    pub(crate) fn refresh_side_sessions(&self, home: &HomeLayout, restarted: bool) {
        for (home, sessions) in self.own_side_sessions(home) {
            tokio::spawn(async move {
                if !restarted
                    && sessions.chet_needs_restart()
                    && matches!(
                        sessions.follow_saved_model(&home).await,
                        LiveSwitch::Applied { .. }
                    )
                {
                    return;
                }
                if (restarted || sessions.chet_needs_restart())
                    && let Err(error) = sessions.sleep_chet(&home, false).await
                {
                    tracing::warn!(%error, "a Chet session could not go to sleep");
                }
            });
        }
    }

    /// Use the model just saved for the session `home` is scoped to: at once if its
    /// Runtime can, otherwise from its next message. `false` means that it is working and
    /// `discard_current_work` was not given; the model is not in use then.
    pub(crate) async fn use_session_model(
        &self,
        home: &HomeLayout,
        discard_current_work: bool,
    ) -> Result<bool> {
        if !self.chet_needs_restart() {
            return Ok(true);
        }
        match self.follow_saved_model(home).await {
            LiveSwitch::Applied { .. } => Ok(true),
            LiveSwitch::Rejected { message } => Err(ModelRejected(message).into()),
            LiveSwitch::NeedsRestart { .. } => self.sleep_chet(home, discard_current_work).await,
        }
    }

    /// Stop the session `home` is scoped to; its next message starts it again.
    pub(crate) async fn stop_chet_session(&self, home: &HomeLayout) -> Result<(), ApiError> {
        let sessions = self.clone();
        let home = home.clone();
        // Finish even if the browser disconnects.
        let slept = tokio::spawn(async move { sessions.sleep_chet(&home, true).await }).await;
        match slept {
            Ok(Ok(_)) => Ok(()),
            _ => Err(ApiError::unavailable(
                "chet_stop_failed",
                "This session has not finished stopping. Please try again.",
            )),
        }
    }
}

async fn sleep_one(mut awake: Vec<(HomeLayout, Arc<CodexVoiceSessions>)>) -> bool {
    awake.sort_by_key(|(_, sessions)| sessions.last_used.load(Ordering::Acquire));
    for (home, sessions) in awake {
        match sessions.sleep_chet(&home, false).await {
            Ok(true) => return true,
            Ok(false) => {}
            Err(error) => tracing::warn!(%error, "a Chet session could not go to sleep"),
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn member_clone(home: &HomeLayout, number: usize) -> HomeLayout {
        let store = cccc_core::GroupStore::new(home.clone()).expect("store");
        let group = store.create(&format!("Group {number}"), "").expect("group");
        let group = group.group_id;
        let folder = home.root().join(format!("project-{number}"));
        std::fs::create_dir(&folder).expect("folder");
        let scope = cccc_core::scope::detect(&folder).expect("scope");
        cccc_core::group_scope::attach(&store, &group, scope).expect("attach");
        store
            .mutate(&group, |document| {
                document.actors.push(cccc_contracts::Actor::new("lead"));
                Ok(())
            })
            .expect("member");
        let mut event = cccc_contracts::Event::new("chat.message", &group);
        event.by = "lead".into();
        event.data.insert("text".into(), "hi".into());
        cccc_core::ledger::append(&store.ledger_path(&group).expect("ledger"), &event)
            .expect("append");
        let id = uuid::Uuid::new_v4();
        cccc_core::group_clones::create(home, &group, id, &event.id, "").expect("clone");
        home.for_group_clones(&group).for_session(id)
    }

    #[tokio::test]
    async fn one_more_session_than_can_run_waits_for_a_place() {
        let temp = tempfile::tempdir().expect("temporary home");
        let home = HomeLayout::from_path(temp.path()).expect("home");
        home.initialize().expect("initialize home");
        let root = CodexVoiceSessions::default();
        let mut held = Vec::new();
        for _ in 0..=MAX_AWAKE {
            let id = uuid::Uuid::new_v4();
            cccc_core::chet_sessions::create(&home, id, "", None).expect("session");
            let side = home.for_session(id);
            let sessions = root.further(&side).await.expect("manager");
            held.push(sessions.claim_chet_slot(&side).await);
        }
        assert!(matches!(
            held.pop(),
            Some(Err(ChetAdmissionGate::SessionLimit))
        ));
        assert!(held.iter().all(Result::is_ok));
        assert!(
            root.claim_chet_slot(&home).await.is_ok(),
            "main always runs"
        );

        let id = uuid::Uuid::new_v4();
        cccc_core::chet_sessions::create(&home, id, "", None).expect("session");
        let side = home.for_session(id);
        let sessions = root.further(&side).await.expect("manager");
        held.pop();
        assert!(sessions.claim_chet_slot(&side).await.is_ok());

        // Clones of Group members have places of their own, shared by all Groups.
        let mut clones = Vec::new();
        for number in 0..=MAX_AWAKE {
            let clone = member_clone(&home, number);
            let sessions = root.further(&clone).await.expect("manager");
            clones.push(sessions.claim_chet_slot(&clone).await);
        }
        assert!(matches!(
            clones.pop(),
            Some(Err(ChetAdmissionGate::SessionLimit))
        ));
        assert!(clones.iter().all(Result::is_ok));
    }
}
