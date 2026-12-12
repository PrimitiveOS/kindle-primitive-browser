//! Android renderer for the Android shell in `android/` (the v0.2.0 Java UI).
//!
//! The app starts this process and talks to it over stdin and stdout. Each command is one
//! UTF-8 line: `<id> <command> [argument]`. Each reply is two length-prefixed blocks
//! (unsigned 32-bit big-endian lengths): JSON metadata, then the screen as RGB565 little-endian
//! pixels. The pixel block is empty when the screen did not change.
//!
//! Video and YouTube playback are not part of this build; their commands are accepted and ignored.

use std::{
    io::{self, BufRead, Read, Write},
    sync::mpsc,
    thread,
};

use kb_app::{Browser, Update, BOT_H, TOP_H};
use serde_json::{json, Value};

const HOME: &str = "kbp://home";
const MAX_COMMAND_BYTES: u64 = 64 * 1024;

struct Renderer {
    browser: Browser,
    width: u32,
    height: u32,
}

impl Renderer {
    fn start(width: u32, height: u32) -> Self {
        let mut browser = Browser::new(width, height);
        browser.resume(HOME);
        Self {
            browser,
            width,
            height,
        }
    }

    fn dispatch(&mut self, command: &str, argument: &str) -> Result<Option<Update>, &'static str> {
        let browser = &mut self.browser;
        match command {
            "open" | "address" if !argument.is_empty() => browser.open(argument),
            "tap" | "longpress" => {
                let (x, y): (f32, f32) = pair(argument).ok_or("Expected two touch coordinates")?;
                if !(0.0..self.width as f32).contains(&x)
                    || !(0.0..self.height as f32).contains(&y)
                {
                    return Err("Touch is outside the renderer viewport");
                }
                if command == "tap" {
                    browser.tap(x, y);
                } else {
                    browser.long_press(x, y);
                }
            }
            "scroll" => {
                let delta: f64 = argument.parse().map_err(|_| "Expected a scroll distance")?;
                if !delta.is_finite() {
                    return Err("Expected a finite scroll distance");
                }
                let limit = f64::from(self.height);
                browser.scroll(delta.clamp(-limit, limit));
                return Ok(browser.try_frame());
            }
            "swipe" => {
                // `swipe x y dx [history]`: a sideways swipe turns the history when marked as one.
                let mut fields = argument.split_whitespace();
                let (x, y, dx): (f32, f32, f64) = fields
                    .next()
                    .and_then(|x| {
                        Some((
                            x.parse().ok()?,
                            fields.next()?.parse().ok()?,
                            fields.next()?.parse().ok()?,
                        ))
                    })
                    .ok_or("Expected a swipe origin and distance")?;
                if !(0.0..self.width as f32).contains(&x)
                    || !(0.0..self.height as f32).contains(&y)
                    || !dx.is_finite()
                    || dx == 0.0
                {
                    return Err("Invalid swipe");
                }
                if fields.next() == Some("history") {
                    if dx > 0.0 {
                        browser.back();
                    } else {
                        browser.forward();
                    }
                }
                return Ok(browser.try_frame());
            }
            "back" => browser.back(),
            "forward" => browser.forward(),
            "reload" => browser.reload(),
            "tabstep" => browser.tab_step(direction(argument)?),
            "page" => browser.page_step(f64::from(direction(argument)?)),
            "find" => {
                let query: String =
                    serde_json::from_str(argument).map_err(|_| "Invalid find query")?;
                browser.search_page(&query);
                return Ok(browser.try_frame());
            }
            "findstep" => {
                browser.step_find(direction(argument)?);
                return Ok(browser.try_frame());
            }
            "action" if !argument.is_empty() => browser.action(argument),
            "poll" => return Ok(browser.tick().or_else(|| browser.page_ready())),
            "quit" => {
                browser.action("exit");
                return Ok(None);
            }
            "text" => {
                let text: String =
                    serde_json::from_str(argument).map_err(|_| "Invalid text")?;
                browser.type_text(&text);
            }
            "delete" => browser.delete_text(),
            "go" => browser.commit_text(),
            "cancel_input" => browser.cancel_text(),
            "textsize" => {
                let pct: u32 = argument.parse().map_err(|_| "Invalid text size")?;
                browser.set_text_size(pct);
            }
            // Media belongs to features this build does not have.
            "media_status" | "media_toggle" | "media_play" | "youtube_resume" => {
                return Ok(None)
            }
            "resume" => {}
            _ => return Err("Unrecognized browser command"),
        }
        Ok(browser.try_frame())
    }
}

fn direction(argument: &str) -> Result<i32, &'static str> {
    match argument {
        "-1" => Ok(-1),
        "1" => Ok(1),
        _ => Err("Expected a direction of -1 or 1"),
    }
}

fn pair<T: std::str::FromStr>(argument: &str) -> Option<(T, T)> {
    let mut fields = argument.split_whitespace();
    let a = fields.next()?.parse().ok()?;
    let b = fields.next()?.parse().ok()?;
    fields.next().is_none().then_some((a, b))
}

/// The screen as RGB565, little-endian (the Java side copies it into an RGB_565 bitmap).
fn rgb565(update: &Update) -> Vec<u8> {
    // The browser draws color frames as RGB565 already.
    if update.bytes_per_pixel() == 2 {
        return update.gray.clone();
    }
    update
        .gray
        .iter()
        .flat_map(|&gray| {
            let value = (u16::from(gray >> 3) << 11)
                | (u16::from(gray >> 2) << 5)
                | u16::from(gray >> 3);
            value.to_le_bytes()
        })
        .collect()
}

fn write_block(output: &mut impl Write, bytes: &[u8]) -> io::Result<()> {
    let length = u32::try_from(bytes.len()).map_err(io::Error::other)?;
    output.write_all(&length.to_be_bytes())?;
    output.write_all(bytes)
}

fn send(output: &mut impl Write, mut metadata: Value, frame: Option<&Update>) -> io::Result<()> {
    let pixels = match frame {
        Some(frame) => {
            let pixels = frame.width as usize * frame.height as usize;
            if frame.gray.len() != pixels && frame.gray.len() != 2 * pixels {
                return Err(io::Error::other("renderer frame size mismatch"));
            }
            metadata["width"] = json!(frame.width);
            metadata["height"] = json!(frame.height);
            rgb565(frame)
        }
        None => Vec::new(),
    };
    write_block(output, &serde_json::to_vec(&metadata)?)?;
    write_block(output, &pixels)?;
    output.flush()
}

/// Bar controls the native shell takes taps on: the menu, the loading-time back and address actions, and the
/// reload button. Every other tap on the bars is passed to the browser.
fn controls(width: u32, height: u32) -> Value {
    let bar_y = height.saturating_sub(BOT_H);
    let cell = width / 5;
    json!([
        ["back", [0, bar_y, cell, BOT_H]],
        ["menu", [4 * cell, bar_y, width - 4 * cell, BOT_H]],
        ["address", [0, 0, width.saturating_sub(TOP_H), TOP_H]],
        ["reload", [width.saturating_sub(TOP_H), 0, TOP_H, TOP_H]],
    ])
}

fn respond(
    output: &mut impl Write,
    renderer: Option<&Renderer>,
    update: Result<Option<Update>, &'static str>,
    menu: bool,
) -> io::Result<()> {
    let error = update.as_ref().err().copied();
    let update = update.ok().flatten();
    let browser = renderer.map(|renderer| &renderer.browser);
    let (find_query, find_index, find_count) = browser.map_or(("", 0, 0), Browser::find_position);
    let typing = browser.is_some_and(Browser::typing);
    let progress = browser.map_or(-1, Browser::load_percent);
    let page_turns = renderer.map(|renderer| {
        let scroll = renderer.browser.scroll_pos();
        let below = scroll + f64::from(renderer.height) < renderer.browser.content_height();
        json!({"previous": scroll > 0.0, "next": below, "toolbarHeight": BOT_H})
    });
    let metadata = json!({
        "url": browser.map_or("", Browser::url).chars().take(8192).collect::<String>(),
        "title": browser
            .map_or(String::new(), Browser::title)
            .chars()
            .take(1024)
            .collect::<String>(),
        "canGoBack": browser.is_some_and(Browser::can_go_back),
        "canGoForward": browser.is_some_and(Browser::can_go_forward),
        "exit": browser.is_some_and(Browser::exit_requested),
        "error": error,
        "typing": typing,
        "progress": progress,
        "menu": menu,
        "busy": browser.is_some_and(Browser::busy),
        "controls": renderer
            .filter(|r| r.browser.host_ui() && r.browser.bars_visible())
            .map(|r| controls(r.width, r.height)),
        "complete": true,
        "pageTurns": page_turns,
        "findQuery": find_query,
        "findIndex": find_index,
        "findCount": find_count,
        "images": browser.map_or(true, Browser::images_on),
        "textSize": browser.map_or(100, Browser::text_pct),
        "reader": browser.is_some_and(Browser::reading_view),
        "marked": browser.is_some_and(Browser::bookmarked),
    });
    send(output, metadata, update.as_ref())
}

fn read_commands(tx: mpsc::SyncSender<io::Result<String>>) {
    let mut input = io::stdin().lock();
    loop {
        let mut line = String::new();
        match (&mut input).take(MAX_COMMAND_BYTES).read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                if tx.send(Ok(line)).is_err() {
                    break;
                }
            }
            Err(error) => {
                let _ = tx.send(Err(error));
                break;
            }
        }
    }
}

fn main() -> io::Result<()> {
    let (tx, rx) = mpsc::sync_channel(1);
    thread::spawn(move || read_commands(tx));
    let mut output = io::BufWriter::new(io::stdout().lock());
    let mut renderer: Option<Renderer> = None;
    for line in rx {
        let line = line?;
        if !line.ends_with('\n') {
            return respond(
                &mut output,
                renderer.as_ref(),
                Err("Incomplete or oversized command"),
                false,
            );
        }
        let line = line.trim();
        // A cancel is not a command: it stops the load in progress and gets no reply.
        if let Some(cancelled) = line.strip_prefix("cancel ") {
            if cancelled.trim().parse::<u32>().is_ok() {
                if let Some(renderer) = renderer.as_mut() {
                    renderer.browser.cancel_load();
                }
            }
            continue;
        }
        let (id, line) = line.split_once(' ').unwrap_or((line, ""));
        id.parse::<u32>().map_err(io::Error::other)?;
        let (command, argument) = line.split_once(' ').unwrap_or((line, ""));
        let started = std::time::Instant::now();
        let update = match command {
            "size" => match pair::<u32>(argument) {
                Some((width, height))
                    if (320..=1600).contains(&width) && (960..=2000).contains(&height) =>
                {
                    if !renderer
                        .as_ref()
                        .is_some_and(|r| r.width == width && r.height == height)
                    {
                        if let Some(mut previous) = renderer.take() {
                            previous.browser.action("exit");
                        }
                        renderer = Some(Renderer::start(width, height));
                    }
                    Ok(renderer.as_mut().and_then(|r| r.browser.try_frame()))
                }
                _ => Err("Expected a viewport from 320×960 to 1600×2000 pixels"),
            },
            "quit" if renderer.is_none() => Ok(None),
            _ => match renderer.as_mut() {
                Some(renderer) => renderer.dispatch(command, argument),
                None => Err("Set the viewport before navigating"),
            },
        };
        let dispatched = started.elapsed();
        let had_frame = matches!(&update, Ok(Some(_)));
        let menu = renderer.as_mut().is_some_and(|r| r.browser.take_menu_request());
        respond(&mut output, renderer.as_ref(), update, menu)?;
        // Timing for troubleshooting the Android responsiveness: command, time to compute, time to reply.
        eprintln!("[cmd] {command} compute={:?} reply={:?} frame={had_frame}", dispatched, started.elapsed() - dispatched);
        if command == "quit" || renderer.as_ref().is_some_and(|r| r.browser.exit_requested()) {
            return Ok(());
        }
    }
    Ok(())
}
