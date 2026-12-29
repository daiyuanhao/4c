use super::*;
use cccc_core::chet_children::{Request, Turn};
use cccc_core::chet_history::Outcome;

fn home() -> (tempfile::TempDir, HomeLayout) {
    let temp = tempfile::tempdir().expect("temporary home");
    let home = HomeLayout::from_path(temp.path()).expect("home");
    home.initialize().expect("initialize home");
    (temp, home)
}

fn opened(home: &HomeLayout, turn: &str) -> (Child, HomeLayout) {
    let turn = Turn {
        generation: "generation".into(),
        turn_id: turn.into(),
    };
    let request = Request {
        title: "Report",
        brief: "Goal: a draft",
        task: "Write it",
    };
    let (child, _) = children::request(home, turn, &request).expect("request");
    chet_sessions::create(home, child.id, &child.title, None).expect("session");
    let session = home.for_session(child.id);
    let request = TextRequest {
        text: child.first_input(),
        ..Default::default()
    };
    Store::for_home(&session)
        .register_input(child.id, request)
        .expect("first input");
    (child, session)
}

#[test]
fn the_history_of_the_session_says_how_its_task_ended() {
    let (_temp, home) = home();
    for (status, state) in [
        ("completed", Phase::Completed),
        ("cancelled", Phase::Stopped),
        ("failed", Phase::Failed),
    ] {
        let (child, session) = opened(&home, status);
        assert!(outcome(&session, &child).expect("read").is_none());
        let outcome_of_turn = Outcome {
            generation: "child".into(),
            turn_id: "1".into(),
            status: status.into(),
            text: "Draft".into(),
            error: String::new(),
        };
        Store::for_home(&session)
            .record_result(Uuid::new_v4(), vec![child.id], outcome_of_turn)
            .expect("result");
        let end = outcome(&session, &child).expect("read").expect("ended");
        children::end(&home, child.id, end).expect("end");
        assert_eq!(children::get(&home, child.id).expect("child").state, state);
    }
}

#[tokio::test]
async fn the_main_session_hears_of_an_end_once_and_the_opened_one_of_its_role() {
    let (_temp, home) = home();
    let (child, session) = opened(&home, "1");
    let (role, none) = context(&session, child.id).await.expect("role");
    assert_eq!((role.as_str(), none.len()), (ROLE, 0));
    // What the user says there later is an ordinary message.
    assert!(context(&session, Uuid::new_v4()).await.is_none());
    assert!(context(&home, Uuid::new_v4()).await.is_none());

    children::end(&home, child.id, End::Completed("Draft".into())).expect("end");
    let (told, ids) = context(&home, Uuid::new_v4()).await.expect("result");
    assert!(told.contains("Draft"));
    mark_reported(&home, ids).await;
    assert!(context(&home, Uuid::new_v4()).await.is_none());
}
