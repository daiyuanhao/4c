use serde_json::Value;
use std::io::{self, BufRead, BufReader, Write};
use std::process::{ChildStdin, ChildStdout};
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

pub(super) const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
const MAX_DISCARD_BYTES: usize = 256 * 1024 * 1024;
pub(crate) const FRAME_TOO_LARGE_ERROR: &str = "ACP frame exceeds the 16 MiB limit";

#[derive(Debug, PartialEq, Eq)]
pub(super) enum ReadFrame {
    Data(Vec<u8>),
    /// 超过上限但已完整消费到换行符的单行帧，流边界保持对齐。
    Oversized {
        bytes: usize,
    },
}

pub(super) fn spawn_reader(
    stdout: ChildStdout,
    sender: mpsc::Sender<io::Result<ReadFrame>>,
) -> io::Result<()> {
    std::thread::Builder::new()
        .name("cccc-managed-acp-out".into())
        .spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                let frame = read_bounded_frame(&mut reader, MAX_FRAME_BYTES);
                let ended = matches!(&frame, Ok(None));
                let send = match frame {
                    Ok(Some(frame)) => sender.blocking_send(Ok(frame)),
                    Ok(None) => sender.blocking_send(Err(io::Error::new(
                        io::ErrorKind::UnexpectedEof,
                        "ACP stdout closed",
                    ))),
                    Err(error) => sender.blocking_send(Err(error)),
                };
                if send.is_err() || ended {
                    break;
                }
            }
        })?;
    Ok(())
}

fn read_bounded_frame(
    reader: &mut BufReader<impl std::io::Read>,
    max_frame_bytes: usize,
) -> io::Result<Option<ReadFrame>> {
    let mut frame = Vec::new();
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return if frame.is_empty() {
                Ok(None)
            } else {
                Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "ACP stream ended inside a frame",
                ))
            };
        }
        let newline = available.iter().position(|byte| *byte == b'\n');
        let take = newline.map_or(available.len(), |index| index + 1);
        if frame.len().saturating_add(take) > max_frame_bytes {
            let mut total = frame.len().saturating_add(take);
            reader.consume(take);
            if newline.is_none() {
                total = discard_frame_remainder(reader, total)?;
            }
            return Ok(Some(ReadFrame::Oversized { bytes: total }));
        }
        frame.extend_from_slice(&available[..take]);
        reader.consume(take);
        if newline.is_some() {
            while frame
                .last()
                .is_some_and(|byte| matches!(byte, b'\r' | b'\n'))
            {
                frame.pop();
            }
            return Ok(Some(ReadFrame::Data(frame)));
        }
    }
}

fn discard_frame_remainder(
    reader: &mut BufReader<impl std::io::Read>,
    mut consumed: usize,
) -> io::Result<usize> {
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "ACP stream ended inside an oversized frame",
            ));
        }
        let newline = available.iter().position(|byte| *byte == b'\n');
        let take = newline.map_or(available.len(), |index| index + 1);
        consumed = consumed.saturating_add(take);
        reader.consume(take);
        if consumed > MAX_DISCARD_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "ACP oversized frame exceeds the 256 MiB discard limit",
            ));
        }
        if newline.is_some() {
            return Ok(consumed);
        }
    }
}

pub(super) async fn write_message(
    stdin: &Arc<Mutex<ChildStdin>>,
    message: Value,
) -> io::Result<()> {
    let stdin = Arc::clone(stdin);
    tokio::task::spawn_blocking(move || {
        let mut stdin = stdin
            .lock()
            .map_err(|_| io::Error::other("ACP stdin lock poisoned"))?;
        serde_json::to_writer(&mut *stdin, &message).map_err(io::Error::other)?;
        stdin.write_all(b"\n")?;
        stdin.flush()
    })
    .await
    .map_err(|error| io::Error::other(format!("ACP writer task failed: {error}")))?
}

pub(super) fn parse_frame(frame: &[u8]) -> io::Result<Value> {
    let value: Value = serde_json::from_slice(frame).map_err(|error| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("invalid ACP JSON: {error}"),
        )
    })?;
    let object = value
        .as_object()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "ACP frame is not an object"))?;
    if object.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "ACP frame has an unsupported JSON-RPC version",
        ));
    }
    if !object.contains_key("method") && !object.contains_key("id") {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "ACP frame is neither a request, notification, nor response",
        ));
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn accepts_multi_megabyte_frame_under_16_mib_limit() {
        let padding = "a".repeat(2 * 1024 * 1024);
        let raw = format!("{{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":\"{padding}\"}}\n");
        let mut reader = BufReader::new(Cursor::new(raw.into_bytes()));
        let frame = read_bounded_frame(&mut reader, MAX_FRAME_BYTES)
            .expect("2 MiB frame should succeed")
            .expect("frame present");
        match frame {
            ReadFrame::Data(bytes) => {
                let parsed = parse_frame(&bytes).expect("valid JSON-RPC frame");
                assert_eq!(parsed["id"], 1);
            }
            ReadFrame::Oversized { .. } => panic!("2 MiB frame must not be marked oversized"),
        }
    }

    #[test]
    fn skips_oversized_frame_and_preserves_subsequent_frame_alignment() {
        let oversized = format!(
            "{{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":\"{}\"}}\n",
            "x".repeat(256)
        );
        let response = "{\"jsonrpc\":\"2.0\",\"id\":7,\"result\":{}}\n";
        let mut combined = oversized.as_bytes().to_vec();
        combined.extend_from_slice(response.as_bytes());
        let mut reader = BufReader::new(Cursor::new(combined));

        let first = read_bounded_frame(&mut reader, 64)
            .expect("oversized frame should be discarded cleanly")
            .expect("oversized marker");
        assert_eq!(
            first,
            ReadFrame::Oversized {
                bytes: oversized.len()
            }
        );

        let second = read_bounded_frame(&mut reader, 64)
            .expect("subsequent frame must remain aligned")
            .expect("response frame");
        match second {
            ReadFrame::Data(bytes) => {
                let parsed = parse_frame(&bytes).expect("valid subsequent response");
                assert_eq!(parsed["id"], 7);
            }
            ReadFrame::Oversized { .. } => panic!("subsequent response should fit"),
        }

        // 流在超限帧中间断开（无换行符）时必须报错，不能静默吞掉截断流。
        let mut truncated = BufReader::new(Cursor::new("x".repeat(128).into_bytes()));
        let err = read_bounded_frame(&mut truncated, 64).expect_err("truncated oversized frame");
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
    }
}
