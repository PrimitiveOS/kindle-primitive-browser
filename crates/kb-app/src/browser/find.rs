//! Find in page: a query typed on the keyboard, the matches on the page, and moving from one match to the next.
//! Each Find (Go) moves to the next match of the same query; a new query starts at the first match.

use super::*;

impl Browser {
    /// Open the keyboard for a find. The last query is selected, so typing replaces it.
    pub(super) fn begin_find(&mut self) {
        self.find_entry = true;
        self.keyboard = true;
        self.sheet = None;
        self.typed = self.find_query.chars().collect();
        self.caret = self.typed.len();
        self.select_all = !self.typed.is_empty();
        self.layer = Layer::Lower;
        self.refresh_suggestions();
        self.touch(0, self.height, Wave::Text);
    }

    /// Search the page for `query`, scroll to a match and say which one it is.
    pub(super) fn run_find(&mut self, query: &str) {
        let query = query.trim().to_string();
        if query.is_empty() {
            self.touch(0, self.height, Wave::Text);
            return;
        }
        if query == self.find_query && !self.find_matches.is_empty() {
            self.step_find(1);
        } else {
            self.search_page(&query);
        }
        if self.find_matches.is_empty() {
            self.notify(&format!("No matches for \"{query}\""));
            self.touch(0, self.height, Wave::Text);
            return;
        }
        self.notify(&format!(
            "Match {} of {}. Find again for the next one.",
            self.find_index + 1,
            self.find_matches.len()
        ));
    }

    /// Start at the first match, independently of the last query, and show it.
    pub fn search_page(&mut self, query: &str) {
        let needle = query.trim().to_owned();
        self.find_matches = self
            .page_on({
                let needle = needle.clone();
                move |p| p.find_matches(&needle)
            })
            .unwrap_or_default();
        self.find_query = needle;
        self.find_index = 0;
        self.reveal_find_match();
    }

    /// Go to the adjacent match, wrapping at both ends.
    pub fn step_find(&mut self, direction: i32) {
        let count = self.find_matches.len() as i32;
        if count > 0 {
            self.find_index = (self.find_index as i32 + direction).rem_euclid(count) as usize;
            self.reveal_find_match();
        }
    }

    pub fn find_position(&self) -> (&str, usize, usize) {
        let count = self.find_matches.len();
        (&self.find_query, if count == 0 { 0 } else { self.find_index + 1 }, count)
    }

    /// Scroll the page on screen to the current match (on the page worker), and redraw.
    fn reveal_find_match(&mut self) {
        let Some(&y) = self.find_matches.get(self.find_index) else { return };
        self.page_on(move |p| p.scroll_to_match(y));
        self.mark_page_dirty();
        self.touch(0, self.height, Wave::Text);
    }
}

#[cfg(test)]
#[test]
fn next_and_previous_wrap_through_the_matches() {
    // The match list is what a search of the page returns; with no page open the search returns none, and the
    // wrap rule is the same for any list. The real search is in the desktop regression (find_in_page).
    let mut browser = Browser::new(600, 1080);
    browser.find_query = "apple".to_string();
    browser.find_matches = vec![0.0, 120.0, 300.0];
    browser.find_index = 0;
    assert_eq!(browser.find_position(), ("apple", 1, 3));
    browser.step_find(-1);
    assert_eq!(browser.find_position(), ("apple", 3, 3));
    browser.step_find(1);
    browser.step_find(1);
    assert_eq!(browser.find_position(), ("apple", 2, 3));
}

#[cfg(test)]
#[test]
fn a_search_without_a_page_finds_nothing() {
    let mut browser = Browser::new(600, 1080);
    browser.search_page("apple");
    assert_eq!(browser.find_position(), ("apple", 0, 0));
}
