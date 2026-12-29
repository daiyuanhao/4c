use super::*;

fn home() -> (tempfile::TempDir, HomeLayout) {
    let temp = tempfile::tempdir().expect("temporary home");
    let home = HomeLayout::from_path(temp.path()).expect("home");
    home.initialize().expect("initialize home");
    (temp, home)
}

fn turn(id: &str) -> Turn {
    Turn {
        generation: "generation".into(),
        turn_id: id.into(),
    }
}

const REPORT: Request<'static> = Request {
    title: "Weekly  report",
    brief: "Goal: a draft",
    task: "Write it",
};

#[test]
fn one_turn_opens_one_session_however_often_it_asks() {
    let (_temp, home) = home();
    let (first, new) = request(&home, turn("1"), &REPORT).expect("first");
    assert!(new);
    assert_eq!(first.title, "Weekly report");
    let (again, new) = request(&home, turn("1"), &REPORT).expect("again");
    assert_eq!((again.id, new), (first.id, false));
    let other = Request {
        task: "Write another",
        ..REPORT
    };
    assert!(matches!(
        request(&home, turn("1"), &other),
        Err(Error::AlreadyOpened)
    ));
    let (next, _) = request(&home, turn("2"), &other).expect("next turn");
    assert_ne!(next.id, first.id);
    assert_eq!(list(&home).expect("list").len(), 2);
}

#[test]
fn an_end_is_final_and_reported_once() {
    let (_temp, home) = home();
    let (child, _) = request(&home, turn("1"), &REPORT).expect("request");
    end(
        &home,
        child.id,
        End::Completed("é".repeat(MAX_RESULT_BYTES)),
    )
    .expect("end");
    end(&home, child.id, End::Stopped).expect("late stop");
    progress(&home, child.id, State::Running).expect("late progress");
    assert!(!request_stop(&home, child.id).expect("stop").stop_requested);
    let told = unreported(&home).expect("unreported");
    assert_eq!(told.len(), 1);
    assert_eq!(told[0].state, State::Completed);
    assert!(told[0].truncated && told[0].result.len() <= MAX_RESULT_BYTES);
    mark_reported(&home, &[child.id]).expect("report");
    assert!(unreported(&home).expect("unreported").is_empty());
}

#[test]
fn each_chet_keeps_its_own_list_and_its_sessions_share_it() {
    let (_temp, home) = home();
    let other = crate::chets::create(&home, "Other", Default::default()).expect("another Chet");
    let (child, _) = request(&home, turn("1"), &REPORT).expect("request");
    assert!(list(&home.for_chet(&other.id)).expect("other").is_empty());
    assert_eq!(list(&home.for_session(child.id)).expect("side").len(), 1);
}
