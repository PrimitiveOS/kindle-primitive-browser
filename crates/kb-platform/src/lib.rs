//! The browser's platform settings: where its files are kept, which fonts it draws with, and the
//! User-Agent it sends. Shared code (the engine, the network, the browser) reads them from here and
//! never names a device path. A device or a driver calls [`configure`] once, before anything else.
//! Without it the settings come from environment variables (`KB_DATA`, `KB_FONTS`), which is how the
//! computer driver and the tests run.

use std::{path::PathBuf, sync::OnceLock};

/// A complete set of platform settings, given by the device or driver that runs the browser.
#[derive(Clone, Debug, PartialEq)]
pub struct Platform {
    /// A short name for the log, such as "kindle" or "desktop".
    pub name: &'static str,
    /// Where cookies, the cache, bookmarks, history and settings are kept.
    pub data_dir: PathBuf,
    /// Font files to draw with, in order of preference. Files that do not exist are skipped.
    pub font_files: Vec<String>,
    /// The User-Agent header for web requests.
    pub user_agent: String,
}

static CONFIGURED: OnceLock<Platform> = OnceLock::new();

/// Set the platform settings. Returns false when they were already set: the first call wins.
pub fn configure(platform: Platform) -> bool {
    CONFIGURED.set(platform).is_ok()
}

/// The settings a device or driver configured, if any.
pub fn configured() -> Option<&'static Platform> {
    CONFIGURED.get()
}

/// The data folder: the configured one, else `$KB_DATA`, else `primitive-browser` in the system's
/// temporary folder.
pub fn data_dir() -> PathBuf {
    match configured() {
        Some(platform) => platform.data_dir.clone(),
        None => data_dir_from_env(std::env::var("KB_DATA").ok()),
    }
}

/// The data folder for a `KB_DATA` value: the value when it is set and not empty.
pub fn data_dir_from_env(value: Option<String>) -> PathBuf {
    match value {
        Some(path) if !path.is_empty() => PathBuf::from(path),
        _ => std::env::temp_dir().join("primitive-browser"),
    }
}

/// The font files to draw with: the configured ones, else the comma-separated `KB_FONTS` list.
pub fn font_files() -> Vec<String> {
    match configured() {
        Some(platform) => platform.font_files.clone(),
        None => font_files_from_env(std::env::var("KB_FONTS").ok()),
    }
}

/// The font files named by a `KB_FONTS` value: a comma-separated list. Empty when unset.
pub fn font_files_from_env(value: Option<String>) -> Vec<String> {
    value
        .map(|list| {
            list.split(',')
                .filter(|path| !path.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// The User-Agent header for web requests.
pub fn user_agent() -> String {
    match configured() {
        Some(platform) => platform.user_agent.clone(),
        None => default_user_agent(),
    }
}

/// The User-Agent a computer driver sends: the browser's name and version.
pub fn default_user_agent() -> String {
    format!("Mozilla/5.0 (X11; Linux) PrimitiveBrowser/{}", env!("CARGO_PKG_VERSION"))
}

/// The configured platform's name, or "desktop" when none was configured.
pub fn name() -> &'static str {
    configured().map_or("desktop", |platform| platform.name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_data_folder_comes_from_kb_data_or_the_temporary_folder() {
        assert_eq!(data_dir_from_env(Some("/tmp/x".into())), PathBuf::from("/tmp/x"));
        let fallback = std::env::temp_dir().join("primitive-browser");
        assert_eq!(data_dir_from_env(None), fallback);
        assert_eq!(data_dir_from_env(Some(String::new())), fallback);
    }

    #[test]
    fn the_font_list_is_comma_separated_and_empty_when_unset() {
        assert!(font_files_from_env(None).is_empty());
        assert_eq!(
            font_files_from_env(Some("a.ttf,,b.ttf".into())),
            vec!["a.ttf".to_string(), "b.ttf".to_string()]
        );
    }

    #[test]
    fn the_default_user_agent_names_the_browser_and_its_version() {
        let agent = default_user_agent();
        assert!(agent.starts_with("Mozilla/5.0 "), "{agent}");
        assert!(agent.ends_with(env!("CARGO_PKG_VERSION")), "{agent}");
    }
}
