# PrAI Browser for Android

PrAI Browser brings the Kindle browser's Rust engine and browser controls to ARM phones running Android 4.0 (API 14) and later. Android provides the keyboard, menu, accelerated bitmap display, and native video player. Blitz lays out pages, QuickJS runs page scripts, and Rust handles HTTP and HTTPS using DNS answers from Android.

## Install on an HTC phone

1. Copy [prai-browser.apk](../dist/android/prai-browser.apk) to the phone.
2. On Android 4.x, enable **Settings → Security → Unknown sources**, then open the APK from the phone's file manager. On newer Android versions, grant install permission to the app you use to open the APK when prompted.
3. Open **PrAI Browser** in the app drawer.

If you already use USB debugging, you can install from a computer with the phone connected.

```sh
adb install -r dist/android/prai-browser.apk
```

Use the built-in home screen to check that the app opens, then load `https://example.com/` to check basic navigation.

Tap the address bar to type in place with the Android keyboard. Drag a page vertically to scroll. Swipe left or right inside a page's scrollable row to move within it. Swipe across the address bar to switch tabs, or across the rest of the page to move through history.

QuickJS-NG runs its default ECMAScript syntax and standard built-ins. PrAI supplies browser APIs, including dynamically inserted classic scripts, same-origin ES modules, live timers, DOM geometry, and asynchronous `fetch` with binary `Request` bodies and cross-origin checks. The `Intl.DateTimeFormat` bridge supports numeric dates and times in Vietnamese and US English for UTC and Asia/Ho_Chi_Minh. Scripts can create and query a shadow root. Shadow content layout, service workers, and WebSockets are outside the current renderer's support.

Open **youtube.com** to load it through PrAI's renderer. To browse PrAI’s built-in YouTube catalog, tap **YouTube** on the browser’s home page or choose **PrAI YouTube** in the menu on a supported YouTube page. The catalog includes search, channels, playlists, comments, and related videos. Watch pages opened from a playlist include its queue and links to the previous and next videos. Tap the video poster to play inline on the watch page. The browser requests a compatible stream up to 360p on API 14–15, 480p on API 16–20, or 720p on API 21 and later; the available provider stream and device decoder can result in a lower resolution. The video controls overlay the frame. Description, collapsed Comments, and Related videos appear in that order below the player details. The catalog’s **YouTube.com** link opens the original page.

Public catalog requests and playback go through the providers supported by PrAI. Playback uses a combined H.264/AAC stream, with provider failover when a stream fails. The YouTube pages cover public browsing and playlists. Tap an HTML video or a direct video file link on other sites to start playback.

Tap the full-screen button in the corner of a playing video to expand it temporarily; playback remains in PrAI Browser. Tap it again or press Android Back to return to the same watch-page frame and playback position. The display stays awake while a visible video is playing.

Tap the stacked arrows at the bottom right to turn one screen at a time. Use **Menu → Page → Page turns** to show or hide the buttons. Page Up and Page Down on an attached keyboard also turn one screen. Android pre-renders the adjacent screens while idle and aligns text rows where the page layout allows.

Open **Menu → Display** to change text size, choose **Light** or **Dark** for the browser, or switch between **Full color** and **Grayscale**. The browser remembers its theme independently of the launcher. Use **Menu → Browser → Find** to search the current page, then tap the arrows beside the match count to move through the results. Use **Menu → Page → Images** to toggle images and the reload icon next to the address bar to refresh the page. Use Android Back to stop a page that is loading.

If an HTTPS site resolves to the phone itself, tap **Retry with Google DNS** on the error page. PrAI Browser remembers the choice for that site and uses it when Android DNS returns a loopback address again. The setting applies within PrAI Browser.

## Build the APK

Install Rust through `rustup`, Zig, `cargo-zigbuild`, JDK 17 and the Android SDK command-line tools. From the repository root, run the following commands.

```sh
git submodule update --init --recursive
rustup target add armv7-unknown-linux-musleabihf aarch64-unknown-linux-musl
cargo install cargo-zigbuild --locked
sdkmanager 'platforms;android-28' 'build-tools;36.0.0' 'platform-tools'
./android/build-renderer.sh
./android/build-apk.sh
```

The renderer script builds both ARM ABIs and stages them in `android/renderer-out/`. The APK script uses `ANDROID_HOME` or `ANDROID_SDK_ROOT` for a custom SDK location and writes the signed APK to `dist/android/prai-browser.apk`. The default signing credentials live in `~/.android/prai-browser-signing/`. Keep that directory private and retain it to build updates that install over this APK.

When the Kindle line icons change, run `python3 android/render-menu-icons.py` on macOS to regenerate the Android menu drawables.
