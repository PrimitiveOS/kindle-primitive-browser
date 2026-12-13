//! Text entry for a host with its own keyboard (the Android shell). The browser's address field takes the
//! host's typed text, and the browser draws no keyboard of its own.

use super::Browser;

impl Browser {
    /// The display state the host's menu shows: images on, reading view, bookmarked, text size.
    pub fn images_on(&self) -> bool {
        self.settings.images
    }

    pub fn reading_view(&self) -> bool {
        self.reader
    }

    pub fn bookmarked(&self) -> bool {
        self.bookmarks.iter().any(|(u, _)| *u == self.url)
    }

    pub fn text_pct(&self) -> u32 {
        self.settings.text_pct
    }

    /// Set the text size (a percent from `TEXT_STEPS`) and reflow the page. The host's Display sheet sends it.
    pub fn set_text_size(&mut self, pct: u32) -> bool {
        if !crate::settings::TEXT_STEPS.contains(&pct) || pct == self.settings.text_pct {
            return false;
        }
        self.settings.text_pct = pct;
        self.settings.save();
        self.reflow();
        true
    }

    /// Whether the host should show its native menu now (and clears the request).
    pub fn take_menu_request(&mut self) -> bool {
        std::mem::take(&mut self.menu_requested)
    }

    /// Whether the browser is still working on the screen (a tap or a load to answer, or a page being painted).
    /// The host polls faster while this holds, so the page shows its progress as it arrives.
    pub fn busy(&self) -> bool {
        !self.pending_taps.is_empty() || self.load_percent() >= 0 || self.paint.is_some()
    }

    /// Whether frames leave in color (RGB565, two bytes a pixel): the Android build. The Kindle is gray.
    pub(super) fn color_out(&self) -> bool {
        self.platform_text
    }

    /// Bytes a pixel of an output frame takes.
    pub(super) fn bytes_per_pixel(&self) -> usize {
        if self.color_out() { 2 } else { 1 }
    }

    /// Whether the host draws the bars and menu (the `android-ui` build).
    pub fn host_ui(&self) -> bool {
        self.platform_text
    }

    /// Whether the bars and the page are on screen (not the keyboard, a sheet, or quick settings). The host
    /// takes taps on the bars only then.
    pub fn bars_visible(&self) -> bool {
        !self.keyboard && self.sheet.is_none() && !self.quick && !self.find_entry
    }

    /// Whether the host should show its keyboard: the address field is being edited.
    pub fn typing(&self) -> bool {
        self.platform_text && self.keyboard && self.input_target.is_none() && !self.find_entry
    }

    /// Insert text the host typed into the field.
    pub fn type_text(&mut self, text: &str) {
        for c in text.chars() {
            self.keyboard_action(&format!("kb:c:{}", c as u32));
        }
    }

    /// Delete the character before the caret.
    pub fn delete_text(&mut self) {
        self.keyboard_action("kb:del");
    }

    /// Go: open what was typed.
    pub fn commit_text(&mut self) {
        self.keyboard_action("kb:go");
    }

    /// Stop the load in progress (the host's cancel: the page keeps its picture).
    pub fn cancel_load(&mut self) {
        self.interrupt_loading();
    }

    /// The load's progress in percent, or -1 when nothing loads.
    pub fn load_percent(&self) -> i32 {
        match self.load_progress() {
            Some(fraction) => (fraction * 100.0).round() as i32,
            None => -1,
        }
    }

    /// Cancel editing the field.
    pub fn cancel_text(&mut self) {
        self.keyboard_action("kb:cancel");
    }
}
