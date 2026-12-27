//! A user's choice changes the order of existing work, never creates another delivery.
use super::{DeliveryJob, in_flight, workers};
use crate::dispatch::{OpError, OpResult, object};
use crate::ops::{
    local_headless::{self, TurnTarget},
    messaging_status,
    runtime_delivery::ACTOR_BUSY_CODE,
};
use cccc_contracts::{Actor, Event};
use cccc_core::{GroupDoc, HomeLayout};
use serde_json::json;
use std::collections::VecDeque;

#[derive(Clone)]
pub(super) struct Request {
    pub id: String,
    pub steer: Option<TurnTarget>,
}

#[derive(Default)]
pub(super) struct Requests(VecDeque<Request>);

impl Requests {
    fn add(&mut self, request: Request) -> bool {
        if let Some(previous) = self.0.iter().find(|item| item.id == request.id) {
            return previous.steer.is_some();
        }
        let steer = request.steer.is_some();
        self.0.push_back(request);
        steer
    }

    pub(super) fn select(&self, batch: &mut [DeliveryJob]) -> Option<Request> {
        let (request, index) = self.0.iter().find_map(|request| {
            batch
                .iter()
                .position(|job| job.event.id == request.id && job.transport == "managed_session")
                .map(|index| (request, index))
        })?;
        batch[..=index].rotate_right(1);
        Some(request.clone())
    }

    pub(super) fn settle(&mut self, id: &str, waiting: bool, refused: bool) {
        if !waiting {
            self.0.retain(|r| r.id != id);
        } else if refused && let Some(r) = self.0.iter_mut().find(|r| r.id == id) {
            // We know it was not written. Keep its place, never steer a later turn.
            r.steer = None;
        }
    }
}

pub(in crate::ops) fn priority_mode(
    group_id: &str,
    actor_id: &str,
    event_id: &str,
) -> Option<&'static str> {
    let worker = workers()
        .lock()
        .ok()?
        .get(&(group_id.to_owned(), actor_id.to_owned()))?
        .wake
        .clone();
    let requests = worker.priority.lock().ok()?;
    let request = requests.0.iter().find(|r| r.id == event_id)?;
    Some(if request.steer.is_some() {
        "steer"
    } else {
        "next"
    })
}

fn unavailable() -> OpError {
    OpError::new(
        "delivery_not_queued",
        "the message is no longer waiting for this member",
    )
}

pub(in crate::ops) fn prioritize(
    home: &HomeLayout,
    group: &GroupDoc,
    actor: &Actor,
    event: &Event,
) -> OpResult {
    let group_id = &group.group_id;
    let id = &event.id;
    let statuses = messaging_status::for_events(home, group_id, std::slice::from_ref(id), false)?;
    let status = &statuses.get(id).ok_or_else(unavailable)?["obligation_status"][&actor.id];
    if status["waiting_reason"] != ACTOR_BUSY_CODE || status["delivery_state"] != "failed" {
        return Err(unavailable());
    }
    let steer = local_headless::structured_state(group_id, &actor.id)
        .and_then(|state| serde_json::from_value::<TurnTarget>(state["steer_target"].clone()).ok());
    let wake = workers()
        .lock()
        .map_err(|_| unavailable())?
        .get(&(group_id.clone(), actor.id.clone()))
        .map(|worker| worker.wake.clone())
        .ok_or_else(unavailable)?;
    let mut requests = wake.priority.lock().map_err(|_| unavailable())?;
    if !in_flight()
        .lock()
        .is_ok_and(|jobs| jobs.contains(&(group_id.clone(), actor.id.clone(), id.clone())))
    {
        return Err(unavailable());
    }
    let steering = requests.add(Request {
        id: id.clone(),
        steer,
    });
    drop(requests);
    wake.notify();
    object(
        json!({"source_event_id":id,"actor_id":actor.id,"priority": if steering {"steer"} else {"next"}}),
    )
}
