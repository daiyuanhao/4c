//! Join through the normal daemon, then fetch only after it has installed the replica.
use super::protocol;
use anyhow::{Context, Result, bail, ensure};
use cccc_core::{
    HomeLayout,
    instance_identity::InstanceIdentity,
    shared_group::{SharedGroupStore, join_key::JoinKey},
};
use cccc_daemon::shared_group_net;
use serde_json::{Value, json};
use std::{
    fs,
    net::SocketAddr,
    path::PathBuf,
    time::{Duration, Instant},
};

pub(crate) struct WorkspaceJoin {
    group: String,
    owner: SocketAddr,
    parent: PathBuf,
}

impl WorkspaceJoin {
    pub(crate) fn prepare(
        home: &HomeLayout,
        key: &str,
        owner: SocketAddr,
        path: Option<String>,
    ) -> Result<Self> {
        ensure!(
            protocol::lan(owner.ip()) && owner.port() != 0,
            "expected a direct private IPv4 endpoint"
        );
        let group = JoinKey::decode(key)?.group_id;
        let chosen = path.is_some();
        let parent = path
            .map(PathBuf::from)
            .unwrap_or_else(|| home.root().join("workspaces").join(&group));
        fs::create_dir_all(&parent)?;
        let parent = parent.canonicalize()?;
        ensure!(
            !chosen || cccc_core::scope::detect(&parent)?.url == parent.to_string_lossy(),
            "choose a workspace directory outside an existing Git repository"
        );
        let dest = parent.join("project");
        ensure!(
            !dest.try_exists()? && !dest.is_symlink(),
            "{} already exists",
            dest.display()
        );
        Ok(Self {
            group,
            owner,
            parent,
        })
    }

    pub(crate) fn directory(&self) -> Result<String> {
        Ok(self
            .parent
            .to_str()
            .context("invalid workspace directory")?
            .to_owned())
    }

    pub(crate) fn endpoint(&self) -> SocketAddr {
        self.owner
    }

    pub(crate) async fn fetch(self, home: HomeLayout) -> Result<Value> {
        admit(&home, &self.group, "reopen the shared Group").await?;
        self.checkout(home).await
    }

    async fn checkout(self, home: HomeLayout) -> Result<Value> {
        let group = self.group;
        let start = Instant::now();
        let result =
            super::request(home, json!({"action":"workspace_joined","group_id":group})).await?;
        Ok(json!({
            "path": result["path"],
            "branch":"main",
            "revision":result["main"],
            "fetch_ms":start.elapsed().as_millis(),
        }))
    }
}

async fn admit(home: &HomeLayout, group: &str, retry: &str) -> Result<()> {
    let start = Instant::now();
    while let Some(pending) = shared_group_net::joining(home)
        .into_iter()
        .find(|p| p.key.group_id == group)
    {
        ensure!(
            !pending.refused,
            "admission refused for {group}; check cccc shared status"
        );
        if start.elapsed() >= Duration::from_secs(60) {
            bail!(
                "still joining {group}; check cccc shared status and after admission run {retry}"
            );
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }

    Ok(())
}

pub(crate) fn split(text: &str) -> Result<(&str, Option<SocketAddr>)> {
    match text.split_once("#workspace=") {
        None => Ok((text, None)),
        Some((key, suffix)) => {
            let endpoint: SocketAddr = suffix.parse().context("invalid workspace endpoint")?;
            ensure!(
                protocol::lan(endpoint.ip()) && endpoint.port() != 0,
                "invalid workspace endpoint"
            );
            Ok((key, Some(endpoint)))
        }
    }
}

// A cancelled join also disappears from the pending list. Never open a local
// Group on that signal alone, even if another Group now has the same ID.
fn admitted_replica(home: &HomeLayout, group: &str, owner: &str) -> Result<Value> {
    let store = SharedGroupStore::new(home, group)?;
    let roster = store.roster().context("group admission not confirmed")?;
    roster.verify()?;
    let identity = InstanceIdentity::load(home)?;
    ensure!(
        roster.group_id == group
            && roster.owner_key == owner
            && !store.read_only(&roster, roster.member_by_key(&identity.public_key_b64)),
        "group admission not confirmed"
    );
    Ok(json!({"group_id":store.local_id()?, "joining":false, "workspace":{"syncing":true}}))
}

pub(super) async fn web(home: HomeLayout, body: Value) -> Result<Value> {
    let (key, addr) = split(body["key"].as_str().context("missing invitation")?.trim())?;
    let invitation = JoinKey::decode(key)?;
    let group = invitation.group_id;
    let path = body["path"]
        .as_str()
        .map(str::trim)
        .filter(|p| !p.is_empty());
    if let Some(p) = path {
        ensure!(
            std::path::Path::new(p).is_absolute(),
            "select an absolute directory"
        );
    }
    let join = addr
        .map(|address| WorkspaceJoin::prepare(&home, key, address, path.map(str::to_owned)))
        .transpose()?;
    // New Web joins attach the verified checkout, not its parent. Keep the
    // explicit path for older clients which supplied their own work directory.
    let mut args = json!({"key":key,"name":body["name"],"by":"user"});
    if let Some(addr) = addr {
        args["path"] = json!(path);
        args["workspace"] = json!(addr);
    }
    let result = cccc_client::DaemonClient::new(home.clone())
        .call(&cccc_contracts::DaemonRequest {
            v: 1,
            op: "shared_group_join".into(),
            args: args.as_object().cloned().context("invalid invitation")?,
        })
        .await?;
    if let Some(error) = result.error {
        bail!("{}", error.message)
    }
    ensure!(
        result.ok && result.result.get("group_id").and_then(Value::as_str) == Some(&group),
        "group admission not confirmed"
    );
    // The daemon persists the binding at admission. A disconnected Web
    // client need not supervise the checkout.
    admit(&home, &group, "reopen the shared Group").await?;
    if body["background_sync"] == true {
        return admitted_replica(&home, &group, &invitation.owner_key);
    }
    // Older Web clients expect a usable checkout or an explicit download error.
    let workspace = if let Some(join) = join {
        match join.checkout(home).await {
            Ok(value) => value,
            Err(error) => json!({"error":error.to_string()}),
        }
    } else {
        let start = Instant::now();
        loop {
            let body = json!({"action":"workspace_joined","group_id":group});
            match super::request(home.clone(), body).await {
                Ok(result) => break json!({"path": result["path"]}),
                Err(error) if start.elapsed() >= Duration::from_secs(60) => {
                    break json!({"error": error.to_string()});
                }
                Err(_) => tokio::time::sleep(Duration::from_millis(500)).await,
            }
        }
    };
    Ok(json!({"group_id":group,"joining":false,"workspace":workspace}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use cccc_core::shared_group::Roster;

    #[test]
    fn background_join_requires_the_invited_owner_and_an_active_local_replica() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let home = HomeLayout::from_path(temp.path().join("member"))?;
        let owner_home = HomeLayout::from_path(temp.path().join("owner"))?;
        home.initialize()?;
        owner_home.initialize()?;
        let owner = InstanceIdentity::load_or_create(&owner_home)?;
        let member = InstanceIdentity::load_or_create(&home)?;
        let group = cccc_core::GroupStore::new(home.clone())?
            .create("Group", "")?
            .group_id;
        let store = SharedGroupStore::new(&home, &group)?;
        let key = &owner.public_key_b64;
        assert!(admitted_replica(&home, &group, key).is_err());
        let mut roster = Roster::create(&group, key, "Owner", "");
        roster.admit(&member.public_key_b64, "Member")?;
        roster.sign(&owner)?;
        store.save_roster(&roster)?;
        assert!(admitted_replica(&home, &group, &member.public_key_b64).is_err());
        let result = admitted_replica(&home, &group, key)?;
        assert_eq!(result["group_id"], group);
        assert_eq!(result["joining"], false);
        assert_eq!(result["workspace"]["syncing"], true);
        assert!(result["workspace"].get("path").is_none());
        store.set_leaving()?;
        assert!(admitted_replica(&home, &group, key).is_err());
        Ok(())
    }
}
