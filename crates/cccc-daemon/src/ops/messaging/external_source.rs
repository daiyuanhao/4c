//! The person outside CCCC an external gateway speaks for, as message data.
use cccc_contracts::DaemonRequest;
use cccc_contracts::message_args::{IM_ECHO, SOURCE, source_label};
use cccc_core::GroupDoc;
use serde_json::{Map, Value};

use crate::dispatch::OpError;

/// Platforms CCCC writes itself, on messages it verified or retired.
const HOST_PLATFORMS: [&str; 2] = ["cccc_connect", "group_bridge_session"];

/// The request with its source labels made safe to show. A claim to one of
/// CCCC's own platforms is dropped whole.
pub(super) fn normalized(request: &DaemonRequest) -> Result<DaemonRequest, OpError> {
    let mut request = request.clone();
    for key in ["source_platform", "source_user_id", "source_user_name"] {
        let label = match request.args.get(key) {
            None => continue,
            Some(Value::Null) => String::new(),
            Some(Value::String(value)) => source_label(value),
            Some(_) => {
                return Err(OpError::new(
                    "invalid_args",
                    format!("{key} must be a string"),
                ));
            }
        };
        if label.is_empty() {
            request.args.remove(key);
        } else {
            request.args.insert(key.into(), Value::String(label));
        }
    }
    if request
        .args
        .get("source_platform")
        .and_then(Value::as_str)
        .is_some_and(|platform| HOST_PLATFORMS.contains(&platform))
    {
        remove(&mut request.args);
    }
    Ok(request)
}

/// A reply is new outbound traffic: drop the inbound echo markers a caller may
/// have forwarded from the source event, so the result still relays to IM
/// subscribers (`transport="im"` and friends suppress outbound delivery). A
/// gateway keeps the sender it names; a member writes for itself, so a source
/// it forwarded belongs to the message it answers.
pub(super) fn prepare_reply(group: &GroupDoc, by: &str, args: &mut Map<String, Value>) {
    for key in IM_ECHO {
        args.remove(*key);
    }
    if by == cccc_core::actors::CHET_SERVICE_PRINCIPAL
        || cccc_core::actors::find(group, by).is_some()
    {
        remove(args);
    }
}

/// A source is known only to the Group its gateway writes to.
pub(super) fn remove(args: &mut Map<String, Value>) {
    for key in SOURCE {
        args.remove(*key);
    }
}
