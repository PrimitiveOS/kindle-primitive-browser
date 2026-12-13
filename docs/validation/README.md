# Site validation runs

Screenshots and logs from the desktop simulator (`kb-desktop`, the Kindle layout at 1264x1680). Each run is
one page at one page width; the `.log` files hold the `[js]` errors the page raised.

Reproduce a run (from the repository root):

```sh
printf '%s\n' "open https://truyendich.space/" "action width:1024" "shot truyendich-desktop" "quit" \
  | KB_FONTS="$(ls assets/fonts/*.ttf | paste -sd, -)" KB_DATA="$(mktemp -d)" KB_OUT=/tmp/out.png \
    KB_SHOTS=docs/validation/2026-12-12 target/release/kb-desktop
```

`action width:1024` chooses the Desktop page width. Without it the page uses Medium (600).

## 2026-12-12

| Screenshot | Page | Width | What it shows | JS errors |
|---|---|---|---|---|
| `truyendich-medium-now.png` | truyendich.space | Medium (600) | Mobile layout: hamburger, no sidebar | 3 |
| `truyendich-desktop-now.png` | truyendich.space | Desktop (1024) | Sidebar column and top category menu appear. The sidebar's content is still skeleton placeholders, and hero text is faded | 6 |
| `youtube-medium-now.png` | youtube.com | Medium (600) | Empty shell: the app never starts | 4 |
| `youtube-desktop-now.png` | youtube.com | Desktop (1024) | Same empty shell: the width does not fix YouTube | 8 |
| `truyendich-mirror-800.png` | truyendich.space (local mirror, before the Desktop width) | Wide (800) | Mobile layout, as above | 3 |
| `truyendich-mirror-1024.png` | truyendich.space (local mirror, width test) | 1024 | Sidebar appears, as above | 3 |
| `youtube-before-fixes.png` | youtube.com | Medium (600) | Empty shell, before the Desktop width existed | 4 |

### Why the sidebar was missing

The site shows its sidebar from 1024 CSS pixels up (`@media (min-width:1024px)` in its stylesheet). The widest
page width was 800, so the sidebar could never appear. Desktop (1024) is the new widest width.

### Why the Mac could not reach truyendich.space

The Wi-Fi DNS servers came from the ISP, and they answer `truyendich.space` with loopback
(`127.0.0.1` and `::1`). A site that resolves to loopback is refused by the browser. The Mac's Wi-Fi DNS was
set to public resolvers (`1.1.1.1`, `8.8.8.8`, and their IPv6 addresses), which resolve the site correctly.

To go back to the ISP's DNS:

```sh
networksetup -setdnsservers Wi-Fi empty
```

## 2026-12-12, after the platform APIs

Runs after the comment markers, the platform APIs, custom elements, dynamic scripts and DOM Range were added.
Files: `truyendich-desktop-20s-budget.*`. The youtube.com logs and screenshots moved to `prai-youtube-android`, `docs/evidence/browser-2026-12-12/`.

| Check | Before | After |
|---|---|---|
| truyendich: `$RC` streaming error (`previousSibling` of a comment) | error | gone |
| truyendich: webpack chunk interrupted | 3 s budget | still interrupted at 20 s: the page's timers use the whole budget |
| youtube: `MessageChannel`, `responseStart`, `createHTMLDocument`, `Document`, `AnimationEvent`, `Range`, `createTreeWalker` | errors | gone |
| youtube: `ytd-app` renders its masthead (53 descendants) | shell | shell, no page manager |
| youtube: script errors | 4 | 1 (old webcomponents polyfill: `__shady_native_*`) |
| youtube: largest bundle (11 MB) | read failed, then out of memory | runs (16 MB script limit, 96 MB heap) |

Peak memory on the simulator for youtube.com: about 380 MB (96 MB JS heap). The 512 MB Oasis has to be measured
before this heap size is kept.

## Open problems (from these runs)

- **Sidebar data never loads.** The React streaming script fails on a missing comment marker (`previousSibling`
  of a comment), and webpack is interrupted by the 3 s script budget. See `docs/04-roadmap.md`, "Next".
- **youtube.com shows only its masthead.** `ytd-page-manager`, the page content, is never created. Dynamic
  scripts now run, but the app's page module still does not load. The next check is which module the app waits
  for, and whether its loading depends on a network request that fails.
- **truyendich.space hydrates too slowly.** The page's timers use the whole script budget before its webpack chunk
  runs. The next check is which timers run, and whether the page keeps re-scheduling itself.

## 2026-12-12, after the general engine fixes

These runs use the default 3 s JS slice unless noted. The fixes are general: none is aimed at one site. The two sites
stay as test cases.

| Check | Before | After |
|---|---|---|
| truyendich: open time | 13–19 s, 157 requests (78 blocking route prefetches) | 3.6–4.3 s, 6 requests (3 prefetches) |
| truyendich: JSON-LD script evaluated | 6 eval errors | skipped; 1 React 418 error left |
| truyendich: Vietnamese text in streamed data | corrupted by a non-streaming `TextDecoder` | decoded |
| youtube: app module (ES5 `base_module_set` variant) | out of memory at the 96 MB heap; stall | runs at a 256 MB heap; `ytd-page-manager` in 4 of 4 runs |
| youtube: `#content` of `ytd-app` (template stamping) | absent: a parsed `<template>` had no contents | present |
| youtube: `ytd-browse`, feed items | none | none |

Why the youtube variants differ: YouTube serves two ES5 base bundles at random. One sets
`HTMLElement.es5Shimmed` itself, and the other relies on a separate adapter that no page includes. The stall came from
the 96 MB heap: the 9.7 MB app module ran out of memory while compiling, and the parser then reported a misleading
syntax error.

### Open problems

- **truyendich.space:** the sidebar's top block is still skeleton placeholders. One React 418 error remains
  (`args[]=HTML`: an element mismatch during hydration). Hero text also overflows above the header.
- **youtube.com:** the feed does not render, because no `ytd-browse` is created. A `this.$` lookup in the
  `tp-yt-app-drawer` component returns undefined. Each load also logs about 83 rejections whose reasons are not
  Error objects.
- **Device memory is unmeasured.** The 256 MB JS heap is larger than the 96 MB measured earlier. The Kindle has about
  512 MB of RAM, so the heap has to be measured on the device before it is kept.
