# Product goal and implementation roadmap

Updated: 2026-12-12. Latest release **v0.4.0** (2026-12-12). This repository is the only home of the browser:
the Android port (`prai-android-brower`) is retired, and its roadmap, including the Android YouTube plan, stays
at `origin/android-port`, `docs/04-roadmap.md`. YouTube and video are out of scope for the Kindle. The YouTube app is
its own project now: `prai-youtube-android` (2026-12-12), inspired by notPipe.

## Product goal

Make the Oasis 3 useful for daily web browsing: open an address or search, follow links,
fill ordinary forms, read comfortably, keep a place across navigation, and recover from
failures. The complete experience runs on the Kindle. General-purpose web compatibility
is the long-term direction; the current QuickJS bridge supports a subset of browser APIs.

Narrowed goal, confirmed 2026-12-12: the browser renders modern sites for reading and navigation. Its reference
test is truyendich.space: the done bar is the sidebar hydrating with no React 418. YouTube is out of this goal (see
`prai-youtube-android`).

Progress is measured by user tasks, reproducible fixtures, and device evidence. A desktop
pass does not prove touch accuracy, e-ink quality, memory use, or speed on the Kindle.

## Current milestone: dependable reading and navigation

Implementation and desktop validation are complete, and this scope shipped in v0.2.1. **Formal device
validation is not fully recorded:** the owner's tests on the Oasis 3 covered SSH deploy, page turns and the
refresh modes; the D-5 to D-13 checklist and memory and latency figures are still to be written up.

## Shipped since v0.2.1

- **v0.3.0 (main, 2026-11-25):** the page worker. Pages are built and painted on their own thread, so the bars,
  menus and keyboard respond meanwhile (`docs/06-page-worker.md`). Device tests (`docs/07-device-tests.md`).
- **v0.4.0 (2026-12-12):** `main` merged into the device line.
  - Platform settings (`kb-platform`): the data folder, fonts and User-Agent come from the device, not from
    paths in the shared code. `scripts/check-layering.sh` keeps device names out of the shared crates (§2.13).
  - Screen refresh choices come from the device (`DeviceControl::refresh_modes`). The Kindle offers the e-ink
    waveforms; a device without a panel shows no refresh section.
  - Web platform, ported from the Android port and checked on the computer: timers run one at a time with
    microtasks between them; event-handler properties; `once` listeners; `ResizeObserver`; Web Crypto with system
    entropy and SHA digests; `classList` from the attribute; custom-element `data` and `as`; find wraps.
- Evidence (2026-12-12): the merged build ran on the Oasis 3 over SSH and rendered a Vietnamese page in Night
  mode with correct diacritics; the Android port ran on an HTC One Max (API 21) and rendered the same article.
  Desktop regression: 83 scenarios; unit tests: 97.

## Site compatibility (validated 2026-12-12)

Evidence and reproduction: [docs/validation/README.md](validation/README.md).

- **Page width.** Desktop (1024 CSS px) is the widest width. The sidebar on wide sites appears from that width;
  before, the widest was 800 and the sidebar could never show. Medium stays the default. Done in the unreleased
  changes, tested in the simulator on truyendich.space.
- **YouTube scope (narrowed 2026-12-12).** YouTube is no longer a goal of this browser. The YouTube app (feed,
  catalog, playback) is a separate project, `prai-youtube-android`, built from notPipe's approach (API feeds, not
  YouTube's web app). The browser has no YouTube module and no video. Its reference test for modern sites is
  truyendich.space; the generic web fixes stay in scope.
- **Status after this round** (simulator; the Oasis check is still to do):
  1. Comment markers: done. The React streaming error on truyendich.space is gone.
  2. Missing APIs: done for the errors the two sites raised (see `docs/validation/README.md`). The 2D canvas is a stub
     and Range has no geometry.
  3. Custom elements and shadow DOM: done with lifecycle callbacks; shadow DOM is flattened, not composed.
  4. Script budget: open. A 20 s budget is used up by the page's own timers on truyendich.space, so the budget is
     not the whole cause. Dynamic script loading is in, but youtube.com's page module still does not load.
  5. Open: youtube.com's page manager is never created (its registration is a legacy element that is stamped from
     a template); truyendich.space's sidebar data never loads.
  Memory: the JavaScript heap is now 96 MB (the 11 MB YouTube bundle needs it), and the simulator peaks near 380 MB.
  The Oasis (512 MB) has to be measured before this is kept.
- **Blockers, in order** (each is checked by the simulator on the two sites, then on the Oasis):
  1. DOM comment markers kept, with working `previousSibling` and `nextSibling`. The site's React streaming
     script fails without them.
  2. Missing APIs: `MessageChannel`, `performance` navigation timing, `WeakRef`, `visualViewport`, minimal `Intl`.
     YouTube fails on these.
  3. `customElements` and `attachShadow`. YouTube's UI is made of web components.
  4. The 3 s script budget. Webpack on truyendich.space is interrupted by it. Raise the budget for page-load
     scripts only, after measuring on the Oasis.
  5. Then fetch streaming, dynamic script loading (Next.js loads route chunks at runtime), DOM Range and
     traversal reuse, as listed under "Next" below.

## Next: web platform gaps (in order)

These are shared-core features the Android port has and the Kindle does not. Each is ported from the Android
commit named here, re-implemented on the Kindle's code (the Android commits depend on media code and cannot be
cherry-picked), tested, and run through the desktop regression before a device check.

1. **Fetch response streaming** (Android `fd9e47f`). Today `fetch` reads the whole body, as a string, before it
   resolves, so binary bodies are corrupted and large responses wait. Target: resolve at the response headers,
   deliver the body as a `ReadableStream` in bounded chunks, propagate abort and read errors, and keep buffered
   reads for classic scripts. The fetch worker threads wake the UI loop, which asks the page worker to deliver.
   Exit gate: unit tests for headers-first resolution, chunk order, abort after headers, and a binary body;
   desktop scenario with a local server that sends the body in parts.
2. **Dynamic script loading** (Android `90dd02d`). A script a page adds after load (`<script src>`) runs once it
   arrives, through the same fetch path. Exit gate: a scenario where a page adds a script and the script's effect
   is visible after the next settle.
3. **DOM Range and Selection** (Android `ef46617`). Needs a patch to the vendored `blitz-dom` (text rectangles
   for a range) and `range.js`. Exit gate: engine tests for live ranges and selection direction, and geometry
   checked against the layout.
4. **Traversal reuse** (Android `899b1e7`). Reuse DOM traversal results between mutations. A performance change:
   measure first and retain before/after numbers (see docs/PERFORMANCE.md).

## Open items from earlier milestones

- Device evidence for NAV-1 to UX-2 and the D-5 to D-13 checklist.
- Memory and latency figures on the Oasis 3 for each change to the page path.
- OOM with images on: a page with many images can exhaust memory; no image memory cap yet.
- Wi-Fi status icon shows five dashes while browsing works, and the Wi-Fi join error on some networks.

| ID | Outcome | Acceptance / evidence |
|---|---|---|
| NAV-1 | Back and Forward return to the exact reading position. | `history_restores_absolute_scroll`: alternate between two scrolled documents repeatedly; positions stay 500 and 700 device pixels. |
| NAV-2 | A new tab preserves the original tab's history and reading position. | `tabs_preserve_history_and_scroll`; inactive tabs retain metadata, then rebuild from cache. |
| NAV-3 | Closing the active tab leaves the next tab usable; closing the final tab leaves one Home tab. | `close_active_and_last_tab`; the switcher stays open and its count updates. |
| NAV-4 | Instant Back restores the matching document source and reading view. Display changes use current settings. | `cached_source_matches_document`, `reader_survives_back_and_reflow`, `cached_layout_uses_current_settings`. |
| NAV-5 | Article section links work without downloading or recreating the current document. | `fragment_preserves_dom_and_history`, initial/named/missing fragment checks, engine test for encoded Unicode IDs. Back/Forward restore position; changing a query loads a new document. |
| UX-1 | Done and Exit stay reachable while a sheet scrolls. | `menu_controls_stay_visible`, `tab_controls_stay_visible`; headers have independent layout, painting, and hit testing. |
| UX-2 | Page scripts see the selected layout width. | Fixture checks `innerWidth`, `matchMedia` and CSS visibility at 600 and 800 CSS pixels. |
| QA-1 | Existing v0.1 scenarios continue to pass. | 42 local scenarios at v0.1.0; 86 local scenarios, 64 unit tests, ten launcher checks, release and ARMv7 builds at v0.2.1. See the validation report. |

Before the next release, run the device checklist, especially D-5 through D-13, and record memory
and latency.

## Next: forms that work as a complete interaction

Status: implemented and covered by desktop fixtures (`forms_*`, `select_*`, `form_events_*`). Shipped in v0.2.1; device validation is pending.

The current keyboard's Done/Go commits a text field and immediately submits its form.
That makes multi-field forms awkward and is the next priority.

- Separate **Done** (commit the field) from explicit **Submit/Go**; keep cancellation clear.
- Support textareas, disabled/read-only fields, password masking, checkbox/radio controls,
  select options, and successful-control serialization in document order.
- Deliver `input`, `change`, and cancelable `submit` events to page scripts.
- Avoid automatically replaying POST requests during reload/history navigation.
- Exit gate: local multi-field GET/POST, validation, cancel, and keyboard fixtures pass;
  complete one representative search form and one login-like local fixture on the Kindle.

## Then: durable sessions and offline reading

Status: writes are atomic, find in page is done (with wrap, v0.4.0). Offline archives with base URL and assets are not started.

- Basic session checkpoint/resume is implemented. Harden crash durability and malformed-file
  handling, improve checkpoint timing, and add an explicit clear-session option.
- Write session, bookmark, and saved-page metadata atomically and report disk failures.
- Make offline saves retain their original base URL, reading layout, and required assets.
- Add find in page with a count and next/previous controls that suit e-ink.
- Exit gate: restart, interrupted-write, and network-disabled tests retain data correctly;
  verify on-device with Wi-Fi off. Saved HTML alone is not a complete offline archive.

## Then: measured performance and broader compatibility

- Record first screen, scroll, sheet refresh, and peak RSS on the Oasis before optimizing.
  Use the targets in the requirements; retain before/after measurements for each change.
- Bound concurrent work, cancel obsolete page resources, and reduce unnecessary paint and
  disk writes where measurements identify a cost.
- Build a representative site matrix (reading, reference, search, forms, JS-heavy pages)
  with exact tasks and dated results. Prioritize failures from that matrix.
- Investigate persistent origin-scoped web storage and module loading as separate compatibility projects.
  Browser event semantics and asynchronous fetch are in "Next" above.
- Reassess the rendering/runtime architecture if the target tasks exceed the current DOM
  bridge. Require an ARMv7 build and device memory evidence before committing to a new engine.

## Working agreement

For each increment: reproduce the problem, add a meaningful behavior check when warranted,
implement the smallest coherent change, inspect affected frames, run the relevant checks,
and update requirements, architecture, and changelog. Keep implementation evidence separate
from device evidence. Do not mark a capability complete because an action was merely logged.
