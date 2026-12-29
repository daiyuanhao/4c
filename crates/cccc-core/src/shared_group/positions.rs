//! Where each author's events are in a ledger. Serving one of them then reads only its own
//! lines, however large the rest of the ledger is. Kept from committed byte offsets, like
//! `user_requests`: growth reads only the new lines, any other change starts over.
use crate::ledger::snapshot::{Location, Snapshot, Source};
use cccc_contracts::Event;
use serde_json::Value;
use std::collections::HashMap;
use std::io;
use std::ops::ControlFlow;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

const CACHE_LEDGERS: usize = 64;

#[derive(Default)]
struct Positions {
    sources: Vec<Source>,
    offsets: Vec<u64>,
    /// By wire Group and author, in ledger order.
    events: HashMap<(String, String), Vec<(u64, Location)>>,
}

impl Positions {
    fn read(&mut self, snapshot: &Snapshot) -> io::Result<()> {
        if !snapshot.extends(&self.sources) {
            *self = Self::default();
        }
        if self.sources == snapshot.sources {
            return Ok(());
        }
        let offsets = std::mem::take(&mut self.offsets);
        self.offsets = snapshot.visit(&offsets, |event, location| {
            if let Some((key, seq)) = key(&event) {
                self.events.entry(key).or_default().push((seq, location));
            }
            ControlFlow::Continue(())
        })?;
        self.sources.clone_from(&snapshot.sources);
        Ok(())
    }
}

fn key(event: &Event) -> Option<((String, String), u64)> {
    let meta = event.data.get("sg")?;
    let text = |name| meta.get(name).and_then(Value::as_str);
    let wire = text("wire_group").unwrap_or(&event.group_id);
    let author = text("author")?;
    let seq = meta.get("seq").and_then(Value::as_u64)?;
    Some(((wire.to_owned(), author.to_owned()), seq))
}

type Entry = Arc<Mutex<Positions>>;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn entry(path: &Path) -> Entry {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Entry>>> = OnceLock::new();
    let mut cache = lock(CACHE.get_or_init(Mutex::default));
    if cache.len() >= CACHE_LEDGERS && !cache.contains_key(path) {
        cache.clear();
    }
    cache.entry(path.to_owned()).or_default().clone()
}

/// Committed author sequences are ordered, even when interleaved with other
/// authors. Seek directly to the requested prefix, including on import retries.
pub(super) fn events(
    path: &Path,
    wire: &str,
    author: &str,
    from_seq: u64,
    limit: usize,
    wanted: impl Fn(u64) -> bool,
) -> io::Result<Vec<Event>> {
    let entry = entry(path);
    let mut positions = lock(&entry);
    let snapshot = Snapshot::open(path)?;
    let result = positions.read(&snapshot).and_then(|()| {
        let Some(entries) = positions.events.get(&(wire.to_owned(), author.to_owned())) else {
            return Ok(Vec::new());
        };
        let start = entries.partition_point(|(seq, _)| *seq < from_seq);
        let locations: Vec<_> = entries[start..]
            .iter()
            .take_while(|(seq, _)| wanted(*seq))
            .take(limit)
            .map(|(_, location)| *location)
            .collect();
        snapshot.events(&locations)
    });
    if result.is_err() {
        // A failed read may have applied only a part.
        *positions = Positions::default();
    }
    result
}
