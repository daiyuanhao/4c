//! One native confirmation covers only this local host and this exact target.
//! Kept in memory until install completes. Relaunch never replays an approval.
use super::{Offer, Page, STATUS, apply, local_offer, release_offer};
use crate::AppState;
use crate::config::WebRuntime;
use serde_json::Value;
use std::path::Path;
use std::time::Duration;
use tauri::{AppHandle, Manager};

#[derive(Clone, Copy, Debug, PartialEq)]
enum Source {
    Bundled,
    Standalone,
}

#[derive(Clone, Debug, PartialEq)]
pub(in crate::updater) struct Plan {
    base: String,
    runtime_id: String,
    from: String,
    target: String,
    source: Source,
}

// The shared launcher outlives the app. Only the actual bundled executable
// qualifies, never another checkout, CCCC_BIN override, or a process on 8848.
fn bundled_process(pid: u32, exe: &Path) -> bool {
    let Some(dir) = exe.parent().filter(|dir| dir.ends_with("Contents/MacOS")) else {
        return false;
    };
    let Ok(result) = std::process::Command::new("/bin/ps")
        .env_clear()
        .args(["-ww", "-p", &pid.to_string(), "-o", "comm="])
        .output()
    else {
        return false;
    };
    result.status.success()
        && std::str::from_utf8(&result.stdout)
            .is_ok_and(|name| Path::new(name.trim()) == dir.join("cccc"))
}

impl Source {
    async fn check(self, page: &Page) -> Option<Value> {
        let path = match self {
            Self::Bundled => "/api/v1/update/check?source=local",
            Self::Standalone => "/api/v1/update/check?source=release",
        };
        page.call("POST", path, None, Duration::from_secs(20)).await
    }

    fn eligible(self, result: &Value, from: &str, target: &str) -> bool {
        let check = &result["check"];
        if from == target || check["current"] != from {
            return false;
        }
        match self {
            Self::Bundled => {
                result["local_restart"] == true
                    && check["local"]["state"] == "current"
                    && check["local"]["version"] == from
                    && check["local"]["keep"]["allowed"] == true
            }
            Self::Standalone => {
                check["installation"] == "standalone"
                    && release_offer(result).is_some_and(|offer| offer.version == target)
            }
        }
    }
}

pub(in crate::updater) async fn plan(app: &AppHandle, target: &str) -> Option<Plan> {
    let page = Page::open(app)?;
    let runtime = app.state::<AppState>().sidecar.update_runtime().await?;
    if runtime.endpoint.base_url != page.base {
        return None;
    }
    let status = page
        .call("GET", STATUS, None, Duration::from_secs(5))
        .await?;
    let from = status["status"]["current"].as_str()?;
    if from.is_empty() || from == target || runtime.endpoint.version.as_deref() != Some(from) {
        return None;
    }
    let source = if status["in_place"] == true && status["status"]["installation"] == "standalone" {
        // Release capability alone is not a preview of this host's live agents.
        let current = Source::Bundled.check(&page).await?;
        if !Source::Bundled.eligible(&current, from, target) {
            return None;
        }
        Source::Standalone
    } else {
        if from != app.package_info().version.to_string() || status["local_restart"] != true {
            return None;
        }
        let pid = runtime.pid?;
        let exe = std::env::current_exe().ok()?;
        if !tokio::task::spawn_blocking(move || bundled_process(pid, &exe))
            .await
            .ok()?
        {
            return None;
        }
        Source::Bundled
    };
    let check = source.check(&page).await?;
    source.eligible(&check, from, target).then(|| Plan {
        base: page.base,
        runtime_id: runtime.runtime_id,
        source,
        from: from.into(),
        target: target.into(),
    })
}

impl Plan {
    fn matches(&self, runtime: &WebRuntime) -> bool {
        runtime.runtime_id == self.runtime_id && runtime.endpoint.base_url == self.base
    }

    fn candidate(&self, result: &Value) -> Option<Offer> {
        if result["check"]["current"] != self.from {
            return None;
        }
        let offer = match self.source {
            Source::Bundled => local_offer(result),
            Source::Standalone if result["check"]["installation"] == "standalone" => {
                release_offer(result)
            }
            Source::Standalone => None,
        }?;
        (offer.version == self.target && offer.keep).then_some(offer)
    }

    /// Run only after the signed app has been installed. For the bundled
    /// launcher this is the first moment the replacement file exists.
    pub(in crate::updater) async fn finish(&self, app: &AppHandle) -> Result<(), &'static str> {
        let state = app.state::<AppState>();
        let changed = "后台或可更新版本已变化，未切换。";
        let page = Page::open(app)
            .filter(|page| page.base == self.base)
            .ok_or(changed)?;
        if !state
            .sidecar
            .update_runtime()
            .await
            .is_some_and(|runtime| self.matches(&runtime))
        {
            return Err(changed);
        }
        let result = self.source.check(&page).await.ok_or(changed)?;
        let offer = self.candidate(&result).ok_or(changed)?;
        if !state
            .sidecar
            .update_runtime()
            .await
            .is_some_and(|runtime| self.matches(&runtime))
            || state.quitting.load(std::sync::atomic::Ordering::SeqCst)
        {
            return Err(changed);
        }
        apply(&page, &offer).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::ExternalCandidate;
    use serde_json::json;

    fn pair(source: Source) -> Plan {
        Plan {
            source,
            base: "http://127.0.0.1:9001".into(),
            runtime_id: "sample-host".into(),
            from: "1.2.0".into(),
            target: "1.3.0".into(),
        }
    }

    fn local(stage: &str, version: &str) -> Value {
        json!({"local_restart":true, "check":{"current":"1.2.0", "local":{
            "state":stage,"version":version,"source_id":"fixture", "token":"file",
            "keep":{"allowed":true}}}})
    }

    #[test]
    fn paired_local_requires_a_current_file_then_a_new_image_of_the_chosen_version() {
        let p = pair(Source::Bundled);
        let current = local("current", &p.from);
        assert!(p.source.eligible(&current, &p.from, &p.target));
        assert!(p.candidate(&current).is_none());
        let next = local("rebuilt", &p.target);
        assert!(!p.source.eligible(&next, &p.from, &p.target));
        let offer = p.candidate(&next).expect("matching replacement");
        assert_eq!(offer.start["mode"], "keep");
        assert_eq!(offer.start["source"], "local");
        assert!(p.candidate(&local("rebuilt", "1.4.0")).is_none());
        let mut blocked = next;
        blocked["check"]["local"]["keep"]["allowed"] = json!(false);
        assert!(p.candidate(&blocked).is_none());
        let mut refused = current;
        refused["check"]["local"]["keep"]["allowed"] = json!(false);
        assert!(!p.source.eligible(&refused, &p.from, &p.target));
    }

    #[test]
    fn paired_release_is_bound_to_the_original_version_and_installer() {
        let p = pair(Source::Standalone);
        let r = json!({"in_place":true,"release_keep":true,"check":{"installation":"standalone",
            "current":"1.2.0","latest":"1.3.0","status":"newer"}});
        assert!(p.source.eligible(&r, &p.from, &p.target));
        assert_eq!(p.candidate(&r).expect("same release").start["mode"], "keep");
        for (path, value) in [
            ("/check/installation", json!("unmanaged")),
            ("/check/current", json!("1.1.0")),
            ("/check/latest", json!("1.4.0")),
            ("/check/status", json!("channel_switch")),
            ("/in_place", json!(false)),
            ("/release_keep", json!(false)),
        ] {
            let mut changed = r.clone();
            *changed.pointer_mut(path).expect("field") = value;
            assert!(!p.source.eligible(&changed, &p.from, &p.target));
            assert!(p.candidate(&changed).is_none());
        }
        assert!(p.candidate(&local("rebuilt", &p.target)).is_none());
    }

    #[test]
    fn same_port_does_not_grant_a_different_backend_the_approval() {
        let p = pair(Source::Bundled);
        let mut current = WebRuntime {
            endpoint: ExternalCandidate {
                base_url: p.base.clone(),
                version: Some(p.from.clone()),
            },
            pid: None,
            runtime_id: p.runtime_id.clone(),
            proof_key: String::new(),
        };
        assert!(p.matches(&current));
        current.endpoint.base_url = "http://localhost:9002".into();
        assert!(!p.matches(&current));
        current.endpoint.base_url.clone_from(&p.base);
        current.runtime_id = "replacement".into();
        assert!(!p.matches(&current));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn only_the_sibling_program_in_the_app_bundle_counts() {
        use std::process::Command;
        let tmp = std::env::temp_dir().join(format!("4C-pair-test-{}", std::process::id()));
        std::fs::create_dir(&tmp).expect("new fixture");
        let dir = tmp.join("Sample 4C.app/Contents/MacOS");
        std::fs::create_dir_all(&dir).expect("test bundle");
        let dir = dir.canonicalize().expect("test directory");
        let binary = dir.join("cccc");
        std::fs::copy("/bin/sleep", &binary).expect("fake sidecar");
        let mut child = Command::new(&binary).arg("3").spawn().expect("fixture");
        let matched = bundled_process(child.id(), &dir.join("app"));
        let wrong_app = bundled_process(child.id(), Path::new("/Other.app/Contents/MacOS/app"));
        let _ = child.kill();
        let _ = child.wait();
        std::fs::remove_dir_all(tmp).expect("remove fixture");
        assert!(matched);
        assert!(!wrong_app);
    }
}
