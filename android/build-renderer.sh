#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$repo_root"

if ! command -v cargo >/dev/null 2>&1 && command -v rustup >/dev/null 2>&1; then
    export PATH="$(dirname "$(rustup which cargo)"):$PATH"
fi

export CARGO_PROFILE_RELEASE_DEBUG=0
export CARGO_PROFILE_RELEASE_STRIP=symbols
export CARGO_INCREMENTAL=0

build_renderer() {
    local target="$1" abi="$2"
    local destination="$repo_root/android/renderer-out/$abi"
    cargo zigbuild --locked --release -p kb-android --target "$target"
    mkdir -p "$destination"
    install -m 755 "${CARGO_TARGET_DIR:-target}/$target/release/kb-android" \
        "$destination/libprai_renderer.so"
}

case "${1:-all}" in
    all)
        build_renderer armv7-unknown-linux-musleabihf armeabi-v7a
        build_renderer aarch64-unknown-linux-musl arm64-v8a
        ;;
    armeabi-v7a) build_renderer armv7-unknown-linux-musleabihf armeabi-v7a ;;
    arm64-v8a) build_renderer aarch64-unknown-linux-musl arm64-v8a ;;
    *) printf 'Usage: %s [all|armeabi-v7a|arm64-v8a]\n' "$0" >&2; exit 2 ;;
esac
