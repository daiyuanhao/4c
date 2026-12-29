use super::*;
use cccc_contracts::chet::{GroupInput, GroupInputSender};
use cccc_core::chet_history::{Outcome, StartFailure, TextRequest, VoiceDelegation};
use std::cell::Cell;

const ORIGIN: &str = "ffffffffffffffffffffffffffffffff";

struct Fixture {
    _temp: tempfile::TempDir,
    home: HomeLayout,
    store: Store,
}

fn fixture() -> Fixture {
    let temp = tempfile::tempdir().expect("temporary home");
    let home = HomeLayout::from_path(temp.path()).expect("home");
    home.initialize().expect("initialize home");
    voice_notifications::register_origin(
        &home,
        ORIGIN,
        "generation",
        "thread",
        cccc_contracts::ActorRuntime::Codex,
    )
    .expect("origin");
    let store = Store::for_home(&home);
    Fixture {
        _temp: temp,
        home,
        store,
    }
}

impl Fixture {
    fn typed(&self, id: Uuid) -> String {
        let request = TextRequest {
            text: "Open a session".into(),
            ..Default::default()
        };
        self.store.register_input(id, request).expect("input");
        format!("chet-input:{id}")
    }

    /// The user's input, taken by this turn.
    fn taken(&self, turn: &str) -> String {
        let id = Uuid::new_v4();
        let key = self.typed(id);
        self.receipt(id, "generation", turn);
        key
    }

    fn receipt(&self, id: Uuid, generation: &str, turn: &str) {
        let receipt = Receipt {
            generation: generation.into(),
            turn_id: turn.into(),
        };
        self.store
            .record_receipt(Uuid::new_v4(), id, receipt)
            .expect("receipt");
    }

    /// A member's message that was handed over, with no word of what became of it.
    fn member(&self) -> String {
        let (id, _) = self
            .store
            .register_group_input(GroupInput {
                group_id: "g_1".into(),
                group_generation: "1".into(),
                event_id: Uuid::new_v4().simple().to_string(),
                sender: GroupInputSender::Actor {
                    actor_id: "peer".into(),
                    actor_generation: "1".into(),
                },
                reply_to: None,
            })
            .expect("member message");
        self.store.claim_group_input(id).expect("dispatch");
        format!("chet-group:{id}")
    }

    fn create(&self, origin: Option<&str>, observe: impl Fn(&str) -> Option<Now>) -> OpResult {
        self.create_at(chrono::Utc::now(), origin, observe)
    }

    fn create_at(
        &self,
        asked_at: DateTime<chrono::Utc>,
        origin: Option<&str>,
        observe: impl Fn(&str) -> Option<Now>,
    ) -> OpResult {
        let mut request = DaemonRequest {
            v: 1,
            op: "chet_session".into(),
            args: json!({"by":"user","action":"create","title":"Report","task":"Write it",
                         "asked_at":asked_at.to_rfc3339()})
            .as_object()
            .expect("arguments")
            .clone(),
        };
        if let Some(origin) = origin {
            request
                .args
                .insert(voice_notifications::ORIGIN_ARG.into(), origin.into());
        }
        answer(&self.home, &request, observe)
    }
}

fn now(turn: &str, live: &[&String], working: &[&String]) -> Now {
    let names = |ids: &[&String]| ids.iter().map(|id| (*id).clone()).collect::<Vec<_>>();
    Now {
        disconnected: false,
        in_flight: Some((Vec::new(), names(working))),
        voice: HashMap::new(),
        live: Some(Live {
            turn_id: turn.into(),
            delegation_ids: names(live),
        }),
    }
}

fn code(result: OpResult) -> String {
    result.expect_err("refused").code
}

#[test]
fn a_member_message_never_opens_a_session_whatever_the_history_order() {
    let f = fixture();
    let before = f.member();
    let user = f.taken("1");
    let after = f.member();
    // Only waiting or left over in the history: the user's turn goes ahead.
    let made = f.create(Some(ORIGIN), |_| {
        let mut now = now("1", &[&user], &[&user]);
        now.in_flight.as_mut().expect("in flight").0 = vec![after.clone()];
        Some(now)
    });
    assert_eq!(made.expect("the user asked")["new"], true);
    for member in [&before, &after] {
        for (live, working) in [
            // Its own turn, joined to the user's, and behind an old observation.
            (vec![member], vec![member]),
            (vec![&user, member], vec![&user, member]),
            (vec![&user], vec![&user, member]),
            (vec![&user], vec![member]),
        ] {
            let result = f.create(Some(ORIGIN), |_| Some(now("2", &live, &working)));
            assert_eq!(code(result), "chet_session_needs_user");
        }
    }
    assert_eq!(children::list(&f.home).expect("list").len(), 1);
}

#[test]
fn the_input_must_have_been_taken_by_this_turn_which_goes_on() {
    let f = fixture();
    let ask = |key: &String| f.create(Some(ORIGIN), |_| Some(now("1", &[key], &[key])));
    // The user wrote it, but nothing says that this turn works on it.
    assert_eq!(
        code(ask(&f.typed(Uuid::new_v4()))),
        "chet_session_needs_user"
    );
    for (generation, turn) in [("generation", "0"), ("before", "1")] {
        let id = Uuid::new_v4();
        let key = f.typed(id);
        f.receipt(id, generation, turn);
        assert_eq!(code(ask(&key)), "chet_session_needs_user");
    }
    let id = Uuid::new_v4();
    let ended = f.typed(id);
    f.receipt(id, "generation", "1");
    let outcome = Outcome {
        generation: "generation".into(),
        turn_id: "1".into(),
        status: "interrupted".into(),
        text: String::new(),
        error: String::new(),
    };
    f.store
        .record_result(Uuid::new_v4(), vec![id], outcome)
        .expect("result");
    assert_eq!(code(ask(&ended)), "chet_session_needs_user");
    let id = Uuid::new_v4();
    let never = f.typed(id);
    f.store
        .record_not_started(Uuid::new_v4(), id, StartFailure::Cancelled)
        .expect("not started");
    assert_eq!(code(ask(&never)), "chet_session_needs_user");
    assert!(ask(&f.taken("1")).is_ok());
}

#[test]
fn what_the_user_says_opens_a_session_but_not_with_a_private_result_beside_it() {
    let f = fixture();
    let (id, key, private) = (Uuid::new_v4(), "call:1".to_owned(), "voice-result:1".into());
    let delegation = VoiceDelegation {
        call_id: "call".into(),
        delegation_id: "1".into(),
        text: "Open a session".into(),
    };
    f.store
        .record_voice_delegation(id, delegation)
        .expect("voice");
    f.receipt(id, "generation", "1");
    let waiting = f.member();
    let ask = |working: &[&String]| {
        f.create(Some(ORIGIN), |_| {
            let mut now = now("1", &[&key], working);
            now.voice.insert(key.clone(), id);
            now.in_flight.as_mut().expect("in flight").0 = vec![waiting.clone()];
            Some(now)
        })
    };
    assert_eq!(code(ask(&[&key, &private])), "chet_session_needs_user");
    assert!(ask(&[&key]).is_ok());
}

#[test]
fn a_receipt_written_during_the_look_counts() {
    let f = fixture();
    let id = Uuid::new_v4();
    let user = f.typed(id);
    let reads = Cell::new(0);
    let later = chrono::Utc::now() + chrono::Duration::seconds(5);
    let result = f.create_at(later, Some(ORIGIN), |_| {
        reads.set(reads.get() + 1);
        if reads.get() == 2 {
            f.receipt(id, "generation", "1");
        }
        Some(now("1", &[&user], &[&user]))
    });
    assert!(result.is_ok());
}

#[test]
fn a_call_from_before_the_turn_does_not_borrow_it() {
    let f = fixture();
    let asked_at = chrono::Utc::now();
    std::thread::sleep(Duration::from_millis(5));
    let user = f.taken("2");
    let result = f.create_at(asked_at, Some(ORIGIN), |_| {
        Some(now("2", &[&user], &[&user]))
    });
    assert_eq!(code(result), "chet_session_needs_user");
}

#[test]
fn a_request_does_not_move_on_to_the_next_turn() {
    let f = fixture();
    let (first, second) = (f.taken("1"), f.taken("2"));
    let reads = Cell::new(0);
    let result = f.create(Some(ORIGIN), |_| {
        reads.set(reads.get() + 1);
        Some(if reads.get() == 1 {
            Now {
                in_flight: None,
                ..now("1", &[&first], &[])
            }
        } else {
            now("2", &[&second], &[&second])
        })
    });
    assert_eq!(code(result), "chet_session_needs_user");
}

#[test]
fn a_look_that_shows_no_turn_or_two_different_ones_is_refused() {
    let f = fixture();
    let user = f.taken("1");
    let private = "voice-result:1".to_owned();
    // An old observation hides the private result that joined the user's turn.
    let result = f.create(Some(ORIGIN), |_| {
        Some(now("1", &[&user], &[&user, &private]))
    });
    assert_eq!(code(result), "chet_session_needs_user");
    // Nothing at first, then a turn of the user's: it need not be the one that asked.
    let reads = Cell::new(0);
    let result = f.create(Some(ORIGIN), |_| {
        reads.set(reads.get() + 1);
        Some(Now {
            live: now("1", &[&user], &[]).live.filter(|_| reads.get() > 1),
            ..now("1", &[], &[&user])
        })
    });
    assert_eq!(code(result), "chet_session_needs_user");
    assert_eq!(reads.get(), 1);
    // One that only waits says nothing about what runs.
    let result = f.create(Some(ORIGIN), |_| {
        Some(Now {
            in_flight: Some((vec![user.clone()], Vec::new())),
            live: None,
            ..now("1", &[], &[])
        })
    });
    assert_eq!(code(result), "chet_session_needs_user");
}

#[test]
fn what_cccc_starts_or_cannot_be_told_is_not_the_user() {
    let f = fixture();
    let upkeep = OwnInput::MemoryUpkeep.new_id();
    let own = f.typed(upkeep);
    f.receipt(upkeep, "generation", "1");
    let unknown = format!("chet-input:{}", Uuid::new_v4());
    for id in [&own, &unknown, &"voice-result:1".to_owned()] {
        let result = f.create(Some(ORIGIN), |_| Some(now("1", &[id], &[id])));
        assert_eq!(code(result), "chet_session_needs_user");
    }
    for unclear in [None, Some(now("1", &[], &[]))] {
        let result = f.create(Some(ORIGIN), |_| unclear.clone());
        assert_eq!(code(result), "chet_session_needs_user");
    }
}

#[test]
fn a_session_chet_opened_cannot_open_another() {
    let f = fixture();
    let user = f.taken("1");
    let ask = |origin| f.create(origin, |_| Some(now("1", &[&user], &[&user])));
    // Its launch gets no origin; one it made up or that is over is no better.
    assert_eq!(code(ask(None)), "permission_denied");
    assert_eq!(code(ask(Some("0"))), "permission_denied");
    assert!(ask(Some(ORIGIN)).is_ok());
}
