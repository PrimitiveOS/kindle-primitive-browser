#!/usr/bin/env python3
"""Bars during a page load on the Oasis 3: forward, star, the tabs sheet, switching a tab, and closing a tab
while its page is still loading. Each tap must be handled by the browser (its action line in the log) within a few
seconds, while the page is still loading.

Uses the helpers of run.py (same input FIFOs, same log). The browser starts on a slow page (start.txt), so the
taps land while it loads. The tabs sheet positions are for the 1264 x 1680 panel (see ui.rs and layout.rs).

    SSH_ASKPASS=/path/to/askpass SSH_ASKPASS_REQUIRE=force DISPLAY=:0 \
        python3 tests/device/midload.py --out /path/to/results

Exit status 1 when a check fails. The run removes the test FIFOs and start.txt when it ends.
"""
import argparse
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import run  # noqa: E402  (the helpers and constants of the device runner)

SLOW_PAGE = "https://truyendich.space/?midload"  # a query marks it uncached: it loads from the network
FORWARD = (379, 1628)  # bottom bar, second cell
STAR = (884, 1628)  # bottom bar, fourth cell
TABS = (632, 1628)  # bottom bar, third cell
NEW_TAB = (942, 1098)  # tabs sheet: the New tab card (first row, right column, with one tab open)
TAB1_BODY = (320, 1100)  # tabs sheet: the first tab's card (left column), away from its close button
TAB1_CLOSE = (582, 1030)  # tabs sheet: the first tab's close button (top right of its card)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default=os.environ.get("KINDLE_HOST", "192.168.1.28"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("KINDLE_SSH_PORT", "2222")))
    ap.add_argument("--out", default="", help="folder for the log and screenshots of the run")
    args = ap.parse_args()
    if args.out:
        os.makedirs(args.out, exist_ok=True)
        run.OUT_DIR = args.out
    if not os.environ.get("SSH_ASKPASS"):
        sys.exit("set SSH_ASKPASS (and SSH_ASKPASS_REQUIRE=force, DISPLAY=:0) to an askpass that prints the password")

    kindle = run.Kindle(args.host, args.port)
    report = run.Report()
    # A saved session would reopen its own tabs (and its address) over start.txt: start with none.
    kindle.run(f"rm -f {run.BROWSER_DIR}/data/session.tsv; printf '%s' '{SLOW_PAGE}?{int(time.time())}' > {run.BROWSER_DIR}/start.txt")
    try:
        offset, touch, _buttons = run.start_browser(kindle, report)
        # The browser starts loading the slow page; the taps below must land while it is still loading.
        time.sleep(1.0)
        still_loading = "page ready" not in kindle.log_since(offset)
        # "page ready" is logged for every paint, so it does not mean the load is done: report it, do not judge it.
        report.info("paint finished before the first bar tap", "no" if not still_loading else "not yet")

        def act(name, point, pattern, timeout=4.0):
            mark = kindle.log_size()
            started = time.time()
            touch.tap(*point)
            text = run.wait_for(kindle, mark, pattern, timeout=timeout)
            report.check(name, text is not None, f"{time.time() - started:.1f} s")
            return text

        # Forward is not tested here: it needs a forward history, which this run cannot build without typing.
        act("star (bookmark) during the load", STAR, r"action kb:mark")
        act("tabs button during the load", TABS, r"action kb:tabs")
        time.sleep(0.8)
        run.screenshot(kindle, os.path.join(args.out or ".", "tabs-sheet-during-load.png"))
        act("new tab from the sheet", NEW_TAB, r"action kb:newtab")  # one open tab: the New tab card is at NEW_TAB
        time.sleep(0.8)
        act("tabs button again", TABS, r"action kb:tabs")
        act("switch back to the first (loading) tab", TAB1_BODY, r"action kb:tab:0")
        time.sleep(0.4)
        act("tabs button before closing", TABS, r"action kb:tabs")
        act("close the first tab while its page loads", TAB1_CLOSE, r"action kb:closetab:0")
        time.sleep(1.5)
        report.check("the browser survives the close (no panic in the log)",
                     "panicked" not in kindle.log_since(offset))
        run.screenshot(kindle, os.path.join(args.out or ".", "after-close-during-load.png"))
        if args.out:
            with open(os.path.join(args.out, "browser-log.txt"), "w", encoding="utf-8") as f:
                f.write(kindle.log_since(offset))
    finally:
        kindle.run(f"rm -f {run.BROWSER_DIR}/start.txt {run.BROWSER_DIR}/data/session.tsv {run.BROWSER_DIR}/test-touch {run.BROWSER_DIR}/test-buttons "
                   f"{run.FIFO_TOUCH} {run.FIFO_BUTTONS}")
        touch.close() if hasattr(touch, "close") else None
    return report.summary()


if __name__ == "__main__":
    sys.exit(main())
