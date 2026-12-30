//! Compact BitSet ancestor index, transparent ancestor bridging across voided headers,
//! and deterministic causal DAG folding / LCA resolution.
use super::compact::Version;
use super::engine::{EngineSnapshot, WorkspaceEngine};
use super::guard::DeleteGuardConfig;
use super::merge::{
    MergeSide, PathProvenance, merge_trees, singleton_provenance, store_provenance, union_sorted,
};
use super::record::{
    authenticate_header_base, authenticate_record_base, verify_equivocation_proof,
};
use super::types::{
    BlobStore, ConflictRecord, EntryOrigin, SaveRecord, Tree, WorkspaceError, tree_hash,
};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

/// Compact local BitSet representing exact causal ancestor sets over arbitrary DAGs.
/// Bit indices are assigned strictly in topological order so `highest_set_bit()` on any
/// non-empty subset is always a maximal element (LCA discovery in O(lca_count * words)).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct BitSet(Vec<u64>);

impl BitSet {
    pub(super) fn set(&mut self, bit: usize) {
        let word = bit / 64;
        if word >= self.0.len() {
            self.0.resize(word + 1, 0);
        }
        self.0[word] |= 1u64 << (bit % 64);
    }

    pub(super) fn clear_bit(&mut self, bit: usize) {
        let word = bit / 64;
        if let Some(slot) = self.0.get_mut(word) {
            *slot &= !(1u64 << (bit % 64));
        }
    }

    pub(super) fn contains(&self, bit: usize) -> bool {
        self.0
            .get(bit / 64)
            .is_some_and(|w| (w & (1u64 << (bit % 64))) != 0)
    }

    pub(super) fn or_assign(&mut self, other: &Self) {
        if other.0.len() > self.0.len() {
            self.0.resize(other.0.len(), 0);
        }
        for (dst, &src) in self.0.iter_mut().zip(other.0.iter()) {
            *dst |= src;
        }
    }

    pub(super) fn and_clone(&self, other: &Self) -> Self {
        let len = self.0.len().min(other.0.len());
        let mut out = Vec::with_capacity(len);
        for i in 0..len {
            out.push(self.0[i] & other.0[i]);
        }
        Self(out)
    }

    pub(super) fn and_not_assign(&mut self, other: &Self) {
        for (dst, &src) in self.0.iter_mut().zip(other.0.iter()) {
            *dst &= !src;
        }
    }

    pub(super) fn highest_set_bit(&self) -> Option<usize> {
        for (word_idx, &word) in self.0.iter().enumerate().rev() {
            if word != 0 {
                let bit_in_word = 63 - word.leading_zeros() as usize;
                return Some(word_idx * 64 + bit_in_word);
            }
        }
        None
    }
}

pub(super) type Settled = BTreeMap<String, Vec<String>>;
type Provenance = Arc<BTreeMap<String, PathProvenance>>;

/// Two people settled a conflict about the same path at once, with different results. Keeping
/// a file is a choice too, so there both sides count as changed. Otherwise the one who
/// replaced or deleted it would win without anybody noticing.
fn choices_as_edits(
    in_base: impl Fn(&String) -> bool,
    left: &ResolvedState,
    right: &ResolvedState,
) -> (Provenance, Provenance) {
    let mut sides = (Arc::clone(&left.provenance), Arc::clone(&right.provenance));
    for (path, ours) in left.settled.iter() {
        let Some(theirs) = right.settled.get(path) else {
            continue;
        };
        let new = |ids: &Vec<String>| ids.iter().any(|id| !in_base(id));
        if ours == theirs
            || !new(ours)
            || !new(theirs)
            || left.tree.get(path) == right.tree.get(path)
        {
            continue;
        }
        for (side, provenance, ids) in [(left, &mut sides.0, ours), (right, &mut sides.1, theirs)] {
            let Some(origin) = side.origins.get(path) else {
                continue;
            };
            let entry = Arc::make_mut(provenance)
                .entry(path.clone())
                .or_insert_with(|| singleton_provenance(&origin.record_id));
            entry.blob = union_sorted(&entry.blob, ids);
            entry.exec = union_sorted(&entry.exec, ids);
        }
    }
    sides
}

/// Cached deterministic state for a canonical sorted list of head record IDs.
#[derive(Clone, Debug)]
pub(super) struct ResolvedState {
    pub(super) tree: Arc<Tree>,
    pub(super) tree_hash: String,
    pub(super) origins: Arc<BTreeMap<String, EntryOrigin>>,
    /// Sparse per-path provenance overrides for merged or attribute-divergent paths.
    pub(super) provenance: Arc<BTreeMap<String, PathProvenance>>,
    /// Saves in which a person settled a conflict about this path.
    pub(super) settled: Arc<Settled>,
    pub(super) ancestors: BitSet,
    pub(super) tip_origin: EntryOrigin,
    /// Conflicts directly produced while folding this head set (pure function of the head set).
    pub(super) direct_conflicts: Arc<Vec<ConflictRecord>>,
}

impl WorkspaceEngine {
    /// Bridge `raw_parents` through any signed `voided_headers` to find the nearest active
    /// causal ancestors. Returns `None` if any required active record or intermediate voided
    /// header has not arrived yet.
    pub(super) fn resolve_effective_parents(&self, raw_parents: &[String]) -> Option<Vec<String>> {
        let mut stack: Vec<&str> = raw_parents.iter().map(String::as_str).collect();
        let mut visited: BTreeSet<&str> = BTreeSet::new();
        let mut active: Vec<String> = Vec::new();
        while let Some(id) = stack.pop() {
            if !visited.insert(id) {
                continue;
            }
            if self.records.contains_key(id) {
                active.push(id.to_owned());
            } else if let Some(voided) = self.voided_headers.get(id) {
                for p in &voided.parents {
                    stack.push(p.as_str());
                }
            } else {
                return None;
            }
        }
        Some(self.minimal_heads_from_ids(&active))
    }

    /// Best-effort bridging used during `rebuild_active_dag` against the known `valid_ids` pool.
    fn bridged_parents_in_pool(
        &self,
        raw_parents: &[String],
        valid_ids: &BTreeSet<String>,
    ) -> Vec<String> {
        let mut stack: Vec<&str> = raw_parents.iter().map(String::as_str).collect();
        let mut visited: BTreeSet<&str> = BTreeSet::new();
        let mut found: Vec<String> = Vec::new();
        while let Some(id) = stack.pop() {
            if !visited.insert(id) {
                continue;
            }
            if valid_ids.contains(id) {
                found.push(id.to_owned());
            } else if let Some(voided) = self.voided_headers.get(id) {
                for p in &voided.parents {
                    stack.push(p.as_str());
                }
            }
        }
        found.sort();
        found.dedup();
        found
    }

    /// Rebuild active DAG indices from scratch (only used after rare equivocation/cutoff
    /// truncation or snapshot restoration).
    pub(super) fn rebuild_active_dag(&mut self) -> Result<(), WorkspaceError> {
        self.stats.full_rebuilds += 1;
        let all = std::mem::take(&mut self.records);
        self.by_author_seq.clear();
        self.author_heads.clear();
        self.id_to_idx.clear();
        self.idx_to_id.clear();
        self.ancestors.clear();
        self.heads.clear();
        self.merge_cache.clear();
        self.annotations.clear();
        self.pool.prune();
        self.historical_conflicts.clear();
        self.resolved_ids.clear();

        let mut by_author: BTreeMap<String, BTreeMap<u64, (String, Version)>> = BTreeMap::new();
        for (id, rec) in all {
            if let Some(ev) = self.equivocations.get(&rec.author)
                && rec.seq >= ev.seq
            {
                self.voided_headers.entry(id).or_insert(rec.header);
                continue;
            }
            if let Some(cutoff) = self
                .cutoffs
                .as_ref()
                .and_then(|c| c.cutoff_for(&rec.author))
                && rec.seq > cutoff
            {
                self.voided_headers.entry(id).or_insert(rec.header);
                continue;
            }
            by_author
                .entry(rec.author.clone())
                .or_default()
                .insert(rec.seq, (id, rec));
        }

        let mut valid_pool: BTreeMap<String, Version> = BTreeMap::new();
        for (_, seq_map) in by_author {
            let mut expected_seq = 1u64;
            let mut expected_prev = String::new();
            for (seq, (id, rec)) in seq_map {
                if seq != expected_seq || rec.prev != expected_prev {
                    if seq > expected_seq {
                        self.waiting.insert(id, rec.export());
                    }
                    break;
                }
                expected_prev = id.clone();
                expected_seq += 1;
                valid_pool.insert(id, rec);
            }
        }

        let valid_ids: BTreeSet<String> = valid_pool.keys().cloned().collect();
        while !valid_pool.is_empty() {
            let ready_id = valid_pool
                .iter()
                .filter(|(_, rec)| {
                    (rec.prev.is_empty() || self.records.contains_key(&rec.prev))
                        && self
                            .bridged_parents_in_pool(&rec.parents, &valid_ids)
                            .iter()
                            .all(|p| self.records.contains_key(p))
                })
                .map(|(id, rec)| (rec.seq, id.clone()))
                .min()
                .map(|(_, id)| id);

            let Some(id) = ready_id else {
                // Any remaining record depends on an unknown non-voided parent: park in waiting.
                for (rem_id, rem_rec) in valid_pool {
                    self.waiting.insert(rem_id, rem_rec.export());
                }
                break;
            };
            let rec = valid_pool.remove(&id).expect("ready_id exists");
            self.index_version(id, rec)?;
        }
        Ok(())
    }

    // Keep only a small working set of expanded trees. The compact records
    // retain every single-save origin, including independent mode changes.
    fn remember(&mut self, heads: Vec<String>, state: Arc<ResolvedState>) {
        const MAX_STATES: usize = 8;
        const MAX_FILES: usize = 48 * 1024;
        self.merge_cache.push_back((heads, state));
        while self.merge_cache.len() > 1
            && (self.merge_cache.len() > MAX_STATES
                || self
                    .merge_cache
                    .iter()
                    .map(|(_, s)| s.tree.len())
                    .sum::<usize>()
                    > MAX_FILES)
        {
            self.merge_cache.pop_front();
        }
    }

    /// Reuse the longest resident prefix. Rehydrate a missing single save
    /// directly, never by recursively replaying the entire parent chain.
    fn cached_prefix(
        &mut self,
        heads: &[String],
    ) -> Result<(usize, Arc<ResolvedState>), WorkspaceError> {
        let hit = self
            .merge_cache
            .iter()
            .enumerate()
            .filter(|(_, (keys, _))| heads.starts_with(keys))
            .max_by_key(|(_, (keys, _))| keys.len())
            .map(|(index, _)| index);
        if let Some(index) = hit {
            let (keys, state) = self.merge_cache.remove(index).expect("index in cache");
            let len = keys.len();
            self.merge_cache.push_back((keys, Arc::clone(&state)));
            self.stats.cache_hits += 1;
            return Ok((len, state));
        }
        let id = &heads[0];
        let (Some(record), Some(facts), Some(ancestors)) = (
            self.records.get(id),
            self.annotations.get(id),
            self.ancestors.get(id),
        ) else {
            return Err(WorkspaceError::Malformed("missing single-record state"));
        };
        let state = Arc::new(facts.expand(id, record, ancestors));
        self.remember(vec![id.clone()], Arc::clone(&state));
        Ok((1, state))
    }

    /// Deterministically resolve a canonical sorted list of head `record_id`s into a single
    /// merged state. Memoized purely by the sorted head list.
    pub(super) fn resolve_heads(
        &mut self,
        heads: &[String],
    ) -> Result<Arc<ResolvedState>, WorkspaceError> {
        let mut canonical = heads.to_vec();
        canonical.sort();
        canonical.dedup();

        if canonical.is_empty() {
            let empty_tree = Tree::new();
            let hash = tree_hash(&empty_tree);
            return Ok(Arc::new(ResolvedState {
                tree: Arc::new(empty_tree),
                tree_hash: hash,
                origins: Arc::new(BTreeMap::new()),
                provenance: Arc::new(BTreeMap::new()),
                settled: Arc::default(),
                ancestors: BitSet::default(),
                tip_origin: EntryOrigin {
                    record_id: String::new(),
                    author: String::new(),
                    agent: String::new(),
                },
                direct_conflicts: Arc::new(Vec::new()),
            }));
        }

        let (prefix_len, mut acc) = self.cached_prefix(&canonical)?;
        for idx in prefix_len..canonical.len() {
            let (_, right_state) = self.cached_prefix(std::slice::from_ref(&canonical[idx]))?;

            let lca_heads = self.lca_heads(&acc.ancestors, &right_state.ancestors);
            let base_state = self.resolve_heads(&lca_heads)?;

            self.stats.three_way_merges += 1;
            let (ours, theirs) = choices_as_edits(
                |id| {
                    let bit = self.id_to_idx.get(id);
                    bit.is_some_and(|&bit| base_state.ancestors.contains(bit))
                },
                &acc,
                &right_state,
            );
            let outcome = merge_trees(
                MergeSide {
                    tree: &base_state.tree,
                    origins: &base_state.origins,
                    provenance: Some(&base_state.provenance),
                    tip_origin: &base_state.tip_origin,
                },
                MergeSide {
                    tree: &acc.tree,
                    origins: &acc.origins,
                    provenance: Some(&ours),
                    tip_origin: &acc.tip_origin,
                },
                MergeSide {
                    tree: &right_state.tree,
                    origins: &right_state.origins,
                    provenance: Some(&theirs),
                    tip_origin: &right_state.tip_origin,
                },
                &mut self.blobs,
            )?;

            let mut merged_anc = acc.ancestors.clone();
            merged_anc.or_assign(&right_state.ancestors);

            let mut settled = (*acc.settled).clone();
            for (path, ids) in right_state.settled.iter() {
                let known = settled.entry(path.clone()).or_default();
                *known = union_sorted(known, ids);
            }

            let mut direct_conflicts = (*acc.direct_conflicts).clone();
            direct_conflicts.extend(outcome.conflicts);
            direct_conflicts.sort_by(|a, b| a.id.cmp(&b.id));
            direct_conflicts.dedup_by(|a, b| a.id == b.id);

            let tip_origin = if acc.tip_origin <= right_state.tip_origin {
                acc.tip_origin.clone()
            } else {
                right_state.tip_origin.clone()
            };

            acc = Arc::new(ResolvedState {
                tree: Arc::new(outcome.tree),
                tree_hash: outcome.tree_hash,
                origins: Arc::new(outcome.origins),
                provenance: Arc::new(outcome.provenance),
                settled: Arc::new(settled),
                ancestors: merged_anc,
                tip_origin,
                direct_conflicts: Arc::new(direct_conflicts),
            });
            self.remember(canonical[..=idx].to_vec(), Arc::clone(&acc));
        }

        Ok(acc)
    }

    /// Given two ancestor bitsets, return the exact minimal sorted list of maximal common
    /// ancestors (LCA frontier) in O(lca_count * words).
    pub(super) fn lca_heads(&self, a: &BitSet, b: &BitSet) -> Vec<String> {
        let mut remaining = a.and_clone(b);
        let mut lca = Vec::new();
        while let Some(bit) = remaining.highest_set_bit() {
            let id = &self.idx_to_id[bit];
            lca.push(id.clone());
            if let Some(anc) = self.ancestors.get(id) {
                remaining.and_not_assign(anc);
            } else {
                remaining.clear_bit(bit);
            }
        }
        lca.sort();
        lca
    }

    /// Filter a set of active `record_id`s down to its maximal (non-ancestral) frontier.
    pub(super) fn minimal_heads_from_ids(&self, ids: &[String]) -> Vec<String> {
        let mut active: Vec<String> = ids
            .iter()
            .filter(|id| self.records.contains_key(*id))
            .cloned()
            .collect();
        active.sort();
        active.dedup();

        let mut heads = Vec::new();
        for id in &active {
            let Some(&bit) = self.id_to_idx.get(id) else {
                continue;
            };
            let dominated = active.iter().any(|other| {
                other != id
                    && self
                        .ancestors
                        .get(other)
                        .is_some_and(|anc| anc.contains(bit))
            });
            if !dominated {
                heads.push(id.clone());
            }
        }
        heads
    }

    /// Export a serializable snapshot of all local state for persistence / restart tests.
    #[must_use]
    pub fn snapshot(&self) -> EngineSnapshot {
        let mut blobs = BTreeMap::new();
        for (hash, bytes) in self.blobs.iter() {
            blobs.insert(hash.to_owned(), bytes.to_vec());
        }
        EngineSnapshot {
            roster: self.roster.clone(),
            cutoffs: self.cutoffs.clone(),
            blobs,
            records: self.records.values().map(Version::export).collect(),
            waiting: self.waiting.values().cloned().collect(),
            equivocations: self.equivocations.clone(),
            voided_headers: self.voided_headers.clone(),
        }
    }

    /// Restore a workspace engine from a serialized snapshot and rebuild deterministic state.
    pub fn from_snapshot(
        snapshot: EngineSnapshot,
        guard_config: DeleteGuardConfig,
    ) -> Result<Self, WorkspaceError> {
        Self::restore(snapshot, guard_config, BlobStore::new())
    }

    /// Rebuild from saved records whose content is already in `blobs`.
    pub(super) fn restore(
        snapshot: EngineSnapshot,
        guard_config: DeleteGuardConfig,
        blobs: BlobStore,
    ) -> Result<Self, WorkspaceError> {
        Self::begin_restore(snapshot, guard_config, blobs)?.finish_restore()
    }

    pub(super) fn begin_restore(
        snapshot: EngineSnapshot,
        guard_config: DeleteGuardConfig,
        blobs: BlobStore,
    ) -> Result<Self, WorkspaceError> {
        let mut engine = Self::new(snapshot.roster)?.with_guard_config(guard_config);
        engine.blobs = blobs;
        if let Some(cutoffs) = snapshot.cutoffs {
            cutoffs.verify(&engine.roster)?;
            engine.cutoffs = Some(cutoffs);
        }
        for (hash, bytes) in snapshot.blobs {
            engine.blobs.put_verified(&hash, bytes)?;
        }
        for (author, proof) in snapshot.equivocations {
            let [id0, id1] = verify_equivocation_proof(&engine.roster, &proof)?;
            engine.voided_headers.insert(id0, proof.headers[0].clone());
            engine.voided_headers.insert(id1, proof.headers[1].clone());
            engine.equivocations.insert(author, proof);
        }
        for (_, header) in snapshot.voided_headers {
            let id = authenticate_header_base(&engine.roster, &header)?;
            engine.voided_headers.entry(id).or_insert(header);
        }
        for rec in snapshot.records {
            engine.restore_record(rec)?;
        }
        for rec in snapshot.waiting {
            let id = authenticate_record_base(&engine.roster, &rec)?;
            engine.ensure_record_blobs(&rec)?;
            engine.waiting.insert(id, rec);
        }
        Ok(engine)
    }

    pub(super) fn restore_record(&mut self, rec: SaveRecord) -> Result<(), WorkspaceError> {
        let id = authenticate_record_base(&self.roster, &rec)?;
        self.ensure_record_blobs(&rec)?;
        self.records.insert(id, self.pool.pack(rec));
        Ok(())
    }

    pub(super) fn finish_restore(mut self) -> Result<Self, WorkspaceError> {
        self.rebuild_active_dag()?;
        self.drain_waiting()?;
        Ok(self)
    }

    pub(super) fn accept_ready_record(
        &mut self,
        id: String,
        record: SaveRecord,
    ) -> Result<(), WorkspaceError> {
        let version = self.pool.pack(record);
        self.index_version(id, version)
    }

    fn index_version(&mut self, id: String, record: Version) -> Result<(), WorkspaceError> {
        let parent_heads = self
            .resolve_effective_parents(&record.parents)
            .unwrap_or_else(|| self.minimal_heads_from_ids(&record.parents));

        let bit_idx = self.idx_to_id.len();
        self.idx_to_id.push(id.clone());
        self.id_to_idx.insert(id.clone(), bit_idx);

        let mut anc = BitSet::default();
        for p in &parent_heads {
            if let Some(p_anc) = self.ancestors.get(p) {
                anc.or_assign(p_anc);
            }
        }
        anc.set(bit_idx);

        let parent_state = if parent_heads.is_empty() {
            None
        } else {
            let state = self.resolve_heads(&parent_heads)?;
            if parent_heads.len() >= 2 && !state.direct_conflicts.is_empty() {
                self.historical_conflicts
                    .insert(id.clone(), Arc::clone(&state.direct_conflicts));
            }
            Some(state)
        };

        let self_origin = EntryOrigin {
            record_id: id.clone(),
            author: record.author.clone(),
            agent: record.agent.clone(),
        };
        let mut origins = BTreeMap::new();
        let mut provenance = BTreeMap::new();
        for row in record.files.iter() {
            let (path, entry) = row.as_ref();
            let parent_entry = parent_state.as_ref().and_then(|ps| ps.tree.get(path));
            // Unchanged files already have the exact origin and sparse
            // attribute history. Avoid allocating two throwaway ID lists.
            if parent_entry == Some(entry)
                && let Some(parent) = &parent_state
                && let Some(origin) = parent.origins.get(path)
            {
                origins.insert(path.clone(), origin.clone());
                if let Some(previous) = parent.provenance.get(path) {
                    provenance.insert(path.clone(), previous.clone());
                }
                continue;
            }
            let parent_prov = parent_state.as_ref().and_then(|ps| {
                ps.provenance.get(path).cloned().or_else(|| {
                    ps.origins
                        .get(path)
                        .map(|o| singleton_provenance(&o.record_id))
                })
            });

            let origin = self_origin.clone();
            let blob_prov = if parent_entry.is_some_and(|pe| pe.blob == entry.blob) {
                parent_prov
                    .as_ref()
                    .map(|p| p.blob.clone())
                    .unwrap_or_else(|| vec![id.clone()])
            } else {
                vec![id.clone()]
            };
            let exec_prov = if parent_entry.is_some_and(|pe| pe.executable == entry.executable) {
                parent_prov
                    .as_ref()
                    .map(|p| p.exec.clone())
                    .unwrap_or_else(|| vec![id.clone()])
            } else {
                vec![id.clone()]
            };

            store_provenance(
                &mut provenance,
                path,
                &origin,
                PathProvenance {
                    blob: blob_prov,
                    exec: exec_prov,
                },
            );
            origins.insert(path.clone(), origin);
        }
        let mut settled = parent_state
            .as_ref()
            .map(|state| Arc::clone(&state.settled))
            .unwrap_or_default();
        for cid in &record.resolved_conflicts {
            // Only what this save could know, so that every member finds the same.
            let known = parent_state
                .iter()
                .map(|state| &state.direct_conflicts)
                .chain(self.historical_conflicts.iter().filter_map(|(at, list)| {
                    let bit = self.id_to_idx.get(at)?;
                    anc.contains(*bit).then_some(list)
                }))
                .find_map(|list| list.iter().find(|c| c.id == *cid));
            if let Some(conflict) = known {
                Arc::make_mut(&mut settled).insert(conflict.chosen.path.clone(), vec![id.clone()]);
            }
        }
        let single_state = Arc::new(ResolvedState {
            tree: Arc::new(record.tree()),
            tree_hash: record.tree_hash.clone(),
            origins: Arc::new(origins),
            provenance: Arc::new(provenance),
            settled,
            ancestors: anc.clone(),
            tip_origin: self_origin,
            direct_conflicts: Arc::new(Vec::new()),
        });
        self.annotations
            .insert(id.clone(), self.pool.annotations(&single_state));
        self.remember(vec![id.clone()], single_state);

        for cid in &record.resolved_conflicts {
            self.resolved_ids.insert(cid.clone());
        }

        let mut new_heads: Vec<String> = self
            .heads
            .iter()
            .filter(|head_id| {
                self.id_to_idx
                    .get(*head_id)
                    .is_some_and(|&head_bit| !anc.contains(head_bit))
            })
            .cloned()
            .collect();

        let covered_by_existing = new_heads.iter().any(|head_id| {
            self.ancestors
                .get(head_id)
                .is_some_and(|head_anc| head_anc.contains(bit_idx))
        });
        if !covered_by_existing {
            new_heads.push(id.clone());
            new_heads.sort();
        }

        self.author_heads
            .insert(record.author.clone(), (record.seq, id.clone()));
        self.by_author_seq
            .insert((record.author.clone(), record.seq), id.clone());
        self.ancestors.insert(id.clone(), anc);
        self.records.insert(id, record);
        self.heads = new_heads;
        Ok(())
    }

    pub(super) fn drain_waiting(&mut self) -> Result<Vec<String>, WorkspaceError> {
        let mut released = Vec::new();
        loop {
            let candidate = self
                .waiting
                .iter()
                .filter_map(|(id, rec)| {
                    let (head_seq, head_hash) = self
                        .author_heads
                        .get(&rec.author)
                        .cloned()
                        .unwrap_or_else(|| (0, String::new()));
                    if rec.seq == head_seq + 1 && self.parents_ready(rec) {
                        Some((rec.author.clone(), rec.seq, id.clone(), head_hash))
                    } else {
                        None
                    }
                })
                .min_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));

            let Some((_, _, id, expected_prev)) = candidate else {
                break;
            };
            let rec = self
                .waiting
                .remove(&id)
                .expect("candidate existed in waiting");
            if rec.prev != expected_prev {
                continue;
            }
            self.accept_ready_record(id.clone(), rec)?;
            released.push(id);
        }
        Ok(released)
    }
}
