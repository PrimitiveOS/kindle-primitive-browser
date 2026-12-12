//! JavaScript for web pages: QuickJS (via rquickjs) with a small DOM API over
//! blitz-dom. Scripts run once at load, timers run after them within a budget,
//! and clicks dispatch to listeners registered from script.
//!
//! Limits: 24 MB heap, 3 s per script/timer slice (interrupt handler), and
//! `fetch` is synchronous under a Promise. Not implemented: `innerHTML` reads,
//! `document.write`, modules and imports, WebSockets, XHR.

mod crypto;
mod storage;
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    time::{Duration, Instant},
};

use blitz_dom::{LocalName, Namespace, NodeData, QualName};
use blitz_html::HtmlDocument;
use blitz_traits::node_id::NodeId;
use rquickjs::{context::EvalOptions, Context, Ctx, Function, Object, Runtime};

const PRELUDE: &str = include_str!("prelude.js");
const MEMORY_LIMIT: usize = 256 * 1024 * 1024;
/// Time budget for one script or one timer pass.
/// The time a script or timer slice may run before the page yields. `KB_JS_BUDGET_MS` overrides it (for measuring a
/// site's needs); the default is 3 s.
pub fn slice() -> Duration {
    static SLICE: std::sync::OnceLock<Duration> = std::sync::OnceLock::new();
    *SLICE.get_or_init(|| {
        std::env::var("KB_JS_BUDGET_MS")
            .ok()
            .and_then(|ms| ms.parse::<u64>().ok())
            .map(Duration::from_millis)
            .unwrap_or(Duration::from_secs(3))
    })
}

/// Shared document handle. The page and the script engine both hold one.
pub type Doc = Rc<RefCell<HtmlDocument>>;

/// Result of dispatching a click into script.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Click {
    /// No listener on the path: the caller handles it (links, etc.).
    None,
    /// Listeners ran; the default action should still happen.
    Handled,
    /// A listener called preventDefault; skip the default action.
    Prevented,
}

pub struct Js {
    rt: Runtime,
    ctx: Context,
    deadline: Rc<Cell<Instant>>,
    /// An address the page script asked to load (`location.href = …`), until the browser takes it.
    nav: Rc<RefCell<Option<String>>>,
    /// An address the page set with history.pushState/replaceState, until the browser shows it.
    url_change: Rc<RefCell<Vec<(String, bool, String)>>>,
}

/// Page fetch hook: `(url) -> Option<[status, final_url, body]>`.
/// Sends a request for a page script: (method, url, headers as name/value pairs, body) -> [status, final url, body].
pub type HttpGet = Rc<dyn Fn(&str, &str, &[String], Option<String>) -> Option<Vec<String>>>;

impl Js {
    /// Create a script engine for `doc`, with `url` as the page location.
    pub fn new(doc: Doc, url: &str, http: HttpGet, width: f32, height: f32, scale: f32) -> Result<Js, String> {
        let rt = Runtime::new().map_err(|e| e.to_string())?;
        rt.set_memory_limit(MEMORY_LIMIT);
        // A promise rejected with no handler is reported, as a browser's console reports it.
        rt.set_host_promise_rejection_tracker(Some(Box::new(|_ctx, _promise, reason, handled| {
            if handled {
                return;
            }
            let (text, frames) = match reason.as_object() {
                Some(o) => {
                    let message: String = o.get("message").unwrap_or_default();
                    let stack: String = o.get("stack").unwrap_or_default();
                    let frames: Vec<&str> = stack.lines().take(3).map(str::trim).collect();
                    (message, frames.join(" | "))
                }
                None => (
                    reason.as_string().and_then(|s| s.to_string().ok()).unwrap_or_else(|| "a value that is not an error".to_string()),
                    String::new(),
                ),
            };
            eprintln!("[js] unhandled promise rejection: {text} [{frames}]");
        })));
        let deadline = Rc::new(Cell::new(Instant::now() + slice()));
        let d = deadline.clone();
        rt.set_interrupt_handler(Some(Box::new(move || Instant::now() > d.get())));
        let ctx = Context::full(&rt).map_err(|e| e.to_string())?;
        let url = url.to_string();
        let nav: Rc<RefCell<Option<String>>> = Rc::new(RefCell::new(None));
        let url_change: Rc<RefCell<Vec<(String, bool, String)>>> = Rc::new(RefCell::new(Vec::new()));
        ctx.with(|ctx| -> rquickjs::Result<()> {
            install_natives(&ctx, doc, http, nav.clone(), url_change.clone(), url.as_str())?;
            ctx.globals().set("__kbUrl", url)?;
            ctx.globals().set("__kbCssWidth", width)?;
            ctx.globals().set("__kbCssHeight", height)?;
            ctx.globals().set("__kbDevicePixelRatio", scale)?;
            ctx.eval_with_options::<(), _>(PRELUDE, sloppy("prelude"))?;
            Ok(())
        })
        .map_err(|e| format!("js init failed: {e}"))?;
        Ok(Js { rt, ctx, deadline, nav, url_change })
    }

    /// Run one script. Errors are reported to stderr and do not stop the page.
    pub fn run(&self, code: &str, name: &str) {
        self.deadline.set(Instant::now() + slice());
        self.ctx.with(|ctx| {
            if let Err(e) = ctx.eval_with_options::<(), _>(code, sloppy(name)) {
                report(&ctx, name, &e.to_string());
            }
        });
        self.drain_jobs();
    }

    /// Run queued timers and promise jobs within one time slice. Returns true when the slice ended at its budget
    /// with work possibly left (the caller may run another slice); false when the page was idle.
    pub fn run_timers(&self) -> bool {
        self.deadline.set(Instant::now() + slice());
        self.ctx.with(|ctx| {
            // Pages wait for DOMContentLoaded/load before finishing their setup.
            if let Err(error) = ctx.eval::<(), _>("typeof __fireLoadEvents === 'function' && __fireLoadEvents()") {
                report(&ctx, "load events", &error.to_string());
            }
        });
        self.drain_jobs();
        self.run_due_timers();
        Instant::now() >= self.deadline.get()
    }

    /// Call the ResizeObserver callbacks whose boxes changed since they were last delivered. Returns true
    /// when a callback ran (the page may have changed, so the caller lays out again).
    pub fn deliver_resize_observers(&self) -> bool {
        self.deadline.set(Instant::now() + slice());
        let delivered = self.ctx.with(|ctx| match ctx.eval::<bool, _>("__kb.deliverResizeObservers()") {
            Ok(delivered) => delivered,
            Err(error) => {
                report(&ctx, "ResizeObserver", &error.to_string());
                false
            }
        });
        self.drain_host();
        delivered
    }

    /// Evaluate `code` in the page and return the result as text (objects as JSON). For the simulator's debug
    /// command; errors are reported to stderr and returned as text.
    pub fn eval_text(&self, code: &str) -> String {
        self.deadline.set(Instant::now() + slice());
        let out = self.ctx.with(|ctx| {
            let _ = ctx.globals().set("__kbEvalSrc", code);
            match ctx.eval::<String, _>("(function () { const v = (0, eval)(globalThis.__kbEvalSrc); return typeof v === 'string' ? v : JSON.stringify(v) === undefined ? String(v) : JSON.stringify(v); })()") {
                Ok(text) => text,
                Err(error) => {
                    report(&ctx, "eval", &error.to_string());
                    format!("error: {error}")
                }
            }
        });
        self.drain_jobs();
        out
    }

    /// Report the IntersectionObserver targets whose visibility changed since the last check (after layout or
    /// a scroll). Returns true when a callback ran, so the caller lays out again.
    pub fn check_intersections(&self) -> bool {
        self.deadline.set(Instant::now() + slice());
        let ran = self.ctx.with(|ctx| match ctx.eval::<bool, _>("__kb.checkIntersections()") {
            Ok(ran) => ran,
            Err(error) => {
                report(&ctx, "IntersectionObserver", &error.to_string());
                false
            }
        });
        self.drain_host();
        ran
    }

    /// Run due timers one at a time within the slice. A timer is a task of its own: promise jobs it
    /// queued run before the next timer, and a timer cancelled by one of them does not run.
    fn run_due_timers(&self) -> bool {
        const LIMIT: usize = 500;
        let mut changed = false;
        self.ctx.with(|ctx| {
            let runner = ctx
                .globals()
                .get::<_, Object>("__kb")
                .and_then(|api| api.get::<_, Function>("runTimer"));
            let run_timer = match runner {
                Ok(run_timer) => run_timer,
                Err(error) => {
                    report(&ctx, "timers", &error.to_string());
                    return;
                }
            };
            for completed in 0..=LIMIT {
                while Instant::now() < self.deadline.get() && ctx.execute_pending_job() {
                    changed = true;
                }
                if completed == LIMIT || Instant::now() >= self.deadline.get() {
                    break;
                }
                match run_timer.call::<_, bool>(()) {
                    Ok(true) => changed = true,
                    Ok(false) => break,
                    Err(error) => {
                        report(&ctx, "timer", &error.to_string());
                        break;
                    }
                }
            }
        });
        changed
    }

    /// Make `node` the script that is running (`document.currentScript`), or none when `None`.
    pub fn set_current_script(&self, node: Option<u64>) {
        self.ctx.with(|ctx| {
            let result = (|| -> rquickjs::Result<()> {
                let kb: Object = ctx.globals().get("__kb")?;
                let set: Function = kb.get("setCurrentScript")?;
                set.call((node.map_or(-1.0, |n| n as f64),))
            })();
            if let Err(e) = result {
                report(&ctx, "currentScript", &e.to_string());
            }
        });
    }

    /// The address a script asked the page to load, once: the browser loads it in place of the page.
    pub fn take_navigation(&self) -> Option<String> {
        self.nav.borrow_mut().take()
    }

    /// The address a script set with history.pushState or replaceState, if any (taken once).
    pub fn take_url_changes(&self) -> Vec<(String, bool, String)> {
        std::mem::take(&mut *self.url_change.borrow_mut())
    }

    /// Deliver popstate for an entry the page pushed: `state_json` is the state it was pushed with.
    pub fn pop_state(&self, state_json: &str) {
        self.deadline.set(Instant::now() + slice());
        let _ = self.ctx.with(|ctx| -> rquickjs::Result<()> {
            let kb: Object = ctx.globals().get("__kb")?;
            let f: Function = kb.get("popState")?;
            f.call::<_, ()>((state_json.to_string(),))
        });
        self.drain_host();
    }

    /// Keep location reads consistent after the browser follows a fragment link.
    pub fn set_location(&self, url: &str) {
        self.deadline.set(Instant::now() + slice());
        self.ctx.with(|ctx| {
            let result = (|| -> rquickjs::Result<()> {
                let kb: Object = ctx.globals().get("__kb")?;
                let update: Function = kb.get("setLocation")?;
                update.call((url,))
            })();
            if let Err(e) = result {
                report(&ctx, "location", &e.to_string());
            }
        });
    }

    /// Dispatch a click at `node` through its ancestors.
    /// Send an event of type `kind` (`input`, `change`, `submit`, ...) to the page's listeners on `node`.
    pub fn event(&self, node: NodeId, kind: &str) -> Click {
        self.deadline.set(Instant::now() + slice());
        let id = node.as_u64() as f64;
        let code = self.ctx.with(|ctx| -> rquickjs::Result<i32> {
            let kb: Object = ctx.globals().get("__kb")?;
            let f: Function = kb.get("event")?;
            f.call((id, kind.to_string()))
        });
        self.drain_host();
        match code {
            Ok(1) => Click::Handled,
            Ok(2) => Click::Prevented,
            _ => Click::None,
        }
    }

    pub fn click(&self, node: NodeId) -> Click {
        self.deadline.set(Instant::now() + slice());
        let id = node.as_u64() as f64;
        let code = self.ctx.with(|ctx| -> rquickjs::Result<i32> {
            let kb: Object = ctx.globals().get("__kb")?;
            let f: Function = kb.get("click")?;
            f.call((id,))
        });
        self.drain_host();
        match code {
            Ok(1) => Click::Handled,
            Ok(2) => Click::Prevented,
            _ => Click::None,
        }
    }

    /// Settle the page after a load step: run promise jobs and the dynamic scripts the page queued while they ran.
    fn drain_jobs(&self) {
        self.settle_jobs();
    }

    /// Settle the page after a host event or observer callback. These can schedule React's work (passive effects, a
    /// script) as a timer, and the load loop has ended by then, so the timers that are due run here too, within this
    /// entry point's time slice.
    fn drain_host(&self) {
        self.settle_jobs();
        self.run_due_timers();
        self.settle_jobs();
    }

    fn settle_jobs(&self) {
        while let Ok(true) = self.rt.execute_pending_job() {}
        self.ctx.with(|ctx| {
            if let Err(error) = ctx.eval::<(), _>("typeof __kb !== 'undefined' && __kb.flushScripts && __kb.flushScripts()") {
                report(&ctx, "scripts", &error.to_string());
            }
        });
        while let Ok(true) = self.rt.execute_pending_job() {}
    }
}

/// Web pages are sloppy-mode scripts (implicit globals, `this` in functions).
fn sloppy(name: &str) -> EvalOptions {
    let mut opts = EvalOptions::default();
    opts.strict = false;
    opts.filename = Some(name.to_string());
    opts
}

fn report(ctx: &Ctx<'_>, name: &str, msg: &str) {
    // The pending exception is an Error object: pull out message and first stack line.
    let exc = ctx.catch();
    let detail = match exc.as_object() {
        Some(o) => {
            let message: String = o.get("message").unwrap_or_default();
            let stack: String = o.get("stack").unwrap_or_default();
            // The first frames show where the error happened (script URL and line).
            let frames: Vec<&str> = stack.lines().take(3).map(str::trim).collect();
            format!("{message} [{}]", frames.join(" | "))
        }
        None => exc.as_string().and_then(|s| s.to_string().ok()).unwrap_or_default(),
    };
    eprintln!("[js] {name}: {msg}: {}", detail.trim());
}

/// A copy of `src` (its element name and attributes, and its children when `deep`), detached from
/// the page. Text nodes are copied as text.
fn clone_subtree(doc: &mut HtmlDocument, src: NodeId, deep: bool) -> Option<NodeId> {
    let (text, comment, element, children) = {
        let node = doc.get_node(src)?;
        let text = node.text_data().map(|t| t.content.to_string());
        let comment = match &node.data {
            NodeData::Comment { contents } => Some(contents.to_string()),
            _ => None,
        };
        let element = node
            .element_data()
            .map(|e| (e.name.clone(), e.attrs.iter().cloned().collect::<Vec<_>>()));
        let children: Vec<NodeId> = if deep { node.children.iter().copied().collect() } else { Vec::new() };
        (text, comment, element, children)
    };
    if let Some(content) = text {
        return Some(doc.mutate().create_text_node(&content));
    }
    if let Some(contents) = comment {
        return Some(doc.mutate().create_comment_node(&contents));
    }
    let (name, attrs) = element?;
    let copy = doc.mutate().create_element(name, attrs);
    for child in children {
        if let Some(c) = clone_subtree(doc, child, true) {
            doc.mutate().append_children(copy, &[c]);
        }
    }
    Some(copy)
}

/// Run a DOM operation. The layout engine panics on a node id that is no longer in the document;
/// such an operation does nothing, and the page keeps running.
fn guarded<T: Default>(op: impl FnOnce() -> T) -> T {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(op)).unwrap_or_default()
}

fn node_of(v: f64) -> Option<NodeId> {
    (v >= 0.0 && v.is_finite()).then(|| NodeId::from_u64(v as u64))
}

fn html_name(local: &str) -> QualName {
    QualName::new(None, Namespace::from("http://www.w3.org/1999/xhtml"), LocalName::from(local))
}

fn attr_name(local: &str) -> QualName {
    QualName::new(None, Namespace::from(""), LocalName::from(local))
}

fn install_natives(ctx: &Ctx<'_>, doc: Doc, http: HttpGet, nav: Rc<RefCell<Option<String>>>, url_change: Rc<RefCell<Vec<(String, bool, String)>>>, page_url: &str) -> rquickjs::Result<()> {
    let n = Object::new(ctx.clone())?;
    crypto::install(ctx, &n, page_url)?;
    // setUrl(url, replace, stateJson): replace is true for replaceState and false for pushState.
    n.set("setUrl", Function::new(ctx.clone(), move |url: String, replace: bool, state: String| { url_change.borrow_mut().push((url, replace, state)); })?)?;

    // ---- queries ----
    let d = doc.clone();
    n.set("qs", Function::new(ctx.clone(), move |sel: String, scope: f64| -> Option<f64> {
        guarded(|| {
        let doc = d.borrow();
        let found = match node_of(scope) {
            Some(s) => doc.query_selector_in(s, &sel).ok().flatten(),
            None => doc.query_selector(&sel).ok().flatten(),
        };
        found.map(|id| id.as_u64() as f64)
        })
    })?)?;

    let d = doc.clone();
    n.set("qsa", Function::new(ctx.clone(), move |sel: String, scope: f64| -> Vec<f64> {
        guarded(|| {
        let doc = d.borrow();
        let found = match node_of(scope) {
            Some(s) => doc.query_selector_all_in(s, &sel).ok(),
            None => doc.query_selector_all(&sel).ok(),
        };
        found.map(|v| v.iter().map(|id| id.as_u64() as f64).collect()).unwrap_or_default()
        })
    })?)?;

    let d = doc.clone();
    n.set("byId", Function::new(ctx.clone(), move |id: String| -> Option<f64> {
        guarded(|| {
        d.borrow().get_element_by_id(&id).map(|n| n.as_u64() as f64)
        })
    })?)?;

    // ---- reads ----
    let d = doc.clone();
    n.set("tag", Function::new(ctx.clone(), move |id: f64| -> Option<String> {
        guarded(|| {
        let doc = d.borrow();
        let node = doc.get_node(node_of(id)?)?;
        Some(match (node.element_data(), &node.data) {
            (Some(el), _) => el.name.local.to_string().to_ascii_uppercase(),
            (None, NodeData::Comment { .. }) => "#comment".to_string(),
            (None, _) => "#TEXT".to_string(),
        })
        })
    })?)?;

    let d = doc.clone();
    n.set("getText", Function::new(ctx.clone(), move |id: f64| -> Option<String> {
        guarded(|| {
        let doc = d.borrow();
        let node = doc.get_node(node_of(id)?)?;
        // A comment's text is its contents; the text of an element or text node is its descendants' text.
        match &node.data {
            NodeData::Comment { contents } => Some(contents.to_string()),
            _ => Some(node.text_content()),
        }
        })
    })?)?;

    let d = doc.clone();
    n.set("getAttr", Function::new(ctx.clone(), move |id: f64, name: String| -> Option<String> {
        guarded(|| {
        let doc = d.borrow();
        let node = doc.get_node(node_of(id)?)?;
        node.attr(LocalName::from(name.as_str())).map(str::to_string)
        })
    })?)?;

    let d = doc.clone();
    n.set("parent", Function::new(ctx.clone(), move |id: f64| -> Option<f64> {
        guarded(|| {
        let doc = d.borrow();
        doc.get_node(node_of(id)?)?.parent.map(|p| p.as_u64() as f64)
        })
    })?)?;

    let d = doc.clone();
    n.set("children", Function::new(ctx.clone(), move |id: f64| -> Vec<f64> {
        guarded(|| {
        let doc = d.borrow();
        let Some(node) = node_of(id).and_then(|i| doc.get_node(i)) else { return Vec::new() };
        node.children
            .iter()
            .filter(|c| doc.get_node(**c).map_or(false, |n| n.is_element()))
            .map(|c| c.as_u64() as f64)
            .collect()
        })
    })?)?;

    let d = doc.clone();
    n.set("matches", Function::new(ctx.clone(), move |id: f64, sel: String| -> bool {
        guarded(|| {
        let doc = d.borrow();
        match node_of(id) {
            Some(node) => doc.matches_selector(node, &sel).unwrap_or(false),
            None => false,
        }
        })
    })?)?;

    // Next (dir = 1) or previous (dir = -1) element sibling.
    let d = doc.clone();
    n.set("sibling", Function::new(ctx.clone(), move |id: f64, dir: f64| -> Option<f64> {
        guarded(|| {
        let doc = d.borrow();
        let node = doc.get_node(node_of(id)?)?;
        let parent = doc.get_node(node.parent?)?;
        let idx = parent.children.iter().position(|c| *c == node.id)?;
        let mut i = idx as isize;
        loop {
            i += if dir < 0.0 { -1 } else { 1 };
            if i < 0 || i as usize >= parent.children.len() {
                return None;
            }
            let c = parent.children[i as usize];
            if doc.get_node(c).map_or(false, |n| n.is_element()) {
                return Some(c.as_u64() as f64);
            }
        }
        })
    })?)?;

    // ---- writes ----
    let d = doc.clone();
    n.set("create", Function::new(ctx.clone(), move |tag: String| -> f64 {
        guarded(|| {
        let mut doc = d.borrow_mut();
        let id = doc.mutate().create_element(html_name(&tag.to_ascii_lowercase()), Vec::new());
        id.as_u64() as f64
        })
    })?)?;

    // The contents of a <template> (the parser keeps them apart from the element's own children). Created when the
    // template has none yet; -1 for a node that is not a template.
    let d = doc.clone();
    n.set("templateContents", Function::new(ctx.clone(), move |id: f64| -> f64 {
        guarded(|| {
        let Some(template) = node_of(id) else { return -1.0 };
        let mut doc = d.borrow_mut();
        let is_template = doc.get_node(template).and_then(|n| n.element_data()).is_some_and(|e| &*e.name.local == "template");
        if !is_template { return -1.0; }
        let contents = doc.mutate().template_contents(template).as_u64() as f64;
        contents
        })
    })?)?;

    let d = doc.clone();
    n.set("clone", Function::new(ctx.clone(), move |id: f64, deep: bool| -> f64 {
        guarded(|| {
        let Some(src) = node_of(id) else { return -1.0 };
        let mut doc = d.borrow_mut();
        clone_subtree(&mut doc, src, deep).map_or(-1.0, |c| c.as_u64() as f64)
        })
    })?)?;

    let d = doc.clone();
    n.set("text", Function::new(ctx.clone(), move |text: String| -> f64 {
        guarded(|| {
        let mut doc = d.borrow_mut();
        let id = doc.mutate().create_text_node(&text);
        id.as_u64() as f64
        })
    })?)?;

    // A comment node with the given text (`document.createComment`).
    let d = doc.clone();
    n.set("comment", Function::new(ctx.clone(), move |text: String| -> f64 {
        guarded(|| {
        let mut doc = d.borrow_mut();
        let id = doc.mutate().create_comment_node(&text);
        id.as_u64() as f64
        })
    })?)?;

    let d = doc.clone();
    n.set("setText", Function::new(ctx.clone(), move |id: f64, text: String| {
        guarded(|| {
        let Some(id) = node_of(id) else { return };
        let mut doc = d.borrow_mut();
        // A comment's text is replaced in place: a comment has no children, and its contents are plain text.
        if let Some(NodeData::Comment { contents }) = doc.get_node_mut(id).map(|node| &mut node.data) {
            *contents = text.into();
            return;
        }
        let is_text = doc.get_node(id).map_or(false, |n| n.is_text_node());
        let mut m = doc.mutate();
        if is_text {
            // A text node holds its own text: replace the text, not its (non-existent) children.
            m.set_node_text(id, &text);
            return;
        }
        m.remove_and_drop_all_children(id);
        let t = m.create_text_node(&text);
        m.append_children(id, &[t]);
        })
    })?)?;

    // Child nodes as scripts see them: elements, text and comments, in document order. Comments are kept because
    // page code reads them as markers (React's streaming boundaries are comments).
    let d = doc.clone();
    n.set("childNodes", Function::new(ctx.clone(), move |id: f64| -> Vec<f64> {
        guarded(|| {
            let doc = d.borrow();
            let Some(node) = node_of(id).and_then(|i| doc.get_node(i)) else { return Vec::new() };
            node.children
                .iter()
                .filter(|c| {
                    doc.get_node(**c).map_or(false, |n| {
                        n.is_element() || n.is_text_node() || matches!(n.data, NodeData::Comment { .. })
                    })
                })
                .map(|c| c.as_u64() as f64)
                .collect()
        })
    })?)?;

    // DOM node type: 1 element, 3 text.
    let d = doc.clone();
    // Border-box and content-box sizes of each element after layout, in CSS pixels (unzoomed), as
    // [padding left, padding top, content width, content height, border-box width, border-box height,
    // vertical writing mode, zoom]. Elements without a box report zeros.
    let layout_doc = doc.clone();
    n.set("resizeBoxes", Function::new(ctx.clone(), move |ids: Vec<f64>| -> Vec<Vec<f64>> {
        let doc = layout_doc.borrow();
        ids.into_iter().map(|raw| {
            let Some(id) = node_of(raw) else { return vec![0.0; 8] };
            let Some(node) = doc.get_node(id).filter(|node| node.has_boxes() && !node.is_non_atomic_inline())
                else { return vec![0.0; 8] };
            let layout = node.unrounded_layout();
            let width = layout.size.width - layout.border.left - layout.border.right
                - layout.padding.left - layout.padding.right - layout.scrollbar_size.width;
            let height = layout.size.height - layout.border.top - layout.border.bottom
                - layout.padding.top - layout.padding.bottom - layout.scrollbar_size.height;
            let (zoom, vertical) = node.primary_styles().map_or((1.0, false), |style| {
                (style.effective_zoom.value(), style.writing_mode.is_vertical())
            });
            let css_px = |length: f32| f64::from(length / zoom);
            vec![css_px(layout.padding.left), css_px(layout.padding.top), css_px(width.max(0.0)),
                css_px(height.max(0.0)), css_px(layout.size.width), css_px(layout.size.height),
                f64::from(u8::from(vertical)), f64::from(zoom)]
        }).collect()
    })?)?;

    // Where each element is on the page, in CSS pixels from the top-left of the document: [x, y, width, height].
    // An element without layout yet (or not rendered) gives an empty list, so observers can wait for it.
    let rect_doc = doc.clone();
    n.set("elementRects", Function::new(ctx.clone(), move |ids: Vec<f64>| -> Vec<Vec<f64>> {
        let doc = rect_doc.borrow();
        ids.into_iter().map(|raw| {
            let Some(id) = node_of(raw) else { return Vec::new() };
            let Some(mut node) = doc.get_node(id).filter(|node| node.has_boxes()) else { return Vec::new() };
            // An inline element (a plain link, say) has no box of its own. Its text sits in its parent block,
            // which stands in for it; a parent of zero size gives a zero box, which counts as not visible.
            if node.unrounded_layout().size.width <= 0.0 && node.unrounded_layout().size.height <= 0.0 {
                match node.parent.and_then(|p| doc.get_node(p)).filter(|p| p.has_boxes()) {
                    Some(parent) => node = parent,
                    None => return Vec::new(),
                }
            }
            let size = node.unrounded_layout().size;
            let origin = node.absolute_position(0.0, 0.0);
            vec![f64::from(origin.x), f64::from(origin.y), f64::from(size.width), f64::from(size.height)]
        }).collect()
    })?)?;
    // The page's scroll position from the top, in CSS pixels.
    let scroll_doc = doc.clone();
    n.set("scrollY", Function::new(ctx.clone(), move || -> f64 { scroll_doc.borrow().viewport_scroll().y })?)?;

    // The browser's User-Agent, as the platform sets it (the same one web requests send).
    n.set("userAgent", Function::new(ctx.clone(), || -> String { kb_platform::user_agent() })?)?;

    n.set("nodeType", Function::new(ctx.clone(), move |id: f64| -> f64 {
        guarded(|| {
            let doc = d.borrow();
            match node_of(id).and_then(|i| doc.get_node(i)) {
                Some(n) if n.is_text_node() => 3.0,
                Some(n) if n.is_element() => 1.0,
                _ => 8.0,
            }
        })
    })?)?;

    let d = doc.clone();
    n.set("setHtml", Function::new(ctx.clone(), move |id: f64, html: String| {
        guarded(|| {
        let Some(id) = node_of(id) else { return };
        d.borrow_mut().mutate().set_inner_html(id, &html);
        })
    })?)?;

    let d = doc.clone();
    n.set("setAttr", Function::new(ctx.clone(), move |id: f64, name: String, value: String| {
        guarded(|| {
        let Some(id) = node_of(id) else { return };
        d.borrow_mut().mutate().set_attribute(id, attr_name(&name), &value);
        })
    })?)?;

    let d = doc.clone();
    n.set("delAttr", Function::new(ctx.clone(), move |id: f64, name: String| {
        guarded(|| {
        let Some(id) = node_of(id) else { return };
        d.borrow_mut().mutate().clear_attribute(id, attr_name(&name));
        })
    })?)?;

    let d = doc.clone();
    n.set("setStyle", Function::new(ctx.clone(), move |id: f64, prop: String, value: String| {
        guarded(|| {
        let Some(id) = node_of(id) else { return };
        d.borrow_mut().mutate().set_style_property(id, &prop, &value);
        })
    })?)?;

    let d = doc.clone();
    n.set("append", Function::new(ctx.clone(), move |parent: f64, child: f64| {
        guarded(|| {
        let (Some(p), Some(c)) = (node_of(parent), node_of(child)) else { return };
        // A node the page dropped (its old children after innerHTML) is gone: nothing to append.
        let mut doc = d.borrow_mut();
        if doc.get_node(p).is_none() || doc.get_node(c).is_none() {
            return;
        }
        doc.mutate().append_children(p, &[c]);
        })
    })?)?;

    let d = doc.clone();
    n.set("insertBefore", Function::new(ctx.clone(), move |parent: f64, child: f64, before: f64| {
        guarded(|| {
        let (Some(p), Some(c)) = (node_of(parent), node_of(child)) else { return };
        let mut doc = d.borrow_mut();
        if doc.get_node(p).is_none() || doc.get_node(c).is_none() {
            return;
        }
        let mut m = doc.mutate();
        match node_of(before) {
            Some(b) => m.insert_nodes_before(b, &[c]),
            None => m.append_children(p, &[c]),
        }
        })
    })?)?;

    let d = doc.clone();
    n.set("remove", Function::new(ctx.clone(), move |id: f64| {
        guarded(|| {
        let Some(id) = node_of(id) else { return };
        d.borrow_mut().mutate().remove_node(id);
        })
    })?)?;

    // ---- host services ----
    n.set("log", Function::new(ctx.clone(), |msg: String| {
        eprintln!("[js] {msg}");
    })?)?;

    let h = http.clone();
    n.set("httpGet", Function::new(ctx.clone(), move |url: String| -> Option<Vec<String>> {
        guarded(|| {
        h("GET", &url, &[], None)
        })
    })?)?;

    // A script a page inserts while it runs: its text, when the address answers with a script (not a page).
    let h = http.clone();
    n.set("fetchScript", Function::new(ctx.clone(), move |url: String| -> Option<String> {
        guarded(|| {
            let answer = h("GET", &url, &[], None)?;
            let ok = answer.first().and_then(|status| status.parse::<u16>().ok()).is_some_and(|s| (200..300).contains(&s));
            let html = answer.get(3).is_some_and(|t| t.to_ascii_lowercase().contains("html"));
            if ok && !html { answer.get(2).cloned() } else { None }
        })
    })?)?;

    // fetch(): any method, headers as a flat name, value, name, value list, and an optional body.
    let h = http.clone();
    n.set("httpRequest", Function::new(ctx.clone(), move |method: String, url: String, headers: Vec<String>, body: Option<String>| -> Option<Vec<String>> {
        guarded(|| h(&method, &url, &headers, body))
    })?)?;
    n.set("storageLoad", Function::new(ctx.clone(), move |origin: String| -> String { storage::load(&origin) })?)?;
    n.set("storageSave", Function::new(ctx.clone(), move |origin: String, json: String| -> bool { storage::save(&origin, &json) })?)?;

    // location.href = …, location.replace(…), window.location = …: ask the browser to load the address.
    n.set("navigate", Function::new(ctx.clone(), move |url: String| {
        *nav.borrow_mut() = Some(url);
    })?)?;

    ctx.globals().set("__kbn", n)?;
    Ok(())
}
