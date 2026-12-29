//! How this instance's user arranges the Group sidebar: one order and one
//! archived set, shared by every browser, desktop app and phone that opens it.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io;

use crate::{GroupStore, HomeLayout, settings};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupLayout {
    #[serde(default)]
    pub order: Vec<String>,
    #[serde(default)]
    pub archived: Vec<String>,
}

/// `None` until a client saves an arrangement for the first time.
pub fn load(home: &HomeLayout) -> io::Result<Option<GroupLayout>> {
    Ok(settings::load(home)?.group_layout)
}

/// Replaces the lists that are given and keeps the others. With `only_if_unset`
/// an arrangement that is already saved wins, so a client that carries over its
/// old local order never replaces one another client saved first.
pub fn save(
    home: &HomeLayout,
    order: Option<Vec<String>>,
    archived: Option<Vec<String>>,
    only_if_unset: bool,
) -> io::Result<GroupLayout> {
    let known: HashSet<String> = GroupStore::new(home.clone())?
        .list()?
        .into_iter()
        .map(|group| group.group_id)
        .collect();
    settings::update(home, |global| {
        if only_if_unset && let Some(saved) = &global.group_layout {
            return Ok(saved.clone());
        }
        let layout = global.group_layout.get_or_insert_default();
        if let Some(order) = order {
            layout.order = known_once(order, &known);
        }
        if let Some(archived) = archived {
            layout.archived = known_once(archived, &known);
        }
        Ok(layout.clone())
    })
}

fn known_once(ids: Vec<String>, known: &HashSet<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    ids.into_iter()
        .filter(|id| known.contains(id) && seen.insert(id.clone()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_carried_over_order_never_replaces_a_saved_one_and_edits_keep_the_other_list() {
        let temp = tempfile::tempdir().expect("tempdir");
        let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
        home.initialize().expect("initialize");
        let store = GroupStore::new(home.clone()).expect("store");
        let a = store.create("a", "").expect("a").group_id;
        let b = store.create("b", "").expect("b").group_id;
        assert_eq!(load(&home).expect("load"), None);

        let gone = "g_gone".to_owned();
        let first = save(
            &home,
            Some(vec![b.clone(), gone, a.clone(), b.clone()]),
            Some(vec![a.clone()]),
            true,
        )
        .expect("first");
        assert_eq!(first.order, [b.clone(), a.clone()]);

        let second = save(&home, Some(vec![a.clone(), b.clone()]), Some(vec![]), true);
        assert_eq!(second.expect("second"), first);

        let moved = save(&home, Some(vec![a.clone(), b.clone()]), None, false).expect("moved");
        assert_eq!(moved.order, [a.clone(), b]);
        assert_eq!(moved.archived, [a]);
        assert_eq!(load(&home).expect("load"), Some(moved));
    }
}
