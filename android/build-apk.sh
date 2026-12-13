#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
src_main="$repo_root/android/app/src/main"
output_dir="$repo_root/dist/android"
apk_name=prai-browser.apk
compile_sdk=28
min_sdk=14
target_sdk=28
build_tools_version=36.0.0
renderer_out="$repo_root/android/renderer-out"
renderer_armv7=${PRAI_ANDROID_RENDERER_ARMV7:-"$renderer_out/armeabi-v7a/libprai_renderer.so"}
renderer_aarch64=${PRAI_ANDROID_RENDERER_AARCH64:-"$renderer_out/arm64-v8a/libprai_renderer.so"}

check_renderer() {
    local executable=$1
    local abi=$2
    local architecture=$3
    if [[ ! -f "$executable" ]]; then
        printf 'Build the %s renderer first. Expected %s\n' "$abi" "$executable" >&2
        exit 1
    fi
    local description
    description=$(LC_ALL=C file -b "$executable")
    if [[ "$description" != ELF\ *", $architecture,"* ]]; then
        printf 'Expected an ELF renderer for %s at %s. Found %s\n' \
            "$abi" "$executable" "$description" >&2
        exit 1
    fi
}

check_renderer "$renderer_armv7" armeabi-v7a ARM
if [[ -e "$renderer_aarch64" || -n "${PRAI_ANDROID_RENDERER_AARCH64:-}" ]]; then
    check_renderer "$renderer_aarch64" arm64-v8a 'ARM aarch64'
else
    renderer_aarch64=''
fi

sdk_root=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}
if [[ -z "$sdk_root" ]]; then
    case "$(uname -s)" in
        Darwin) sdk_root="$HOME/Library/Android/sdk" ;;
        *) sdk_root="$HOME/Android/Sdk" ;;
    esac
fi
build_tools="$sdk_root/build-tools/$build_tools_version"
android_jar="$sdk_root/platforms/android-$compile_sdk/android.jar"
if [[ ! -r "$android_jar" || ! -x "$build_tools/aapt2" ]]; then
    printf 'Set ANDROID_HOME to an SDK with platforms;android-%s and build-tools;%s installed.\n' \
        "$compile_sdk" "$build_tools_version" >&2
    exit 1
fi

if [[ -z "${JAVA_HOME:-}" ]] && ! javac -version >/dev/null 2>&1 && command -v brew >/dev/null 2>&1; then
    homebrew_jdk="$(brew --prefix openjdk@17)/libexec/openjdk.jdk/Contents/Home"
    if [[ -x "$homebrew_jdk/bin/javac" ]]; then
        export JAVA_HOME="$homebrew_jdk"
    fi
fi
if [[ -n "${JAVA_HOME:-}" ]]; then
    if [[ ! -x "$JAVA_HOME/bin/javac" ]]; then
        printf 'JAVA_HOME does not point to a JDK.\n' >&2
        exit 1
    fi
    export PATH="$JAVA_HOME/bin:$PATH"
fi
if ! javac -version >/dev/null 2>&1; then
    printf 'Install JDK 17 and set JAVA_HOME to its installation directory.\n' >&2
    exit 1
fi

mkdir -p "$output_dir"
build_dir=$(mktemp -d "${TMPDIR:-$output_dir}/prai-apk.XXXXXX")
signing_work_dir=''
staged_apk=''
cleanup() {
    if [[ -n "$signing_work_dir" ]]; then
        find "$signing_work_dir" -depth -delete
    fi
    if [[ -n "$staged_apk" ]]; then
        rm -f -- "$staged_apk"
    fi
    find "$build_dir" -depth -delete
}
trap cleanup EXIT

mkdir -p "$build_dir/assets/licenses" "$build_dir/classes" "$build_dir/dex" "$build_dir/generated"
cp -R "$repo_root/assets/fonts" "$build_dir/assets/"
cp "$repo_root/LICENSE" "$repo_root/build/device/armel/MUSL-LICENSE.txt" "$build_dir/assets/licenses/"
cp "$repo_root/android/THIRD-PARTY-NOTICES.txt" "$build_dir/assets/licenses/"
if [[ -d "$src_main/assets" ]]; then
    cp -R "$src_main/assets/." "$build_dir/assets/"
fi


"$build_tools/aapt2" compile --dir "$src_main/res" -o "$build_dir/resources.zip"
"$build_tools/aapt2" link \
    -I "$android_jar" \
    --manifest "$src_main/AndroidManifest.xml" \
    --java "$build_dir/generated" \
    --min-sdk-version "$min_sdk" \
    --target-sdk-version "$target_sdk" \
    -A "$build_dir/assets" \
    -o "$build_dir/unsigned.apk" "$build_dir/resources.zip"

sources=()
while IFS= read -r -d '' source; do
    sources+=("$source")
done < <(find "$src_main/java" "$build_dir/generated" -name '*.java' -print0)
javac -encoding UTF-8 -source 8 -target 8 \
    -bootclasspath "$android_jar:$build_tools/core-lambda-stubs.jar" \
    -d "$build_dir/classes" "${sources[@]}"
jar cf "$build_dir/classes.jar" -C "$build_dir/classes" .
"$build_tools/d8" --release --min-api "$min_sdk" --lib "$android_jar" \
    --output "$build_dir/dex" "$build_dir/classes.jar"
(cd "$build_dir/dex" && zip -q -X "$build_dir/unsigned.apk" classes*.dex)

# The package manager extracts these executables to the app's native library directory.
mkdir -p "$build_dir/lib/armeabi-v7a"
cp "$renderer_armv7" "$build_dir/lib/armeabi-v7a/libprai_renderer.so"
if [[ -n "$renderer_aarch64" ]]; then
    mkdir -p "$build_dir/lib/arm64-v8a"
    cp "$renderer_aarch64" "$build_dir/lib/arm64-v8a/libprai_renderer.so"
fi
(cd "$build_dir" && zip -q -X -0 unsigned.apk lib/*/libprai_renderer.so)
"$build_tools/zipalign" -P 16 -f 4 "$build_dir/unsigned.apk" "$build_dir/aligned.apk"

# Keep a stable signing identity across builds so Android can install updates.
signing_dir=${PRAI_ANDROID_SIGNING_DIR:-"$HOME/.android/prai-browser-signing"}
keystore="$signing_dir/prai-browser.p12"
password_file="$signing_dir/password"
if [[ ! -f "$keystore" || ! -f "$password_file" ]]; then
    (umask 077 && mkdir -p "$signing_dir")
    signing_work_dir=$(mktemp -d "$signing_dir/.key.XXXXXX")
    if [[ ! -f "$password_file" ]]; then
        if [[ -f "$keystore" ]]; then
            printf 'Restore the signing password file at %s to use the existing key.\n' "$password_file" >&2
            exit 1
        fi
        (umask 077 && openssl rand -hex 32 > "$signing_work_dir/password")
        ln "$signing_work_dir/password" "$password_file" 2>/dev/null || test -f "$password_file"
    fi
    if [[ ! -f "$keystore" ]]; then
        (umask 077 && keytool -genkeypair -noprompt \
            -keystore "$signing_work_dir/prai-browser.p12" -storetype PKCS12 \
            -storepass:file "$password_file" -alias prai-browser \
            -dname 'CN=PrAI Browser Local Signing' -keyalg RSA -keysize 2048 -validity 10000)
        ln "$signing_work_dir/prai-browser.p12" "$keystore" 2>/dev/null || test -f "$keystore"
    fi
fi

"$build_tools/apksigner" sign \
    --ks "$keystore" --ks-key-alias prai-browser --ks-pass "file:$password_file" \
    --min-sdk-version "$min_sdk" --v1-signing-enabled true --v2-signing-enabled true \
    --v3-signing-enabled false --v4-signing-enabled false \
    --out "$build_dir/$apk_name" "$build_dir/aligned.apk"
"$build_tools/apksigner" verify --min-sdk-version "$min_sdk" --verbose "$build_dir/$apk_name"
"$build_tools/zipalign" -P 16 -c 4 "$build_dir/$apk_name"
staged_apk=$(mktemp "$output_dir/.apk.XXXXXX")
install -m 644 "$build_dir/$apk_name" "$staged_apk"
mv -f "$staged_apk" "$output_dir/$apk_name"
printf 'APK ready at %s\n' "$output_dir/$apk_name"
