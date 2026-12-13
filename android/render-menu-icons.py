#!/usr/bin/env python3
"""Export the Kindle line icons as transparent Android drawables using macOS sips."""

from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory


def main():
    android = Path(__file__).resolve().parent
    source = android.parent / "crates/kb-app/src/ui.rs"
    icon_function = source.read_text().split("pub fn icon(", 1)[1].split("/// Shared stylesheet", 1)[0]
    paths = dict(re.findall(r'^\s*"([a-z-]+)" => r#"(.*?)"#,$', icon_function, re.MULTILINE))
    output = android / "app/src/main/res/drawable-nodpi"
    names = ("read", "text", "image", "star", "star-on", "save",
             "bookmarks", "saved", "home", "find", "trash", "up", "down")

    with TemporaryDirectory(prefix="prai-kindle-icons-") as staging:
        svg = Path(staging) / "icon.svg"
        for name in names:
            body = paths[name].replace("currentColor", "#111111")
            svg.write_text(
                '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" '
                'viewBox="0 0 24 24" fill="none" stroke="#111111" stroke-width="2" '
                f'stroke-linecap="round" stroke-linejoin="round">{body}</svg>'
            )
            png = output / f"kindle_{name.replace('-', '_')}.png"
            subprocess.run(["sips", "-s", "format", "png", str(svg), "--out", str(png)],
                           check=True, stdout=subprocess.DEVNULL)


if __name__ == "__main__":
    main()
