//! Input: taps, long presses, scrolling, the press highlight, and hit testing for the bars,
//! sheets, keyboard and page.

use super::types::{SHEET, SUGGEST};
use super::*;

/// How long after a sheet opens its taps are ignored (the tap that opened it must not act on it).
const SHEET_TOUCH_DELAY: std::time::Duration = std::time::Duration::from_millis(350);

impl Browser {
    pub fn scroll(&mut self, dy: f64) {
        self.interrupt_loading();
        // A swipe while the quick settings panel is open dismisses it, as on the Kindle.
        if self.quick && !self.keyboard {
            if dy.abs() > 8.0 {
                self.close_quick();
            }
            return;
        }
        if self.keyboard {
            // The suggestion list scrolls; the address bar and the keys stay put.
            self.ensure_suggestions();
            self.layer_scroll(SUGGEST, dy);
            self.touch_chrome(TOP_H, self.kb_y(), Wave::Text);
            return;
        }
        // An open sheet (menu, tabs) takes the swipe and scrolls its own list.
        if let Some(sheet) = self.sheet {
            self.ensure_sheet(sheet);
            self.layer_scroll(SHEET, dy);
            self.touch_chrome(self.height - MENU_H, self.height, Wave::Text);
            return;
        }
        // Scrolling down hides the bars to give the page room; scrolling up brings them back.
        if dy > 8.0 && self.chrome {
            self.set_chrome(false);
        } else if dy < -8.0 && !self.chrome {
            self.set_chrome(true);
        }
        if self.has_page() {
            self.page_post(move |p| {
                p.scroll_by(dy);
            });
            self.page_changed();
            self.touch(0, self.height, Wave::Text);
        }
    }

    /// Turn one screen (`dir` = +1 down, -1 up), as a book reader does: no overlap, and the text lines of
    /// the new screen on the rows of the old one (see `lines`). A turn forward hides the bars; a turn back
    /// leaves them as they are (they would move the page by their height, off the line rows).
    pub fn page_step(&mut self, dir: f64) {
        self.interrupt_loading();
        if self.quick || self.keyboard || self.sheet.is_some() || !self.has_page() {
            // The panel, keyboard or sheet takes it as a swipe.
            self.scroll((self.height - TOP_H) as f64 * 0.9 * dir);
            return;
        }
        let step = self.turn_distance(dir);
        if dir > 0.0 && self.chrome {
            self.set_chrome(false);
        }
        if self.has_page() {
            self.page_on(move |p| p.scroll_by(step));
            self.page_changed();
            self.touch(0, self.height, Wave::Text);
        }
    }

    pub(super) fn turn_distance(&self, dir: f64) -> f64 {
        let top = self.page_offset() as f64;
        let bottom = if self.chrome { self.height - BOT_H } else { self.height } as f64;
        // Forward hides the bars; back keeps them as they are.
        let (next_top, next_bottom) = if dir > 0.0 { (0.0, self.height as f64) } else { (top, bottom) };
        let plain = if dir > 0.0 { bottom - top } else { -(next_bottom - next_top) };
        let Some((scroll, max_scroll, text)) =
            self.page_on(|p| (p.scroll_y(), p.max_scroll(), p.text_lines()))
        else {
            return plain;
        };
        let turn = lines::Turn {
            scroll,
            max_scroll,
            top,
            bottom,
            next_top,
            next_bottom,
        };
        match lines::turn_to(&text, &turn, dir) {
            Some(to) => to - turn.scroll,
            None => plain,
        }
    }

    /// Long press on a link opens it in a new tab.
    pub fn long_press(&mut self, x: f32, y: f32) {
        self.interrupt_loading();
        if self.keyboard
            || self.sheet.is_some()
            || y < TOP_H as f32
            || y >= (self.height - BOT_H) as f32
        {
            return;
        }
        let off = self.page_offset() as f32;
        let href = self.page_on(move |p| p.link_at(x, y - off)).flatten();
        match href {
            Some(href) if !href.starts_with("kb:") => {
                self.new_tab();
                self.open(&href);
                self.notify("Opened in new tab");
            }
            _ => {}
        }
    }

    /// Step to the next (+1) or previous (-1) tab, wrapping around.
    pub fn tab_step(&mut self, dir: i32) {
        self.interrupt_loading();
        let n = self.tabs.len().max(1) as i32;
        if n <= 1 {
            return;
        }
        let next = (self.active as i32 + dir).rem_euclid(n) as usize;
        self.switch_tab(next);
        self.notify(&format!("Tab {} of {}", next + 1, n));
    }

    /// Run a browser action by name, e.g. `mark`, `menu`, `reader`, `home`.
    pub fn action(&mut self, name: &str) {
        self.chrome_action(&format!("kb:{name}"));
    }

    /// Handle a tap at device pixel (x, y).
    pub fn tap(&mut self, x: f32, y: f32) {
        self.interrupt_loading();
        let h = self.height as f32;
        if self.quick && !self.keyboard {
            // Links inside the panel act (brightness, warmth, Wi-Fi, close); a tap below it closes it.
            if y < QUICK_H as f32 {
                if let Some(href) = self.ensure_quick().link_at(x, y) {
                    self.chrome_action(&href);
                }
            } else {
                self.close_quick();
            }
            return;
        }
        if self.keyboard {
            if y < TOP_H as f32 {
                let field_box = self.ensure_field().link_box(x, y);
                if let Some(href) = self.ensure_field().link_at(x, y) {
                    if let Some(n) = href
                        .strip_prefix("kb:pos:")
                        .and_then(|v| v.parse::<usize>().ok())
                    {
                        // Tapping a character puts the caret before it, or after it on the right half.
                        let right = field_box.map_or(false, |(bx, _, bw, _)| x > bx + bw / 2.0);
                        self.caret = (n + usize::from(right)).min(self.typed.len());
                        self.select_all = false;
                        self.touch_chrome(0, TOP_H, Wave::Text);
                    } else {
                        self.keyboard_action(&href);
                    }
                }
            } else if y < self.kb_y() as f32 {
                // The suggestion list: a tap on a row opens it.
                if let Some(href) = self.ensure_suggestions().link_at(x, y - TOP_H as f32) {
                    self.keyboard_action(&href);
                }
            } else if let Some(href) = {
                let kb = self.kb_y() as f32;
                let layer = self.layer;
                self.ensure_key(layer).link_at(x, y - kb)
            } {
                self.keyboard_action(&href);
            }
            return;
        }
        if let Some(sheet) = self.sheet {
            // The tap that opened the sheet can still be in flight: a sheet tap right after it is ignored.
            if self.sheet_opened_at.is_some_and(|at| at.elapsed() < SHEET_TOUCH_DELAY) {
                return;
            }
            if y >= h - MENU_H as f32 {
                let sy = y - (h - MENU_H as f32);
                let href = if sy < SHEET_TITLE_H as f32 {
                    self.ensure_sheet_header(sheet).link_at(x, sy)
                } else {
                    self.ensure_sheet(sheet)
                        .link_at(x, sy - SHEET_TITLE_H as f32)
                };
                eprintln!("[ui] sheet={sheet:?} tap ({x:.0},{y:.0}) -> {href:?}");
                if let Some(href) = href {
                    if !stays_open(&href) {
                        self.sheet = None;
                    }
                    self.chrome_action(&href);
                }
                self.touch_chrome(self.height - MENU_H, self.height, Wave::Text);
            } else {
                eprintln!("[ui] sheet={sheet:?} dismissed by tap above sheet at y={y:.0}");
                self.sheet = None;
                self.touch_chrome(self.height - MENU_H, self.height, Wave::Text);
            }
            return;
        }
        if self.chrome && y < TOP_H as f32 {
            if let Some(href) = self.ensure_top().link_at(x, y) {
                self.chrome_action(&href);
            }
            return;
        }
        if self.chrome && y >= (h - BOT_H as f32) {
            if let Some(href) = self.ensure_bottom().link_at(x, y - (h - BOT_H as f32)) {
                self.chrome_action(&href);
            }
            return;
        }
        // Page content: the page reads the tap in its own thread, in one job, and the effect is applied when its
        // answer arrives (`apply_pending_taps`). The bars, the menu and the next taps never wait for a script.
        if !self.has_page() {
            return;
        }
        let y = y - self.page_offset() as f32;
        if let Some(ticket) = self.host.post(move |slots| slots.page.as_mut().map(|page| read_tap(page, x, y))) {
            self.pending_taps.push(ticket);
        }
    }

    /// Apply the answers of the taps the page has read, oldest first. Returns whether a tap changed the screen.
    pub(super) fn apply_pending_taps(&mut self) -> bool {
        let mut changed = false;
        while let Some(&ticket) = self.pending_taps.first() {
            match self.host.take::<Option<TapRead>>(ticket) {
                // Still running: the taps after it wait for it.
                None => break,
                Some(read) => {
                    self.pending_taps.remove(0);
                    if let Some(Some(read)) = read {
                        self.apply_tap(read);
                        changed = true;
                    }
                }
            }
        }
        changed
    }

    /// Apply what the page found under a tap, in the order the browser handles taps.
    fn apply_tap(&mut self, read: TapRead) {
        if read.outcome == kb_engine::ClickKind::Prevented {
            self.mark_page_dirty();
            self.touch(0, self.height, Wave::Text);
            return;
        }
        if self.apply_script_navigation(read.url_changes, read.navigation) {
            return;
        }
        if read.toggled {
            self.mark_page_dirty();
            self.touch(0, self.height, Wave::Text);
            return;
        }
        // A select opens its options in a sheet.
        if let Some(select) = read.select {
            self.choice_title = select.title;
            self.choice_options = select.options;
            self.choice_key = Some(select.key);
            self.show_sheet(Sheet::Choice);
            return;
        }
        // Text fields open the keyboard for editing.
        if let Some(field) = read.field {
            self.input_target = Some(field.key);
            self.masked = field.password;
            self.keyboard = true;
            self.sheet = None;
            self.typed = field.value.chars().collect();
            self.caret = self.typed.len();
            self.layer = Layer::Lower;
            self.refresh_suggestions();
            self.touch_chrome(0, self.height, Wave::Text);
            return;
        }
        // Submit buttons send their form. A script may cancel the submit event; then the form is not sent.
        if let Some(submit) = read.submit {
            if read.submit_allowed {
                self.submit(submit);
            } else {
                self.mark_page_dirty();
                self.touch(0, self.height, Wave::Text);
            }
            return;
        }
        match read.link {
            Some(href) if href.starts_with("kb:") => self.chrome_action(&href),
            Some(href) => self.open(&href),
            None => {
                // Tapping empty page toggles the bars.
                let show = !self.chrome;
                self.set_chrome(show);
            }
        }
        self.mark_page_dirty();
        self.touch(0, self.height, Wave::Text);
    }
}

/// What the page found under a tap: read in the page's thread by `read_tap`.
pub(super) struct TapRead {
    outcome: kb_engine::ClickKind,
    url_changes: Vec<(String, bool, String)>,
    navigation: Option<String>,
    toggled: bool,
    select: Option<kb_engine::SelectField>,
    field: Option<kb_engine::Field>,
    submit: Option<kb_engine::Submit>,
    submit_allowed: bool,
    link: Option<String>,
}

/// The page's part of a tap: the click, then the first thing under it that the browser acts on. Runs on the
/// page's thread, in one job, so a script that is busy costs one wait instead of one per question.
fn read_tap(page: &mut kb_engine::Page, x: f32, y: f32) -> TapRead {
    let mut read = TapRead {
        outcome: page.click_at(x, y),
        url_changes: Vec::new(),
        navigation: None,
        toggled: false,
        select: None,
        field: None,
        submit: None,
        submit_allowed: true,
        link: None,
    };
    if read.outcome == kb_engine::ClickKind::Prevented {
        return read;
    }
    read.url_changes = page.take_url_changes();
    read.navigation = page.take_navigation();
    if !read.url_changes.is_empty() || read.navigation.is_some() {
        return read;
    }
    // Checkboxes and radio buttons change state on tap.
    read.toggled = page.toggle_choice_at(x, y);
    if read.toggled {
        return read;
    }
    read.select = page.select_at(x, y);
    if read.select.is_some() {
        return read;
    }
    read.field = page.input_at(x, y);
    if read.field.is_some() {
        return read;
    }
    read.submit = page.form_submit_at(x, y);
    if read.submit.is_some() {
        read.submit_allowed = page.form_submit_allowed(x, y);
        return read;
    }
    read.link = page.link_at(x, y);
    read
}

impl Browser {
    pub(super) fn set_chrome(&mut self, visible: bool) {
        if self.chrome != visible {
            self.chrome = visible;
            // The page moves below the address bar when the bars are shown, so repaint it at text quality.
            // The page itself is unchanged: the cached screens are keyed by offset and stay valid, so the
            // cache is kept (clearing it here threw away the prefetched screens at every change of direction).
            self.page_changed();
            self.touch(0, self.height, Wave::Text);
        }
    }

    /// Vertical offset of the page: below the address bar while the bars are shown.
    pub(super) fn page_offset(&self) -> u32 {
        if self.chrome {
            TOP_H
        } else {
            0
        }
    }

    /// Tap feedback: the element under (x, y) turns black at once, so the press
    /// registers before the action finishes. Returns the highlighted frame, or
    /// `None` when the point is not on a tappable element.
    pub fn press(&mut self, x: f32, y: f32) -> Option<Update> {
        self.interrupt_loading();
        let (bx, by, bw, bh) = self.tappable_box(x, y)?;
        if self.last_gray.is_empty() {
            return None;
        }
        let w = self.width;
        let x0 = bx.max(0.0) as u32;
        let x1 = ((bx + bw) as u32).min(w);
        let y0 = by.max(0.0) as u32;
        let y1 = ((by + bh) as u32).min(self.height);
        if x1 <= x0 || y1 <= y0 {
            return None;
        }
        let mut gray = self.last_gray.clone();
        let bpp = self.bytes_per_pixel();
        for row in y0..y1 {
            let base = (row * w) as usize * bpp;
            for px in &mut gray[base + x0 as usize * bpp..base + x1 as usize * bpp] {
                *px = 255 - *px;
            }
        }
        self.pressed_rows = Some(((x0, x1), (y0, y1)));
        Some(Update {
            gray,
            width: w,
            height: self.height,
            rows: (y0, y1),
            cols: (x0, x1),
            wave: Wave::Fast,
        })
    }

    /// Screen box of the link under a tap, following the same layers as `tap`.
    pub(super) fn tappable_box(&mut self, x: f32, y: f32) -> Option<(f32, f32, f32, f32)> {
        let h = self.height as f32;
        if self.keyboard {
            if y < TOP_H as f32 {
                return self.ensure_field().link_box(x, y);
            }
            if y < self.kb_y() as f32 {
                let (bx, by, bw, bh) = self
                    .ensure_suggestions()
                    .link_box(x, y - TOP_H as f32)?;
                return Some((bx, by + TOP_H as f32, bw, bh));
            }
            let kb = self.kb_y() as f32;
            let layer = self.layer;
            let (bx, by, bw, bh) = self.ensure_key(layer).link_box(x, y - kb)?;
            return Some((bx, by + kb, bw, bh));
        }
        if let Some(sheet) = self.sheet {
            if y >= h - MENU_H as f32 {
                let top = h - MENU_H as f32;
                if y < top + SHEET_TITLE_H as f32 {
                    let (bx, by, bw, bh) =
                        self.ensure_sheet_header(sheet).link_box(x, y - top)?;
                    return Some((bx, by + top, bw, bh));
                }
                let body_top = top + SHEET_TITLE_H as f32;
                let (bx, by, bw, bh) = self.ensure_sheet(sheet).link_box(x, y - body_top)?;
                return Some((bx, by + body_top, bw, bh));
            }
            return None;
        }
        if self.chrome && y < TOP_H as f32 {
            return self.ensure_top().link_box(x, y);
        }
        if self.chrome && y >= h - BOT_H as f32 {
            let top = h - BOT_H as f32;
            let (bx, by, bw, bh) = self.ensure_bottom().link_box(x, y - top)?;
            return Some((bx, by + top, bw, bh));
        }
        let off = self.page_offset() as f32;
        self.page_on(move |p| p.link_box(x, y - off))
            .flatten()
            .map(|(bx, by, bw, bh)| (bx, by + off, bw, bh))
    }
}
