//! Whether the webview draws with the GPU.
//!
//! Some driver and webview pairings crash under GPU drawing — WebKitGTK 2.46+
//! on the NVIDIA driver segfaults inside `libnvidia-eglcore` (`SkiaGPUWorker`,
//! `ThreadedCompositor`), taking every running agent with it. The choice is a
//! setting, read before the webview exists because the webview reads its
//! switches once at start; changing it applies on the next launch.

use std::path::PathBuf;
use std::sync::OnceLock;

use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Serialize;

pub const SETTING: &str = "graphics";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// The GPU, except where it is known to crash.
    Auto,
    Gpu,
    Cpu,
}

impl Mode {
    fn parse(value: Option<&str>) -> Self {
        match value {
            Some("gpu") => Mode::Gpu,
            Some("cpu") => Mode::Cpu,
            _ => Mode::Auto,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// What the setting said at launch.
    pub mode: Mode,
    /// Whether this launch draws with the GPU.
    pub gpu: bool,
    /// Whether this platform's webview can be switched at all. macOS's WKWebView
    /// cannot, so the choice there is always the system's.
    pub supported: bool,
    /// Why Automatic chose the CPU, when it did.
    pub reason: Option<String>,
}

static STATUS: OnceLock<Status> = OnceLock::new();

fn supported() -> bool {
    cfg!(any(target_os = "linux", target_os = "windows"))
}

/// A GPU stack known to crash this webview, named for the settings screen.
fn known_crash() -> Option<String> {
    let nvidia = cfg!(target_os = "linux")
        && std::path::Path::new("/proc/driver/nvidia/version").exists();
    nvidia.then(|| "the NVIDIA driver crashes WebKit's GPU drawing".to_string())
}

fn decide(mode: Mode, supported: bool, crash: Option<String>) -> Status {
    if !supported {
        return Status { mode, gpu: true, supported, reason: None };
    }
    let (gpu, reason) = match mode {
        Mode::Gpu => (true, None),
        Mode::Cpu => (false, None),
        Mode::Auto => match crash {
            Some(reason) => (false, Some(reason)),
            None => (true, None),
        },
    };
    Status { mode, gpu, supported, reason }
}

/// The switches that take each platform's webview off the GPU. Tauri's own
/// WebView2 flags are repeated because the environment variable replaces them.
fn cpu_switches() -> &'static [(&'static str, &'static str)] {
    if cfg!(target_os = "linux") {
        &[
            ("WEBKIT_SKIA_ENABLE_CPU_RENDERING", "1"),
            ("WEBKIT_DISABLE_COMPOSITING_MODE", "1"),
            ("WEBKIT_DISABLE_DMABUF_RENDERER", "1"),
        ]
    } else if cfg!(target_os = "windows") {
        &[(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--disable-gpu --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection",
        )]
    } else {
        &[]
    }
}

/// Where Tauri keeps the app's data, worked out without an `AppHandle` because
/// this runs before one exists. Mirrors `app_data_dir`.
fn data_dir(identifier: &str) -> Option<PathBuf> {
    let base = if cfg!(target_os = "windows") {
        std::env::var_os("APPDATA").map(PathBuf::from)
    } else if cfg!(target_os = "macos") {
        crate::platform::home().map(|home| home.join("Library/Application Support"))
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .filter(|dir| !dir.is_empty())
            .map(PathBuf::from)
            .or_else(|| crate::platform::home().map(|home| home.join(".local/share")))
    };
    base.map(|dir| dir.join(identifier))
}

/// The stored choice, or Automatic when there is no database yet or it cannot
/// be read — a first launch must not fail over a preference.
fn stored_mode(identifier: &str) -> Mode {
    let value = data_dir(identifier)
        .map(|dir| dir.join("agent-board.db"))
        .filter(|path| path.exists())
        .and_then(|path| Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok())
        .and_then(|conn| {
            conn.query_row("SELECT value FROM settings WHERE key = ?1", [SETTING], |row| {
                row.get::<_, String>(0)
            })
            .optional()
            .ok()
            .flatten()
        });
    Mode::parse(value.as_deref())
}

/// Must run before the webview exists and before any other thread starts:
/// the webview reads these once, and `set_var` is not thread-safe. A switch the
/// user set themselves is left alone.
pub fn apply_at_startup(identifier: &str) {
    let status = decide(stored_mode(identifier), supported(), known_crash());
    if !status.gpu {
        for (name, value) in cpu_switches() {
            if std::env::var_os(name).is_none() {
                std::env::set_var(name, value);
            }
        }
    }
    let _ = STATUS.set(status);
}

#[tauri::command(async)]
pub fn graphics_status() -> Status {
    STATUS
        .get()
        .cloned()
        .unwrap_or_else(|| decide(Mode::Auto, supported(), None))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn automatic_uses_the_gpu_unless_it_is_known_to_crash() {
        assert!(decide(Mode::Auto, true, None).gpu);
        let crashing = decide(Mode::Auto, true, Some("driver".into()));
        assert!(!crashing.gpu);
        assert_eq!(crashing.reason.as_deref(), Some("driver"));
    }

    #[test]
    fn an_explicit_choice_beats_detection() {
        assert!(decide(Mode::Gpu, true, Some("driver".into())).gpu);
        assert!(!decide(Mode::Cpu, true, None).gpu);
    }

    #[test]
    fn an_unswitchable_webview_always_reports_the_gpu() {
        let status = decide(Mode::Cpu, false, Some("driver".into()));
        assert!(status.gpu && !status.supported);
    }

    #[test]
    fn anything_unrecognised_reads_as_automatic() {
        assert_eq!(Mode::parse(None), Mode::Auto);
        assert_eq!(Mode::parse(Some("vulkan")), Mode::Auto);
        assert_eq!(Mode::parse(Some("cpu")), Mode::Cpu);
    }
}
