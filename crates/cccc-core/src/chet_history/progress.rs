//! The cursor belongs to one Chet. Only a runtime receipt (or a result) for
//! the carrying input advances it. Never persist Group text outside its ledger.
use super::*;
use crate::fs::{read_json, with_exclusive_lock, write_secret_json};
use serde_json::Value;

const MAX_BATCH: usize = 16;

#[derive(Default, Serialize, Deserialize)]
struct Cursor {
    journal: (u64, u64),
    confirmed: u64,
    pending: Option<Batch>,
}

#[derive(Serialize, Deserialize)]
struct Batch {
    input_id: Uuid,
    group: bool,
    through: u64,
}

pub enum Progress {
    /// Check a possibly queued input outside the file lock before replacing it.
    Pending {
        input_id: Uuid,
        group: bool,
    },
    Ready(Vec<Value>),
}

impl Store {
    /// Reserve a bounded prefix of new progress for an ordinary input. The caller
    /// serializes admission and resolves references under current Group authority.
    pub fn prepare_progress(
        &self,
        input_id: Uuid,
        group: bool,
        inactive: Option<Uuid>,
        mut resolve: impl FnMut(&GroupInput) -> io::Result<Option<Value>>,
    ) -> io::Result<Progress> {
        if !self.journal().try_exists()? {
            return Ok(Progress::Ready(Vec::new()));
        }
        with_exclusive_lock(&self.root.join("progress.lock"), || {
            let path = self.root.join("progress.json");
            let mut cursor: Cursor = match read_json(&path) {
                Ok(saved) => saved,
                Err(error) if error.kind() == io::ErrorKind::NotFound => Cursor::default(),
                Err(error) => return Err(error),
            };
            let Some((lock, mut file)) = self.reader().map_err(io::Error::other)? else {
                return Ok(Progress::Ready(Vec::new()));
            };
            let identity = file_identity(&file, &file.metadata()?)?;
            let end = complete_end(&mut file).map_err(io::Error::other)?;
            if cursor.journal != identity || cursor.confirmed > end {
                cursor = Cursor {
                    journal: identity,
                    ..Cursor::default()
                };
            }
            if let Some(batch) = cursor.pending.take() {
                // Evidence can only follow the end of the prefix we reserved.
                // A queued item or a GroupDispatch is not a receipt.
                if batch.through > end || batch.through < cursor.confirmed {
                    return Err(io::Error::other("invalid Chet progress cursor"));
                }
                file.seek(SeekFrom::Start(batch.through))?;
                let mut evidence = BufReader::new((&mut file).take(end - batch.through));
                let mut busy = inactive != Some(batch.input_id);
                while let Some(line) = read_line(&mut evidence).map_err(io::Error::other)? {
                    match serde_json::from_slice::<Record>(&line)? {
                        Record::Receipt { input_id, .. } if input_id == batch.input_id => {}
                        Record::Result { input_ids, .. } if input_ids.contains(&batch.input_id) => {
                        }
                        Record::NotStarted { input_id, .. } if input_id == batch.input_id => {
                            busy = false;
                            break;
                        }
                        _ => continue,
                    }
                    cursor.confirmed = batch.through;
                    busy = false;
                    break;
                }
                if busy {
                    return Ok(Progress::Pending {
                        input_id: batch.input_id,
                        group: batch.group,
                    });
                }
            }
            // The complete prefix is immutable. Release the history lock
            // before reading a Group ledger and retain only the current batch.
            drop(lock);
            let mut through = cursor.confirmed.max(HEADER.len() as u64);
            file.seek(SeekFrom::Start(through))?;
            let mut reader = BufReader::new(file.take(end - through));
            let mut items = Vec::new();
            while let Some(line) = read_line(&mut reader).map_err(io::Error::other)? {
                through += line.len() as u64;
                if let Record::GroupInput {
                    progress_only: true,
                    input,
                    ..
                } = serde_json::from_slice::<Record>(&line)?
                    && let Some(item) = resolve(&input)?
                {
                    items.push(item);
                    if items.len() == MAX_BATCH {
                        break;
                    }
                }
            }
            if items.is_empty() {
                cursor.confirmed = through;
            } else {
                cursor.pending = Some(Batch {
                    input_id,
                    group,
                    through,
                });
            }
            write_secret_json(&path, &cursor)?;
            Ok(Progress::Ready(items))
        })
    }
}
