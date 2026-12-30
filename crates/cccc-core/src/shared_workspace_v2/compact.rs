//! The wire format is a complete snapshot. Intern immutable rows once per
//! workspace so adjacent saves share even when insertions shift every path.
//! A cold version can reconstruct its exact state without replaying its parents.
use super::dag::{BitSet, ResolvedState, Settled};
use super::merge::PathProvenance;
use super::record::header_of;
use super::store::with_tree;
use super::types::{EntryOrigin, FileEntry, RecordHeader, SaveRecord, Tree};
use std::collections::{BTreeMap, HashSet};
use std::hash::Hash;
use std::sync::{Arc, OnceLock};

type File = (String, FileEntry);
type Attribution = (EntryOrigin, Option<PathProvenance>);

#[derive(Clone, Debug, Default)]
pub(super) struct RowPool {
    files: HashSet<Arc<File>>,
    origins: HashSet<Arc<Attribution>>,
}

fn intern<T: Hash + Eq>(pool: &mut HashSet<Arc<T>>, row: T) -> Arc<T> {
    if let Some(old) = pool.get(&row) {
        return Arc::clone(old);
    }
    let row = Arc::new(row);
    pool.insert(Arc::clone(&row));
    row
}

#[derive(Clone, Debug)]
pub(super) struct Version {
    pub header: RecordHeader,
    pub files: Arc<[Arc<File>]>,
    // Only the public borrowing API needs stable references. History pages
    // and replication stream owned records instead of pinning these views.
    view: OnceLock<SaveRecord>,
}

impl std::ops::Deref for Version {
    type Target = RecordHeader;
    fn deref(&self) -> &RecordHeader {
        &self.header
    }
}

impl Version {
    pub fn tree(&self) -> Tree {
        self.files.iter().map(|row| (**row).clone()).collect()
    }

    pub fn export(&self) -> SaveRecord {
        with_tree(self.header.clone(), self.tree())
    }

    pub fn discard_view(&mut self) {
        self.view.take();
    }

    pub fn borrow_record(&self) -> &SaveRecord {
        self.view.get_or_init(|| self.export())
    }
}

#[derive(Clone, Debug)]
pub(super) struct Annotations {
    // Same sorted path order as Version::files, without another copy of the keys.
    rows: Arc<[Arc<Attribution>]>,
    settled: Arc<Settled>,
}

impl RowPool {
    pub fn pack(&mut self, record: SaveRecord) -> Version {
        Version {
            header: header_of(&record),
            files: record
                .tree
                .into_iter()
                .map(|row| intern(&mut self.files, row))
                .collect(),
            view: OnceLock::new(),
        }
    }

    pub fn annotations(&mut self, state: &ResolvedState) -> Annotations {
        let rows = state
            .origins
            .iter()
            .map(|(path, origin)| {
                let provenance = state.provenance.get(path).cloned();
                intern(&mut self.origins, (origin.clone(), provenance))
            })
            .collect();
        Annotations {
            rows,
            settled: Arc::clone(&state.settled),
        }
    }

    pub fn prune(&mut self) {
        self.files.retain(|row| Arc::strong_count(row) > 1);
        // Origins are rebuilt under the new membership cutoff together with the DAG.
        self.origins.clear();
    }
}

impl Annotations {
    pub fn expand(&self, id: &str, record: &Version, ancestors: &BitSet) -> ResolvedState {
        debug_assert_eq!(record.files.len(), self.rows.len());
        let mut origins = BTreeMap::new();
        let mut provenance = BTreeMap::new();
        for (file, facts) in record.files.iter().zip(self.rows.iter()) {
            origins.insert(file.0.clone(), facts.0.clone());
            if let Some(p) = &facts.1 {
                provenance.insert(file.0.clone(), p.clone());
            }
        }
        ResolvedState {
            tree: Arc::new(record.tree()),
            tree_hash: record.tree_hash.clone(),
            origins: Arc::new(origins),
            provenance: Arc::new(provenance),
            settled: Arc::clone(&self.settled),
            ancestors: ancestors.clone(),
            tip_origin: EntryOrigin {
                record_id: id.to_owned(),
                author: record.author.clone(),
                agent: record.agent.clone(),
            },
            direct_conflicts: Arc::default(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::store::WorkspaceStore;
    use super::super::tests::{make_roster, new_member, put_file, save_on};
    use super::super::{Tree, record_id};
    use std::sync::Arc;

    #[test]
    fn cold_history_shares_unchanged_rows_and_exports_without_pinning_decoded_trees() {
        let owner = new_member("alice");
        let roster = make_roster(&owner, &[]);
        let dir = tempfile::tempdir().expect("disk");
        let mut store = WorkspaceStore::open(dir.path(), roster.clone()).expect("create");
        let mut tree = Tree::new();
        for n in 0..40 {
            put_file(
                store.engine_mut(),
                &mut tree,
                &format!("f-{n:02}"),
                b"same",
                false,
            );
        }
        let mut expected = Vec::new();
        for n in 0..25 {
            // A new path shifts all subsequent indexes. File identity must
            // include the path and the executable bit, not just the blob.
            if n == 1 {
                put_file(store.engine_mut(), &mut tree, "a", b"same", false);
            }
            put_file(store.engine_mut(), &mut tree, "z", &[n], n % 2 != 0);
            let parents = store.engine().heads().to_vec();
            let save = save_on(
                store.engine_mut(),
                &owner.identity,
                "alice",
                "dev",
                parents,
                tree.clone(),
                vec![],
            );
            expected.push(save);
        }
        store.persist().expect("persist");
        drop(store);
        let mut store = WorkspaceStore::open(dir.path(), roster).expect("reopen");
        let engine = store.engine();
        assert_eq!(engine.pool.files.len(), 40 + 1 + 25);
        assert!(engine.merge_cache.len() <= 8);
        let first = record_id(&expected[0]);
        let last = record_id(expected.last().expect("latest"));
        assert!(
            !engine
                .merge_cache
                .iter()
                .any(|(heads, _)| heads.contains(&first))
        );
        assert!(Arc::ptr_eq(
            &engine.records[&first].files[0],
            &engine.records[&last].files[1]
        ));
        assert!(Arc::ptr_eq(
            &engine.annotations[&first].rows[0],
            &engine.annotations[&last].rows[1]
        ));
        assert!(
            engine
                .export_author_records("alice", 1)
                .eq(expected.iter().cloned())
        );
        assert!(engine.records.values().all(|v| v.view.get().is_none()));
        assert_eq!(engine.record(&first), Some(&expected[0]));
        store.persist().expect("write boundary");
        assert!(
            store
                .engine()
                .records
                .values()
                .all(|v| v.view.get().is_none())
        );
        for record in expected.iter().rev() {
            assert_eq!(
                store
                    .engine_mut()
                    .tree_at_heads(&[record_id(record)])
                    .expect("cold read"),
                record.tree
            );
            assert!(store.engine().merge_cache.len() <= 8);
        }
    }

    #[test]
    fn evicted_fork_and_merge_restore_the_same_attribute_origins_and_conflicts() {
        let alice = new_member("alice");
        let bob = new_member("bob");
        let roster = make_roster(&alice, &[&bob]);
        let dir = tempfile::tempdir().expect("disk");
        let mut store = WorkspaceStore::open(dir.path(), roster.clone()).expect("create");
        let engine = store.engine_mut();
        let mut base = Tree::new();
        put_file(engine, &mut base, "a", b"base", false);
        put_file(engine, &mut base, "b", b"base", false);
        let common = save_on(
            engine,
            &alice.identity,
            "alice",
            "dev",
            vec![],
            base.clone(),
            vec![],
        );
        let mut left = base.clone();
        put_file(engine, &mut left, "a", b"alice", false);
        put_file(engine, &mut left, "b", b"alice", false);
        let a = save_on(
            engine,
            &alice.identity,
            "alice",
            "dev",
            vec![record_id(&common)],
            left,
            vec![],
        );
        put_file(engine, &mut base, "a", b"bob", false);
        put_file(engine, &mut base, "b", b"base", true);
        let b = save_on(
            engine,
            &bob.identity,
            "bob",
            "bob-a",
            vec![record_id(&common)],
            base,
            vec![],
        );
        let heads = [record_id(&a), record_id(&b)];
        let hot = engine.resolve_heads(&heads).expect("hot merge");
        assert_eq!(hot.direct_conflicts.len(), 1);
        assert!(hot.tree["b"].executable);
        assert!(!hot.provenance.is_empty());
        store.persist().expect("persist");
        drop(store);
        let mut reopened = WorkspaceStore::open(dir.path(), roster).expect("reopen");
        let engine = reopened.engine_mut();
        engine.merge_cache.clear();
        let cold = engine
            .resolve_heads(&heads)
            .expect("recompute from cold branches");
        assert_eq!(cold.tree, hot.tree);
        assert_eq!(cold.origins, hot.origins);
        assert_eq!(cold.provenance, hot.provenance);
        assert_eq!(cold.settled, hot.settled);
        assert_eq!(cold.direct_conflicts, hot.direct_conflicts);
    }
}
