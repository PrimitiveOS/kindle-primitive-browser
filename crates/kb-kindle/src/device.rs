//! The Kindle's own controls for the quick settings panel, read and set through the system
//! property bus (`lipc-get-prop` / `lipc-set-prop`). The values and property names follow the
//! ones KOReader uses on the same firmware. Nothing here is fatal: a value that cannot be read
//! shows as unknown, and a change that fails leaves the panel as it was.

use std::process::Command;
use std::sync::Mutex;

use kb_app::{DeviceControl, DeviceStatus, RefreshModes, LEVEL_MAX};

const POWERD: &str = "com.lab126.powerd";
const WIFID: &str = "com.lab126.wifid";
const CMD: &str = "com.lab126.cmd";
const BATTERY_SYSFS: &str = crate::profile::ACTIVE.battery_capacity;
const CHARGING_SYSFS: &str = crate::profile::ACTIVE.charger_charging;
const CHARGER_STATUS_SYSFS: &str = crate::profile::ACTIVE.charger_status;
const CHARGER_ONLINE_SYSFS: &str = crate::profile::ACTIVE.charger_online;

/// Reads and sets the Kindle's frontlight, warmth, battery, Wi-Fi and clock.
pub struct KindleDevice;

/// The CPU meter keeps the last reading of /proc/stat, so the panel's CPU figure is the share since the panel was
/// last opened (the first reading, at start-up, only primes it).
static CPU_METER: Mutex<Option<primitive_quick::CpuMeter>> = Mutex::new(None);

/// CPU, memory and storage of the device (storage is the user's partition).
fn system_stats() -> primitive_quick::Stats {
    let mut meter = CPU_METER.lock().unwrap_or_else(|e| e.into_inner());
    primitive_quick::read(meter.get_or_insert_with(primitive_quick::CpuMeter::new), "/mnt/us")
}

/// Read an integer system property, or `None` when it is missing or not a number.
fn get_int(service: &str, prop: &str) -> Option<u32> {
    let out = Command::new("lipc-get-prop")
        .args(["-i", service, prop])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8_lossy(&out.stdout).trim().parse().ok()
}

/// Read a text system property (empty when it cannot be read).
fn get_text(service: &str, prop: &str) -> String {
    Command::new("lipc-get-prop")
        .args([service, prop])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
        .unwrap_or_default()
}

/// Set an integer system property. Returns whether the call succeeded.
fn set_int(service: &str, prop: &str, value: u32) -> bool {
    Command::new("lipc-set-prop")
        .args(["-i", service, prop, &value.to_string()])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// The local clock time and date, e.g. "10:38" and "Mon 16 Nov".
fn local_time() -> (String, String) {
    const DAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    // SAFETY: `time` and `localtime_r` only write into the buffers passed here.
    unsafe {
        let now = libc::time(std::ptr::null_mut());
        let mut tm: libc::tm = std::mem::zeroed();
        if libc::localtime_r(&now, &mut tm).is_null() {
            return ("--:--".to_string(), String::new());
        }
        let clock = format!("{:02}:{:02}", tm.tm_hour, tm.tm_min);
        let day = DAYS.get(tm.tm_wday as usize).copied().unwrap_or("");
        let month = MONTHS.get(tm.tm_mon as usize).copied().unwrap_or("");
        (clock, format!("{day} {} {month}", tm.tm_mday))
    }
}

/// The charger's own flag from sysfs (1 while charging), or None when it cannot be read.
fn charging_flag() -> Option<u32> {
    std::fs::read_to_string(CHARGING_SYSFS).ok()?.trim().parse().ok()
}

/// A sysfs node's text, trimmed (empty when it cannot be read).
fn sysfs_text(path: &str) -> String {
    std::fs::read_to_string(path).map(|t| t.trim().to_string()).unwrap_or_default()
}

/// Whether the charger is connected. Any of three sources counts: the property bus, the charger's flag,
/// and the charger's status text (KOReader reads the status file on this model). Each one can answer 0
/// while another says charging, so none of them ends the search alone. The raw values are returned for
/// the log.
fn charging() -> (bool, Option<u32>, Option<u32>, String) {
    let bus = get_int(POWERD, "isCharging");
    let flag = charging_flag();
    let status = sysfs_text(CHARGER_STATUS_SYSFS);
    let on = bus == Some(1) || flag == Some(1) || status == "Charging";
    (on, bus, flag, status)
}

/// Every power supply the kernel exposes, with its type, status, online and present values, for the log.
/// The status bar's bolt follows whichever one reports the cable, so this shows which one that is.
fn power_supplies() -> String {
    let Ok(dir) = std::fs::read_dir("/sys/class/power_supply") else {
        return "unreadable".to_string();
    };
    let mut names: Vec<String> = dir.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
        .iter()
        .map(|name| {
            let base = format!("/sys/class/power_supply/{name}");
            format!(
                "{name}[type={} status={} online={} present={}]",
                sysfs_text(&format!("{base}/type")),
                sysfs_text(&format!("{base}/status")),
                sysfs_text(&format!("{base}/online")),
                sysfs_text(&format!("{base}/present")),
            )
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Battery level from the property bus, or from the battery's sysfs node if the bus has none.
fn battery_level() -> Option<u32> {
    get_int(POWERD, "battLevel").or_else(|| {
        std::fs::read_to_string(BATTERY_SYSFS)
            .ok()?
            .trim()
            .parse()
            .ok()
    })
}

fn wifi_label(state: &str, on: bool) -> String {
    if !on {
        return "off".to_string();
    }
    match state.to_ascii_uppercase().as_str() {
        "CONNECTED" => "connected".to_string(),
        "" => String::new(),
        _ => "not connected".to_string(),
    }
}

impl DeviceControl for KindleDevice {
    fn status(&mut self) -> DeviceStatus {
        let (clock, date) = local_time();
        let wifi_on = get_int(WIFID, "enable").map_or(false, |v| v != 0);
        let wifi_state = get_text(WIFID, "cmState");
        let battery = battery_level();
        let (charging, bus, flag, status) = charging();
        eprintln!("[device] power supplies: {}", power_supplies());
        // Written to the launcher log, so the values the panel shows can be checked on the device.
        eprintln!(
            "[device] battery {battery:?} charging {charging} (bus {bus:?}, flag {flag:?}, status {status:?}, online {:?}) wifi {wifi_on} state {wifi_state:?}",
            sysfs_text(CHARGER_ONLINE_SYSFS)
        );
        DeviceStatus {
            brightness: get_int(POWERD, "flIntensity").unwrap_or(0).min(LEVEL_MAX),
            warmth: get_int(POWERD, "currentAmberLevel").unwrap_or(0).min(LEVEL_MAX),
            battery,
            charging,
            wifi_on,
            wifi_state: wifi_label(&wifi_state, wifi_on),
            clock,
            date,
            system: system_stats(),
        }
    }

    fn set_brightness(&mut self, level: u32) {
        set_int(POWERD, "flIntensity", level.min(LEVEL_MAX));
    }

    fn set_warmth(&mut self, level: u32) {
        set_int(POWERD, "currentAmberLevel", level.min(LEVEL_MAX));
    }

    fn set_wifi(&mut self, on: bool) {
        set_int(CMD, "wirelessEnable", u32::from(on));
    }
    /// The Kindle's panel is e-ink: the waveforms of the FBInk driver, and the choices the stock reader uses.
    /// AUTO is the default page waveform: partial updates, with the driver choosing the waveform (measured in
    /// the e-ink driver's log). Bars and taps use DU, and GL16 is the alternative.
    fn refresh_modes(&self) -> Option<RefreshModes> {
        Some(RefreshModes {
            page: ["AUTO", "GC16", "GL16", "REAGL", "DU"].map(str::to_string).to_vec(),
            ui: ["DU", "GL16"].map(str::to_string).to_vec(),
            default_page: "AUTO".to_string(),
            default_ui: "DU".to_string(),
            note: "Page turns use the page refresh. AUTO is the stock reader's choice: partial updates, with the driver choosing the waveform. GC16 is partial with full-quality phases; REAGL is for text; DU is fastest. Changes apply after a page turn or a restart.".to_string(),
        })
    }
}
