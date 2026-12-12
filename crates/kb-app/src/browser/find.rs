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

    /// Start at the first match, independently of the last query.
    pub fn search_page(&mut self, query: &str) {
        self.find_query = query.trim().to_owned();
        self.find_matches = self.page.as_ref().map(|p| p.find_matches(&self.find_query)).unwrap_or_default();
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

    fn reveal_find_match(&mut self) {
        let Some(&y) = self.find_matches.get(self.find_index) else { return };
        if let Some(page) = self.page.as_mut() {
            page.scroll_to_match(y);
        }
        self.mark_page_dirty();
        self.touch(0, self.height, Wave::Text);
    }
}

#[cfg(test)]
#[test]
fn next_and_previous_wrap_through_the_same_search() {
    let mut browser = Browser::new(600, 1080);
    // Matches need a layout, and the layout settles on the first paint (as in the browser). The fonts are the
    // repository's copy, as the engine's own tests use.
    std::env::set_var(
        "KB_FONTS",
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../assets/fonts/NotoSans-Regular.ttf"),
    );
    let html = r#"<!doctype html><p>apple</p><p>orange</p><p>apple</p><p>apple</p>"#;
    browser.build_page(html, "https://example.org/", true);
    browser.page.as_mut().expect("the page is built").render_gray();

    browser.search_page("APPLE");
    assert_eq!(browser.find_position(), ("APPLE", 1, 3));
    browser.step_find(-1);
    assert_eq!(browser.find_position(), ("APPLE", 3, 3));
    browser.step_find(1);
    browser.step_find(1);
    assert_eq!(browser.find_position(), ("APPLE", 2, 3));
    browser.search_page("orange");
    assert_eq!(browser.find_position(), ("orange", 1, 1));
}
