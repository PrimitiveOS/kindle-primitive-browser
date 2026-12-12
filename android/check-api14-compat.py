#!/usr/bin/env python3
"""Compile app Java sources against the Android 4.0/API 14 platform stubs."""

from __future__ import annotations

import os
import platform
import shutil
import subprocess
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def sdk_root() -> Path:
    configured = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
    if configured:
        return Path(configured)
    if platform.system() == "Darwin":
        return Path.home() / "Library/Android/sdk"
    return Path.home() / "Android/Sdk"


def java_toolchain() -> tuple[dict[str, str], str]:
    environment = os.environ.copy()
    java_home = environment.get("JAVA_HOME")
    javac = str(Path(java_home) / "bin/javac") if java_home else ""
    if not javac or not Path(javac).is_file():
        brew = shutil.which("brew", path=environment.get("PATH"))
        if brew:
            prefix = subprocess.run(
                [brew, "--prefix", "openjdk@17"],
                check=True,
                capture_output=True,
                text=True,
                env=environment,
            ).stdout.strip()
            java_home = str(Path(prefix) / "libexec/openjdk.jdk/Contents/Home")
            javac = str(Path(java_home) / "bin/javac")
    if not javac or not Path(javac).is_file():
        javac = shutil.which("javac", path=environment.get("PATH")) or ""
    if not javac or not Path(javac).is_file():
        raise RuntimeError("JDK 17 javac is required for the Android API 14 compatibility check")
    if not java_home:
        java_home = str(Path(javac).resolve().parent.parent)
    subprocess.run([javac, "-version"], check=True, capture_output=True, env=environment, timeout=10)
    environment["JAVA_HOME"] = java_home
    environment["PATH"] = str(Path(javac).parent) + os.pathsep + environment.get("PATH", "")
    return environment, javac


def main() -> None:
    sdk = sdk_root()
    platform_14 = sdk / "platforms/android-14/android.jar"
    platform_28 = sdk / "platforms/android-28/android.jar"
    build_tools = sdk / "build-tools/36.0.0"
    aapt2 = build_tools / "aapt2"
    lambda_stubs = build_tools / "core-lambda-stubs.jar"
    for path in (platform_14, platform_28, aapt2, lambda_stubs):
        if not path.exists():
            raise RuntimeError(f"Android SDK component is missing: {path}")

    environment, javac = java_toolchain()
    resource_dir = ROOT / "android/app/src/main/res"
    manifest = ROOT / "android/app/src/main/AndroidManifest.xml"
    java_dir = ROOT / "android/app/src/main/java"
    sources = sorted(
        str(path)
        for path in java_dir.rglob("*.java")
        if path.name != "ExoMediaBackend.java"
    )

    with tempfile.TemporaryDirectory(prefix="prai-api14-compat-") as temporary:
        temp = Path(temporary)
        generated = temp / "generated"
        generated.mkdir()
        resources = temp / "resources.zip"
        subprocess.run(
            [str(aapt2), "compile", "--dir", str(resource_dir), "-o", str(resources)],
            check=True,
            env=environment,
        )
        subprocess.run(
            [
                str(aapt2),
                "link",
                "-I",
                str(platform_28),
                "--manifest",
                str(manifest),
                "--java",
                str(generated),
                "--min-sdk-version",
                "14",
                "--target-sdk-version",
                "28",
                "-o",
                str(temp / "resources.apk"),
                str(resources),
            ],
            check=True,
            env=environment,
        )
        sources.extend(str(path) for path in sorted(generated.rglob("*.java")))
        bootclasspath = os.pathsep.join((str(platform_14), str(lambda_stubs)))
        subprocess.run(
            [
                javac,
                "-encoding",
                "UTF-8",
                "-source",
                "8",
                "-target",
                "8",
                "-bootclasspath",
                bootclasspath,
                "-d",
                str(temp / "classes"),
                *sources,
            ],
            check=True,
            env=environment,
        )
    print("Android app Java sources compile against API 14 (ExoPlayer backend excluded)")


if __name__ == "__main__":
    main()
