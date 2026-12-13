//! The Kindle's platform settings: the browser's folder on the device, the fonts installed with it, and the
//! User-Agent it sends. `main` configures them before anything else runs, so the shared crates never name a
//! device path.

use std::path::PathBuf;

/// The browser's folder on the device (installed by `deploy/install-ssh.sh`).
pub const BROWSER_DIR: &str = "/mnt/us/browser";

/// The browser's own copy of Noto (SIL Open Font License, see `assets/fonts/NOTO-LICENSE.txt`). It does not depend
/// on any other app on the Kindle.
const FONT_FILES: &[&str] = &[
    "NotoSans-Regular.ttf",
    "NotoSans-Bold.ttf",
    "NotoSans-Italic.ttf",
    "NotoSerif-Regular.ttf",
    "NotoSerif-Bold.ttf",
];

/// The settings for the Kindle.
pub fn platform() -> kb_platform::Platform {
    kb_platform::Platform {
        name: "kindle",
        data_dir: PathBuf::from(format!("{BROWSER_DIR}/data")),
        font_files: FONT_FILES
            .iter()
            .map(|file| format!("{BROWSER_DIR}/fonts/{file}"))
            .collect(),
        user_agent: format!(
            "Mozilla/5.0 (Linux; Kindle; U) PrimitiveBrowser/{}",
            env!("CARGO_PKG_VERSION")
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_kindle_keeps_its_data_and_fonts_in_the_browser_folder() {
        let platform = platform();
        assert_eq!(platform.name, "kindle");
        assert_eq!(platform.data_dir, PathBuf::from("/mnt/us/browser/data"));
        assert_eq!(platform.font_files.len(), 5);
        assert!(platform.font_files.iter().all(|path| path.starts_with("/mnt/us/browser/fonts/")));
        assert!(platform.user_agent.contains("Kindle"));
    }
}
