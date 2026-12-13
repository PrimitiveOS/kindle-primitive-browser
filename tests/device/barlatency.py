#!/usr/bin/env python3
"""Latency of a tap on empty page content (it shows or hides the bars) on the Oasis 3.

Starts the browser on a quick page, waits for its first paint, then taps an empty spot of the page several times.
For each tap, the time from the tap to the browser's next frame line ("action ..." or "page ready") is reported.

    SSH_ASKPASS=/path/to/askpass SSH_ASKPASS_REQUIRE=force DISPLAY=:0 \
        python3 tests/device/barlatency.py [--taps 6] [--limit 0.3]

The run removes its start file and test FIFOs when it ends.
"""
import argparse
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import run  # noqa: E402  (the helpers and constants of the device runner)

EMPTY_SPOT = (632, 760)  # the middle of the page: no link on the start page at this point (checked in the log)
FRAME_LINE = re.compile(r"\[kb\] (action |page ready)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default=os.environ.get("KINDLE_HOST", "192.168.1.28"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("KINDLE_SSH_PORT", "2222")))
    ap.add_argument("--taps", type=int, default=6)
    ap.add_argument("--limit", type=float, default=0.3, help="seconds: a bar change should show within this")
    args = ap.parse_args()
    if not os.environ.get("SSH_ASKPASS"):
        sys.exit("set SSH_ASKPASS (and SSH_ASKPASS_REQUIRE=force, DISPLAY=:0) to an askpass that prints the password")

    kindle = run.Kindle(args.host, args.port)
    report = run.Report()
    kindle.run(f"rm -f {run.BROWSER_DIR}/data/session.tsv; printf '%s' 'https://example.com/?lat={int(time.time())}' "
               f"> {run.BROWSER_DIR}/start.txt")
    times = []
    try:
        offset, touch, _buttons = run.start_browser(kindle, report)
        text = run.wait_for(kindle, offset, r"page ready", timeout=40)
        report.check("the page is painted", text is not None)
        time.sleep(2.0)
        for i in range(args.taps):
            mark = kindle.log_size()
            started = time.time()
            touch.tap(*EMPTY_SPOT)
            found = None
            while time.time() - started < 6.0:
                log = kindle.log_since(mark)
                if re.search(r"event Tap", log):
                    after = log[log.index("event Tap"):]
                    match = FRAME_LINE.search(after, after.index("\n") + 1 if "\n" in after else 0)
                    if match:
                        found = time.time() - started
                        break
                time.sleep(0.05)
            times.append(found)
            shown = "no frame in 6 s" if found is None else f"{found:.2f} s"
            print(f"tap {i + 1}: bar change in {shown}", flush=True)
            time.sleep(1.2)
        measured = [t for t in times if t is not None]
        worst = max(measured) if measured else None
        report.check(f"every bar change shows within {args.limit:g} s",
                     len(measured) == len(times) and worst is not None and worst <= args.limit,
                     f"worst {worst:.2f} s" if worst is not None else "no frames")
    finally:
        kindle.run(f"rm -f {run.BROWSER_DIR}/start.txt {run.BROWSER_DIR}/test-touch {run.BROWSER_DIR}/test-buttons "
                   f"{run.FIFO_TOUCH} {run.FIFO_BUTTONS}")
    return report.summary()


if __name__ == "__main__":
    sys.exit(main())
