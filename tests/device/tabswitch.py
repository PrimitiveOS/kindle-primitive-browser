#!/usr/bin/env python3
"""Switching to a tab whose page is not loaded yet, on the Oasis 3: how long the switch action blocks the browser.

The session holds two tabs: tab 0 (the active one) loads a page; tab 1 holds an uncached page that loads only when the
tab is switched to. The switch is made from the tabs sheet. The browser logs the duration of each action ("[kb] action
<time>, frame ..."), and the switch must finish within SWITCH_LIMIT seconds.

Uses the helpers of run.py. Positions are for the 1264 x 1680 panel (see ui.rs and layout.rs).

    SSH_ASKPASS=/path/to/askpass SSH_ASKPASS_REQUIRE=force DISPLAY=:0 \
        python3 tests/device/tabswitch.py --out /path/to/results

The run removes its session file, start file and test FIFOs when it ends.
"""
import argparse
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import run  # noqa: E402  (the helpers and constants of the device runner)

SWITCH_LIMIT = 2.0  # seconds: a tab switch must not block the browser for longer
TABS = (632, 1628)  # bottom bar, third cell
SECOND_TAB = (942, 1098)  # tabs sheet: the second tab's card (first row, right column)
ACTION_TIME = re.compile(r"\[kb\] action ([0-9.]+)(µs|ms|s), frame")


def seconds(value, unit):
    return float(value) * {"µs": 1e-6, "ms": 1e-3, "s": 1.0}[unit]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default=os.environ.get("KINDLE_HOST", "192.168.1.28"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("KINDLE_SSH_PORT", "2222")))
    ap.add_argument("--out", default="", help="folder for the log and screenshots of the run")
    ap.add_argument("--leave-loading", action="store_true",
                    help="start on an uncached page and switch away while it is still loading (the 21 s case)")
    args = ap.parse_args()
    if args.out:
        os.makedirs(args.out, exist_ok=True)
        run.OUT_DIR = args.out
    if not os.environ.get("SSH_ASKPASS"):
        sys.exit("set SSH_ASKPASS (and SSH_ASKPASS_REQUIRE=force, DISPLAY=:0) to an askpass that prints the password")

    kindle = run.Kindle(args.host, args.port)
    report = run.Report()
    stamp = int(time.time())
    first = f"https://truyendich.space/?tabswitch={stamp}"
    second = f"https://tinhte.vn/?tabswitch={stamp}"
    if args.leave_loading:
        first, second = second, first  # the active tab is the one that is still loading when we leave it
    # Two tabs: the active one loads now; the other is only a URL until it is switched to.
    session = (f"active\t0\n"
               f"tab\t0\t{first}\tfirst\nh\t0\t{first}\n"
               f"tab\t1\t{second}\tsecond\nh\t0\t{second}\n")
    kindle.run(f"mkdir -p {run.BROWSER_DIR}/data && cat > {run.BROWSER_DIR}/data/session.tsv", data=session.encode())
    kindle.run(f"printf '%s' '{first}' > {run.BROWSER_DIR}/start.txt")
    try:
        offset, touch, _buttons = run.start_browser(kindle, report)
        if args.leave_loading:
            time.sleep(0.0)  # the active tab is still loading now
            report.info("active tab still loading when the switch starts", "yes (no page painted yet)")
        else:
            text = run.wait_for(kindle, offset, r"page ready", timeout=40)
            report.check("the first tab's page starts painting", text is not None)
            time.sleep(4.0)

        mark = kindle.log_size()
        touch.tap(*TABS)
        text = run.wait_for(kindle, mark, r"action kb:tabs", timeout=6)
        report.check("the tabs sheet opens", text is not None)
        time.sleep(0.8)
        run.screenshot(kindle, os.path.join(args.out or ".", "tabs-sheet.png"))

        mark = kindle.log_size()
        started = time.time()
        touch.tap(*SECOND_TAB)
        text = run.wait_for(kindle, mark, r"action kb:tab:1", timeout=90)
        if text is None:
            report.check("switching to the second tab", False, "no action line in 90 s")
        else:
            # The action's own duration is the line after the ui line.
            time.sleep(1.5)
            log = kindle.log_since(mark)
            match = ACTION_TIME.search(log)
            measured = seconds(match.group(1), match.group(2)) if match else None
            detail = (f"action {match.group(1)}{match.group(2)}" if match
                      else f"no timing line; wall {time.time() - started:.1f} s")
            report.check("the tab switch does not block the browser for more than "
                         f"{SWITCH_LIMIT:g} s", measured is not None and measured <= SWITCH_LIMIT, detail)
            report.info("wall time from the tap to the switch line", f"{time.time() - started:.1f} s")
        time.sleep(3.0)
        run.screenshot(kindle, os.path.join(args.out or ".", "after-switch.png"))
        if args.out:
            with open(os.path.join(args.out, "browser-log.txt"), "w", encoding="utf-8") as f:
                f.write(kindle.log_since(offset))
    finally:
        kindle.run(f"rm -f {run.BROWSER_DIR}/start.txt {run.BROWSER_DIR}/data/session.tsv "
                   f"{run.BROWSER_DIR}/test-touch {run.BROWSER_DIR}/test-buttons {run.FIFO_TOUCH} {run.FIFO_BUTTONS}")
    return report.summary()


if __name__ == "__main__":
    sys.exit(main())
