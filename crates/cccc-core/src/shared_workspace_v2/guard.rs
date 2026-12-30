//! Deletion guard and safe local directory scanner.
//!
//! Normal deletions become first-class signed save records, whereas a missing workspace root,
//! sudden wipe of all files, or anomalous mass deletion relative to the directory's base
//! tree returns `SaveDecision::NeedsConfirmation` without generating or propagating a record.
//!
//! Safety rules during scanning:
//! - Symlinks and special files are reported in `skipped`; if a symlink replaces an already
//!   tracked file in `baseline`, its baseline entry is preserved instead of propagating a delete.
//! - Non-UTF-8 filenames are skipped and reported (`SkipReason::InvalidUtf8Path`) instead of
//!   lossy-renaming them into potential collisions.
//! - On platforms where POSIX executable bits cannot be read (e.g. Windows), tracked files
//!   inherit their `baseline` executable bit instead of clearing `+x` on every save.
use super::types::{BlobStore, FileEntry, Tree, WorkspaceError, validate_tree};
use crate::shared_group::sha256_hex;
use crate::workspace_names::shared_path;
use ignore::gitignore::{Gitignore, GitignoreBuilder};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

/// Configurable thresholds for anomalous mass-deletion protection.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DeleteGuardConfig {
    /// Minimum baseline file count before ratio-based mass-delete guard activates.
    pub min_files_for_ratio: usize,
    /// Maximum allowed deleted percentage (0..=100) before requiring confirmation.
    pub max_delete_ratio_percent: u8,
    /// Maximum allowed absolute deleted file count in one save before requiring confirmation.
    pub max_delete_count: usize,
}

impl Default for DeleteGuardConfig {
    fn default() -> Self {
        Self {
            min_files_for_ratio: 5,
            max_delete_ratio_percent: 50,
            max_delete_count: 50,
        }
    }
}

/// Reason why a save was paused pending explicit user confirmation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DeleteGuardReason {
    /// Target workspace root directory does not exist or is not a directory.
    WorkspaceMissing { path: String },
    /// Every tracked file disappeared at once from a non-empty baseline.
    AllFilesDeleted { previous_count: usize },
    /// Deletion count or ratio exceeded safety thresholds.
    MassDelete {
        deleted_count: usize,
        previous_count: usize,
        sample_paths: Vec<String>,
    },
}

/// Outcome of attempting to save a workspace snapshot.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SaveDecision<T> {
    Saved(T),
    NeedsConfirmation(DeleteGuardReason),
}

/// Reason a filesystem entry was skipped during directory scanning.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkipReason {
    Symlink,
    UnsupportedFileType,
    InvalidUtf8Path,
}

/// Record of an entry skipped while scanning a working directory.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SkippedEntry {
    pub path: String,
    pub reason: SkipReason,
}

/// Output of scanning a local directory.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ScanResult {
    pub tree: Tree,
    pub skipped: Vec<SkippedEntry>,
}

/// Decide the executable bit for a scanned file: use the platform bit when available,
/// otherwise inherit the baseline entry's bit (so Windows never clears Unix `+x`).
#[must_use]
pub fn resolve_scanned_executable(
    platform_exec: Option<bool>,
    baseline: Option<&FileEntry>,
) -> bool {
    platform_exec.unwrap_or_else(|| baseline.is_some_and(|e| e.executable))
}

/// Inspect the diff from `baseline` to `candidate` and decide whether deletion protection triggers.
#[must_use]
pub fn check_delete_guard(
    baseline: &Tree,
    candidate: &Tree,
    config: DeleteGuardConfig,
    confirmed: bool,
) -> Option<DeleteGuardReason> {
    if confirmed || baseline.is_empty() {
        return None;
    }
    let previous_count = baseline.len();
    if candidate.is_empty() {
        return Some(DeleteGuardReason::AllFilesDeleted { previous_count });
    }
    // Content that reappears under a new name was moved, not deleted. Each new
    // file accounts for one old file, so copies cannot hide a deletion.
    let mut moved: BTreeMap<&str, usize> = BTreeMap::new();
    for (path, entry) in candidate {
        if !baseline.contains_key(path) {
            *moved.entry(entry.blob.as_str()).or_default() += 1;
        }
    }
    let deleted: Vec<&String> = baseline
        .iter()
        .filter(|(path, _)| !candidate.contains_key(*path))
        .filter(|(_, entry)| match moved.get_mut(entry.blob.as_str()) {
            Some(left) if *left > 0 => {
                *left -= 1;
                false
            }
            _ => true,
        })
        .map(|(path, _)| path)
        .collect();
    let deleted_count = deleted.len();
    if deleted_count == 0 {
        return None;
    }
    let ratio_exceeded = previous_count >= config.min_files_for_ratio
        && deleted_count.saturating_mul(100)
            > previous_count.saturating_mul(usize::from(config.max_delete_ratio_percent));
    let count_exceeded = deleted_count >= config.max_delete_count;
    if ratio_exceeded || count_exceeded {
        return Some(DeleteGuardReason::MassDelete {
            deleted_count,
            previous_count,
            sample_paths: deleted.into_iter().take(10).cloned().collect(),
        });
    }
    None
}

/// Scan a local directory into a validated `Tree`, storing file bytes in `blobs` and
/// returning any skipped entries with their paths and reasons.
///
/// Passing `baseline` preserves tracked entries that were replaced by symlinks or special
/// files, and preserves executable bits on platforms without POSIX mode bits.
pub fn scan_dir(
    root: &Path,
    baseline: Option<&Tree>,
    blobs: &mut BlobStore,
) -> Result<SaveDecision<ScanResult>, WorkspaceError> {
    scan(root, baseline, false, None, &mut |bytes| blobs.put(bytes))
}

/// Like `scan_dir`, for files that Git or the earlier version already tracks. What
/// `.gitignore` or a `vendor` folder would keep local later is part of the project here.
pub fn scan_tracked(
    root: &Path,
    baseline: &Tree,
    blobs: &mut BlobStore,
) -> Result<SaveDecision<ScanResult>, WorkspaceError> {
    scan(root, Some(baseline), true, None, &mut |bytes| {
        blobs.put(bytes)
    })
}

/// Like `scan_dir`, but only hashes. Files unchanged since the previous scan are not read again.
pub fn scan_hashes(
    root: &Path,
    baseline: Option<&Tree>,
    cache: &mut ScanCache,
) -> Result<SaveDecision<ScanResult>, WorkspaceError> {
    let mut old = std::mem::take(cache);
    if !cfg!(unix) && old.reread.is_none_or(|read| read.elapsed() > REREAD) {
        old = ScanCache {
            reread: Some(Instant::now()),
            ..ScanCache::default()
        };
    }
    cache.reread = old.reread;
    let result = scan(
        root,
        baseline,
        false,
        Some((&mut old, cache)),
        &mut |bytes| sha256_hex(&bytes),
    );
    if result.is_err() {
        *cache = old;
    }
    result
}

type Stamp = (u64, SystemTime, u64, i64, i64);

/// File hashes from the previous scan, keyed by path and checked against file metadata.
#[derive(Debug, Default)]
pub struct ScanCache {
    files: BTreeMap<String, (Stamp, String)>,
    reread: Option<Instant>,
    ignores: BTreeMap<PathBuf, (String, Arc<Gitignore>)>,
    rule_count: usize,
}

/// A matcher is rooted at its directory. Check the actual text even on filesystems
/// where an equal-size rewrite can keep the same timestamp. Only this pass's
/// visited rules survive, with a bound on both matchers and patterns.
fn ignore_rules(dir: &Path, caches: &mut Caches<'_>) -> Arc<Gitignore> {
    let path = dir.join(".gitignore");
    let mut builder = GitignoreBuilder::new(dir);
    if let Some((old, new)) = caches
        && new.ignores.len() < 256
        && new.rule_count < 4096
        && fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && m.len() <= 16 * 1024)
        && let Ok(bytes) = read_no_link(&path)
        && let Ok(text) = String::from_utf8(bytes)
    {
        let rules = if let Some((previous, rules)) = old.ignores.get(dir)
            && previous == &text
        {
            Arc::clone(rules)
        } else {
            // As in GitignoreBuilder::add, ignore invalid patterns and the initial BOM.
            for line in text.trim_start_matches('\u{feff}').lines() {
                let _ = builder.add_line(Some(path.clone()), line);
            }
            Arc::new(builder.build().unwrap_or_else(|_| Gitignore::empty()))
        };
        if new.rule_count + rules.len() <= 4096 {
            new.rule_count += rules.len();
            new.ignores
                .insert(dir.to_owned(), (text, Arc::clone(&rules)));
        }
        return rules;
    }
    let _ = builder.add(path);
    Arc::new(builder.build().unwrap_or_else(|_| Gitignore::empty()))
}

/// Without a change time some edits stay invisible, so everything is read again this often.
const REREAD: Duration = Duration::from_secs(10 * 60);

fn stamp(meta: &fs::Metadata) -> std::io::Result<Stamp> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok((
            meta.len(),
            meta.modified()?,
            meta.ino(),
            meta.ctime(),
            meta.ctime_nsec(),
        ))
    }
    #[cfg(not(unix))]
    Ok((meta.len(), meta.modified()?, 0, 0, 0))
}

type Caches<'a> = Option<(&'a mut ScanCache, &'a mut ScanCache)>;
type Sink<'a> = &'a mut dyn FnMut(Vec<u8>) -> String;

// A file written during the last moments can change again without a new timestamp.
const SETTLED: Duration = Duration::from_secs(2);

/// The hash, and the executable bit where the platform has one.
fn read_file(
    path: &Path,
    name: &str,
    caches: &mut Caches<'_>,
    sink: Sink<'_>,
) -> std::io::Result<(String, Option<bool>)> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() {
        return Err(std::io::Error::other("a file changed while it was read"));
    }
    let before = stamp(&meta)?;
    let known = caches
        .as_ref()
        .and_then(|(old, _)| old.files.get(name))
        .filter(|(known, _)| *known == before)
        .map(|(_, hash)| hash.clone());
    // Only a disk read needs a second stamp to rule out a concurrent edit.
    // On a hit the cached hash stays bound to the exact stamp we just checked.
    let hit = known.is_some();
    let hash = match known {
        Some(hash) => hash,
        None => sink(read_no_link(path)?),
    };
    if let Some((_, new)) = caches
        && settled(&before)
        && (hit || stamp(&fs::symlink_metadata(path)?)? == before)
    {
        new.files.insert(name.to_owned(), (before, hash.clone()));
    }
    Ok((hash, platform_executable(&meta)))
}

/// The change time counts too, since a tool can set an old modification time.
fn settled(stamp: &Stamp) -> bool {
    let changed = SystemTime::UNIX_EPOCH + Duration::from_secs(stamp.3.max(0).unsigned_abs());
    SystemTime::now()
        .duration_since(stamp.1.max(changed))
        .is_ok_and(|age| age > SETTLED)
}

/// Never follows a link that just took the place of the file.
fn read_no_link(path: &Path) -> std::io::Result<Vec<u8>> {
    use std::io::Read;
    let mut options = fs::File::options();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(rustix::fs::OFlags::NOFOLLOW.bits().cast_signed());
    }
    let mut data = Vec::new();
    options.open(path)?.read_to_end(&mut data)?;
    Ok(data)
}

fn scan(
    root: &Path,
    baseline: Option<&Tree>,
    all_tracked: bool,
    caches: Caches<'_>,
    sink: Sink<'_>,
) -> Result<SaveDecision<ScanResult>, WorkspaceError> {
    let meta = match fs::metadata(root) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(SaveDecision::NeedsConfirmation(
                DeleteGuardReason::WorkspaceMissing {
                    path: root.display().to_string(),
                },
            ));
        }
        Err(err) => return Err(WorkspaceError::Io(err.to_string())),
    };
    if !meta.is_dir() {
        return Ok(SaveDecision::NeedsConfirmation(
            DeleteGuardReason::WorkspaceMissing {
                path: root.display().to_string(),
            },
        ));
    }

    let mut walk = Walk {
        baseline,
        all_tracked,
        tree: Tree::new(),
        skipped: Vec::new(),
        rules: Vec::new(),
        caches,
        sink,
    };
    walk.dir(root, "", false, false)?;
    let Walk {
        mut tree,
        mut skipped,
        ..
    } = walk;
    // A name this version does not write to disk is not a local deletion.
    for (path, entry) in baseline.into_iter().flatten() {
        if !shared_path(path, false) {
            tree.insert(path.clone(), entry.clone());
        }
    }
    skipped.sort();
    validate_tree(&tree)?;
    Ok(SaveDecision::Saved(ScanResult { tree, skipped }))
}

struct Walk<'a> {
    baseline: Option<&'a Tree>,
    all_tracked: bool,
    tree: Tree,
    skipped: Vec<SkippedEntry>,
    /// The `.gitignore` files from the root down to the current folder.
    rules: Vec<Arc<Gitignore>>,
    caches: Caches<'a>,
    sink: Sink<'a>,
}

impl Walk<'_> {
    fn dir(
        &mut self,
        dir: &Path,
        rel_prefix: &str,
        in_ignored: bool,
        in_vendor: bool,
    ) -> Result<(), WorkspaceError> {
        let mut entries = Vec::new();
        for entry in fs::read_dir(dir).map_err(|e| WorkspaceError::Io(e.to_string()))? {
            entries.push(entry.map_err(|e| WorkspaceError::Io(e.to_string()))?);
        }
        entries.sort_by_key(|e| e.file_name());
        // Only rules that travel with the project count, so every member ignores the same files.
        let own = entries.iter().any(|e| e.file_name() == ".gitignore");
        if own {
            self.rules.push(ignore_rules(dir, &mut self.caches));
        }

        for entry in entries {
            let name = entry.file_name();
            if name == ".git"
                || name == ".cccc"
                || name
                    .to_str()
                    .is_some_and(|n| n.starts_with(super::place::PRIVATE))
            {
                continue;
            }
            let Some(name_utf8) = name.to_str() else {
                let lossy = name.to_string_lossy();
                let display = if rel_prefix.is_empty() {
                    lossy.into_owned()
                } else {
                    format!("{rel_prefix}/{lossy}")
                };
                self.skipped.push(SkippedEntry {
                    path: display,
                    reason: SkipReason::InvalidUtf8Path,
                });
                continue;
            };

            let rel_str = if rel_prefix.is_empty() {
                name_utf8.to_owned()
            } else {
                format!("{rel_prefix}/{name_utf8}")
            };
            let path = entry.path();
            let file_type = entry
                .file_type()
                .map_err(|e| WorkspaceError::Io(e.to_string()))?;

            // Generated folders and private files stay local. A dependency folder
            // is shared only as far as the project already carries it.
            // Git keeps following a file that was shared before it was ignored.
            let is_dir = file_type.is_dir();
            let ignored = in_ignored || is_ignored(&self.rules, &path, is_dir);
            let vendor = in_vendor || name_utf8.eq_ignore_ascii_case("vendor");
            // Only an existing baseline can tell us which dependency subtrees
            // are entirely untracked. Initial imports still visit the whole tree.
            if !self.all_tracked && (ignored || vendor && self.baseline.is_some()) {
                let keep = if vendor && !is_dir {
                    self.baseline
                        .is_some_and(|tree| tree.contains_key(&rel_str))
                } else {
                    tracked(self.baseline, &rel_str)
                };
                if !keep {
                    continue;
                }
            }
            if !shared_path(&rel_str, is_dir) {
                continue;
            }

            if file_type.is_symlink() {
                preserve_baseline_on_skip(&rel_str, self.baseline, &mut self.tree);
                self.skipped.push(SkippedEntry {
                    path: rel_str,
                    reason: SkipReason::Symlink,
                });
                continue;
            }
            if file_type.is_dir() {
                self.dir(&path, &rel_str, ignored, vendor)?;
            } else if file_type.is_file() {
                let (blob, platform_exec) = read_file(&path, &rel_str, &mut self.caches, self.sink)
                    .map_err(|e| WorkspaceError::Io(e.to_string()))?;
                let executable = resolve_scanned_executable(
                    platform_exec,
                    self.baseline.and_then(|b| b.get(&rel_str)),
                );
                self.tree.insert(rel_str, FileEntry { blob, executable });
            } else {
                preserve_baseline_on_skip(&rel_str, self.baseline, &mut self.tree);
                self.skipped.push(SkippedEntry {
                    path: rel_str,
                    reason: SkipReason::UnsupportedFileType,
                });
            }
        }
        if own {
            self.rules.pop();
        }
        Ok(())
    }
}

/// The nearest `.gitignore` that mentions the path decides.
fn is_ignored(rules: &[Arc<Gitignore>], path: &Path, is_dir: bool) -> bool {
    rules
        .iter()
        .rev()
        .map(|rules| rules.matched(path, is_dir))
        .find(|found| !found.is_none())
        .is_some_and(|found| found.is_ignore())
}

/// Whether the shared version has this file, or anything in this folder.
fn tracked(baseline: Option<&Tree>, path: &str) -> bool {
    let Some(base) = baseline else { return false };
    let folder = format!("{path}/");
    base.contains_key(path)
        || base
            .range(folder.clone()..)
            .next()
            .is_some_and(|(name, _)| name.starts_with(&folder))
}

/// If a tracked file (or tracked subtree) was replaced on disk by a symlink/special file,
/// keep its baseline entries instead of silently propagating a deletion.
fn preserve_baseline_on_skip(rel_path: &str, baseline: Option<&Tree>, tree: &mut Tree) {
    let Some(base) = baseline else {
        return;
    };
    if let Some(entry) = base.get(rel_path) {
        tree.insert(rel_path.to_owned(), entry.clone());
    }
    let prefix = format!("{rel_path}/");
    for (path, entry) in base
        .range(prefix.clone()..)
        .take_while(|(k, _)| k.starts_with(&prefix))
    {
        tree.insert(path.clone(), entry.clone());
    }
}

#[cfg(unix)]
fn platform_executable(meta: &fs::Metadata) -> Option<bool> {
    use std::os::unix::fs::PermissionsExt;
    Some(meta.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn platform_executable(_meta: &fs::Metadata) -> Option<bool> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files(root: &Path, base: Option<&Tree>, cache: &mut ScanCache) -> Tree {
        let SaveDecision::Saved(scan) = scan_hashes(root, base, cache).expect("scan") else {
            panic!("unexpected deletion");
        };
        scan.tree
    }

    #[test]
    fn cached_file_still_detects_replacement_and_deletion() {
        let tmp = tempfile::tempdir().expect("temp");
        let root = tmp.path();
        let path = root.join("file");
        fs::write(&path, "one").expect("file");
        let mut cache = ScanCache::default();
        let meta = fs::symlink_metadata(&path).expect("metadata");
        let hash = sha256_hex(b"one");
        let warm = || (stamp(&meta).expect("stamp"), hash.clone());
        cache.files.insert("file".into(), warm());
        let mut next = ScanCache::default();
        let (found, _) = read_file(
            &path,
            "file",
            &mut Some((&mut cache, &mut next)),
            &mut |_| panic!("a hit must not read the body"),
        )
        .expect("hit");
        assert_eq!(found, hash);
        let other = root.join("other");
        fs::write(&other, "two").expect("same length");
        fs::File::options()
            .write(true)
            .open(&other)
            .expect("replacement")
            .set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000_000))
            .expect("distinct timestamp");
        fs::rename(other, &path).expect("replace");
        let changed = files(root, None, &mut cache);
        assert_eq!(changed["file"].blob, sha256_hex(b"two"));
        cache.files.insert("file".into(), warm());
        fs::remove_file(path).expect("delete");
        assert!(files(root, Some(&changed), &mut cache).is_empty());
        assert!(cache.files.is_empty());
    }

    #[test]
    fn ignore_matchers_follow_content_and_disappear_with_the_rules() {
        let tmp = tempfile::tempdir().expect("temp");
        let root = tmp.path();
        let rules = root.join(".gitignore");
        let mut cache = ScanCache::default();
        fs::write(root.join("a"), "one").expect("a");
        fs::write(root.join("b"), "two").expect("b");
        fs::write(&rules, "\u{feff}/a\r\n").expect("rules");
        let first = files(root, None, &mut cache);
        assert!(!first.contains_key("a") && first.contains_key("b"));
        let matcher = Arc::clone(&cache.ignores[root].1);
        assert_eq!(files(root, None, &mut cache), first);
        assert!(Arc::ptr_eq(&matcher, &cache.ignores[root].1));
        fs::write(&rules, "\u{feff}/b\r\n").expect("same length");
        let edit = files(root, None, &mut cache);
        assert!(edit.contains_key("a") && !edit.contains_key("b"));
        fs::remove_file(rules).expect("remove");
        assert_eq!(files(root, None, &mut cache).len(), 2);
        assert!(cache.ignores.is_empty());
    }

    #[test]
    fn vendor_only_skips_subtrees_without_shared_files() {
        let tmp = tempfile::tempdir().expect("temp");
        let root = tmp.path();
        let keep = root.join("src/Vendor/keep");
        let skip = root.join("src/Vendor/skip");
        fs::create_dir_all(&keep).expect("keep");
        fs::create_dir_all(&skip).expect("skip");
        fs::write(keep.join("lib"), "old").expect("lib");
        fs::write(skip.join(".gitignore"), "*.log").expect("rules");
        let mut cache = ScanCache::default();
        let mut base = files(root, None, &mut cache);
        assert!(base.remove("src/Vendor/skip/.gitignore").is_some());
        assert!(cache.ignores.contains_key(&skip));
        fs::write(keep.join("lib"), "new").expect("edit");
        fs::write(keep.join("local"), "local").expect("local");
        let now = files(root, Some(&base), &mut cache);
        assert_eq!(now.len(), 1);
        assert_ne!(now["src/Vendor/keep/lib"], base["src/Vendor/keep/lib"]);
        assert!(!cache.ignores.contains_key(&skip));
        fs::remove_file(keep.join("lib")).expect("remove");
        assert!(files(root, Some(&base), &mut cache).is_empty());
    }
}
