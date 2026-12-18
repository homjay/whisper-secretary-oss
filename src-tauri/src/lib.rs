//! Whisper Secretary - Voice Transcription Application
//!
//! A cross-platform voice transcription app built with Tauri.

mod commands;
mod http;
mod tray;

#[cfg(target_os = "windows")]
mod windows_audio;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use tauri::plugin::Builder as PluginBuilder;
use tauri::Emitter;
use tauri::Manager;
use tokio::sync::Mutex; // Import Manager trait

use commands::AudioRecorder;
use commands::{delete_audio_file, save_audio_to_history};
use http::{bounded_response_text, client as build_http_client};

#[cfg(target_os = "windows")]
use std::sync::atomic::AtomicU32;
#[cfg(target_os = "windows")]
use std::sync::OnceLock;
#[cfg(target_os = "windows")]
use std::time::{SystemTime, UNIX_EPOCH};
#[cfg(target_os = "windows")]
use windows::Win32::Foundation::HWND;
#[cfg(target_os = "windows")]
use windows::Win32::Foundation::POINT;
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetForegroundWindow, SetForegroundWindow, SetWindowPos, ShowWindow, HWND_TOP,
    HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE,
    SW_SHOWNOACTIVATE,
};

#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
#[cfg(target_os = "windows")]
use windows::Win32::UI::Input::KeyboardAndMouse::{
    VK_BROWSER_BACK, VK_BROWSER_FORWARD, VK_F13, VK_F14, VK_F15, VK_F16, VK_F17, VK_F18, VK_F19,
    VK_F20, VK_F21, VK_F22, VK_F23, VK_F24,
};
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetMessageW, SetWindowsHookExW, TranslateMessage, MSG,
    WH_KEYBOARD_LL, WH_MOUSE_LL, WM_KEYDOWN, WM_SYSKEYDOWN, WM_XBUTTONDOWN, WM_XBUTTONUP,
};
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{KBDLLHOOKSTRUCT, MSLLHOOKSTRUCT};

/// Application state shared across all commands
pub struct AppState {
    /// Audio recorder instance
    pub recorder: Mutex<AudioRecorder>,
    /// Last audio level for UI polling
    pub audio_level: Mutex<f32>,
    /// Flag to prevent concurrent state transitions
    pub is_transitioning: AtomicBool,
    /// Restore input to the start window after shortcut (Windows only)
    pub restore_focus_after_shortcut: AtomicBool,
    /// Target window HWND captured at shortcut start (Windows-only usage)
    pub recording_target_hwnd: Mutex<Option<isize>>,
    /// Whether the UI is capturing a new shortcut (Esc should cancel capture)
    pub shortcut_capture_mode: AtomicBool,
    /// Last active macOS app when shortcut recording starts (used for auto-input restore)
    #[cfg(target_os = "macos")]
    pub mac_target_app: Mutex<Option<(String, String)>>,
    /// If user presses shortcut again while start transition is ongoing,
    /// queue a stop request to run right after recording actually starts.
    pub pending_shortcut_stop: AtomicBool,
    /// Whether mini window should follow mouse cursor when shown.
    pub mini_follow_input: AtomicBool,
    /// Sequence for mini follow loop; increment to stop current loop.
    pub mini_follow_seq: AtomicU64,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            recorder: Mutex::new(AudioRecorder::new()),
            audio_level: Mutex::new(0.0),
            is_transitioning: AtomicBool::new(false),
            restore_focus_after_shortcut: AtomicBool::new(true),
            recording_target_hwnd: Mutex::new(None),
            shortcut_capture_mode: AtomicBool::new(false),
            #[cfg(target_os = "macos")]
            mac_target_app: Mutex::new(None),
            pending_shortcut_stop: AtomicBool::new(false),
            mini_follow_input: AtomicBool::new(false),
            mini_follow_seq: AtomicU64::new(0),
        }
    }
}

#[cfg(target_os = "macos")]
fn get_macos_frontmost_app() -> Option<(String, String)> {
    let output = std::process::Command::new("osascript")
        .arg("-e")
        .arg(
            r#"tell application "System Events"
set p to first application process whose frontmost is true
set appName to name of p
set bid to bundle identifier of p
return bid & tab & appName
end tell"#,
        )
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if raw.is_empty() {
        None
    } else {
        let mut parts = raw.splitn(2, '\t');
        let bid = parts.next().unwrap_or("").trim().to_string();
        let name = parts.next().unwrap_or("").trim().to_string();
        if bid.is_empty() && name.is_empty() {
            None
        } else {
            Some((bid, name))
        }
    }
}

#[cfg(target_os = "macos")]
fn activate_macos_app(bundle_id: &str, app_name: &str) -> bool {
    if !bundle_id.is_empty() {
        let by_id = std::process::Command::new("osascript")
            .arg("-e")
            .arg(
                r#"on run argv
set bid to item 1 of argv
tell application id bid to activate
end run"#,
            )
            .arg(bundle_id)
            .status();
        if matches!(by_id, Ok(s) if s.success()) {
            return true;
        }
    }
    if app_name.is_empty() {
        return false;
    }
    let by_name = std::process::Command::new("osascript")
        .arg("-e")
        .arg(
            r#"on run argv
set appName to item 1 of argv
tell application appName to activate
end run"#,
        )
        .arg(app_name)
        .status();
    matches!(by_name, Ok(s) if s.success())
}

#[cfg(target_os = "macos")]
fn macos_send_cmd_v() -> Result<(), String> {
    use core_graphics::event::{CGEvent, CGEventFlags, CGEventTapLocation};
    use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};

    // macOS virtual keycodes
    const KEY_CMD: u16 = 55;
    const KEY_V: u16 = 9;

    let source = CGEventSource::new(CGEventSourceStateID::CombinedSessionState)
        .map_err(|_| "Failed to create macOS event source".to_string())?;

    let cmd_down = CGEvent::new_keyboard_event(source.clone(), KEY_CMD, true)
        .map_err(|_| "Failed to create cmd_down event".to_string())?;
    cmd_down.post(CGEventTapLocation::HID);

    let v_down = CGEvent::new_keyboard_event(source.clone(), KEY_V, true)
        .map_err(|_| "Failed to create v_down event".to_string())?;
    v_down.set_flags(CGEventFlags::CGEventFlagCommand);
    v_down.post(CGEventTapLocation::HID);

    let v_up = CGEvent::new_keyboard_event(source.clone(), KEY_V, false)
        .map_err(|_| "Failed to create v_up event".to_string())?;
    v_up.set_flags(CGEventFlags::CGEventFlagCommand);
    v_up.post(CGEventTapLocation::HID);

    let cmd_up = CGEvent::new_keyboard_event(source, KEY_CMD, false)
        .map_err(|_| "Failed to create cmd_up event".to_string())?;
    cmd_up.post(CGEventTapLocation::HID);

    Ok(())
}

#[cfg(target_os = "macos")]
fn ensure_macos_accessibility_with_prompt() -> bool {
    macos_accessibility_client::accessibility::application_is_trusted_with_prompt()
}

#[cfg(target_os = "macos")]
fn get_macos_volume() -> Result<f32, String> {
    let output = std::process::Command::new("osascript")
        .arg("-e")
        .arg("output volume of (get volume settings)")
        .output()
        .map_err(|e| format!("Failed to execute osascript: {}", e))?;

    if !output.status.success() {
        return Err("Failed to get volume".to_string());
    }

    let volume_str = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let volume: f32 = volume_str
        .parse()
        .map_err(|_| "Failed to parse volume".to_string())?;

    // macOS volume is 0-100, convert to 0.0-1.0
    Ok(volume / 100.0)
}

#[cfg(target_os = "macos")]
fn set_macos_volume(level: f32) -> Result<(), String> {
    // Convert 0.0-1.0 to 0-100
    let volume = (level * 100.0) as u32;

    let output = std::process::Command::new("osascript")
        .arg("-e")
        .arg(format!("set volume output volume {}", volume))
        .output()
        .map_err(|e| format!("Failed to execute osascript: {}", e))?;

    if !output.status.success() {
        return Err("Failed to set volume".to_string());
    }

    Ok(())
}

#[cfg(target_os = "macos")]
static ORIGINAL_MACOS_VOLUME: std::sync::Mutex<Option<f32>> = std::sync::Mutex::new(None);

#[cfg(target_os = "macos")]
fn save_macos_volume() -> Result<(), String> {
    let volume = get_macos_volume()?;
    let mut saved = ORIGINAL_MACOS_VOLUME
        .lock()
        .map_err(|e| format!("Failed to lock: {}", e))?;
    *saved = Some(volume);
    Ok(())
}

#[cfg(target_os = "macos")]
fn restore_macos_volume() -> Result<(), String> {
    let mut saved = ORIGINAL_MACOS_VOLUME
        .lock()
        .map_err(|e| format!("Failed to lock: {}", e))?;
    if let Some(volume) = *saved {
        set_macos_volume(volume)?;
        *saved = None;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn apply_recording_volume(behavior: &str, lower_level: f32) -> Result<bool, String> {
    if behavior == "none" {
        return Ok(false);
    }
    windows_audio::utils::save_volume()?;
    let result = match behavior {
        "mute" => windows_audio::utils::mute_system(),
        "lower" => windows_audio::utils::set_system_volume(lower_level.clamp(0.0, 1.0)),
        _ => Ok(()),
    };
    if let Err(error) = result {
        let _ = windows_audio::utils::restore_volume();
        return Err(error);
    }
    Ok(matches!(behavior, "mute" | "lower"))
}

#[cfg(target_os = "macos")]
fn apply_recording_volume(behavior: &str, lower_level: f32) -> Result<bool, String> {
    if behavior == "none" {
        return Ok(false);
    }
    save_macos_volume()?;
    let result = match behavior {
        "mute" => set_macos_volume(0.0),
        "lower" => set_macos_volume(lower_level.clamp(0.0, 1.0)),
        _ => Ok(()),
    };
    if let Err(error) = result {
        let _ = restore_macos_volume();
        return Err(error);
    }
    Ok(matches!(behavior, "mute" | "lower"))
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn apply_recording_volume(_behavior: &str, _lower_level: f32) -> Result<bool, String> {
    Ok(false)
}

fn restore_recording_volume() {
    #[cfg(target_os = "windows")]
    if let Err(error) = windows_audio::utils::restore_volume() {
        eprintln!("[Volume] Failed to restore Windows output state: {error}");
    }
    #[cfg(target_os = "macos")]
    if let Err(error) = restore_macos_volume() {
        eprintln!("[Volume] Failed to restore macOS output state: {error}");
    }
}

#[derive(serde::Serialize)]
struct AutoInputPermissionStatus {
    platform: String,
    requires_accessibility: bool,
    trusted: bool,
}

#[tauri::command]
fn check_auto_input_permission(prompt: Option<bool>) -> Result<AutoInputPermissionStatus, String> {
    #[cfg(target_os = "macos")]
    {
        let trusted = if prompt.unwrap_or(false) {
            ensure_macos_accessibility_with_prompt()
        } else {
            macos_accessibility_client::accessibility::application_is_trusted()
        };
        Ok(AutoInputPermissionStatus {
            platform: "macos".to_string(),
            requires_accessibility: true,
            trusted,
        })
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = prompt;
        Ok(AutoInputPermissionStatus {
            platform: std::env::consts::OS.to_string(),
            requires_accessibility: false,
            trusted: true,
        })
    }
}

#[cfg(target_os = "macos")]
fn macos_send_text(text: &str) -> Result<(), String> {
    use core_graphics::event::{CGEvent, CGEventTapLocation};
    use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};

    if text.is_empty() {
        return Ok(());
    }

    let source = CGEventSource::new(CGEventSourceStateID::CombinedSessionState)
        .map_err(|_| "Failed to create macOS event source".to_string())?;

    let down = CGEvent::new_keyboard_event(source.clone(), 0, true)
        .map_err(|_| "Failed to create text_down event".to_string())?;
    down.set_string(text);
    down.post(CGEventTapLocation::HID);

    let up = CGEvent::new_keyboard_event(source, 0, false)
        .map_err(|_| "Failed to create text_up event".to_string())?;
    up.set_string(text);
    up.post(CGEventTapLocation::HID);

    Ok(())
}

#[cfg(target_os = "windows")]
static MOUSE_HOOK_ENABLED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static MOUSE_HOOK_BUTTON: AtomicU32 = AtomicU32::new(0);
#[cfg(target_os = "windows")]
static MOUSE_HOOK_STARTED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static MOUSE_HOOK_LAST_MS: AtomicU64 = AtomicU64::new(0);
#[cfg(target_os = "windows")]
type HookContext = (tauri::AppHandle, Arc<AppState>);
#[cfg(target_os = "windows")]
type SharedHookContext = OnceLock<std::sync::Mutex<Option<HookContext>>>;
#[cfg(target_os = "windows")]
static MOUSE_HOOK_CONTEXT: SharedHookContext = OnceLock::new();

#[cfg(target_os = "windows")]
static KEY_HOOK_ENABLED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static KEY_HOOK_VK: AtomicU32 = AtomicU32::new(0);
#[cfg(target_os = "windows")]
static KEY_HOOK_STARTED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static KEY_HOOK_LAST_MS: AtomicU64 = AtomicU64::new(0);
#[cfg(target_os = "windows")]
static KEY_HOOK_CONTEXT: SharedHookContext = OnceLock::new();

#[cfg(target_os = "windows")]
fn set_mouse_shortcut(app: tauri::AppHandle, state: Arc<AppState>, button: u32, enabled: bool) {
    let context = MOUSE_HOOK_CONTEXT.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(mut guard) = context.lock() {
        *guard = Some((app, state));
    }
    MOUSE_HOOK_BUTTON.store(button, Ordering::SeqCst);
    MOUSE_HOOK_ENABLED.store(enabled, Ordering::SeqCst);

    if enabled {
        ensure_mouse_hook_thread();
    }
}

#[cfg(target_os = "windows")]
fn set_keyboard_shortcut(app: tauri::AppHandle, state: Arc<AppState>, vk: u32, enabled: bool) {
    let context = KEY_HOOK_CONTEXT.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(mut guard) = context.lock() {
        *guard = Some((app, state));
    }
    KEY_HOOK_VK.store(vk, Ordering::SeqCst);
    KEY_HOOK_ENABLED.store(enabled, Ordering::SeqCst);

    if enabled {
        ensure_keyboard_hook_thread();
    }
}

#[cfg(target_os = "windows")]
fn ensure_mouse_hook_thread() {
    if MOUSE_HOOK_STARTED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }

    std::thread::spawn(|| unsafe {
        let hook = match SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook_proc), None, 0) {
            Ok(h) => h,
            Err(_) => {
                MOUSE_HOOK_STARTED.store(false, Ordering::SeqCst);
                return;
            }
        };
        if hook.0.is_null() {
            MOUSE_HOOK_STARTED.store(false, Ordering::SeqCst);
            return;
        }
        println!("[MouseHook] Installed low-level mouse hook");

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).into() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        let _ = CallNextHookEx(Some(hook), 0, WPARAM(0), LPARAM(0));
    });
}

#[cfg(target_os = "windows")]
fn ensure_keyboard_hook_thread() {
    if KEY_HOOK_STARTED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }

    std::thread::spawn(|| unsafe {
        let hook = match SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook_proc), None, 0) {
            Ok(h) => h,
            Err(_) => {
                KEY_HOOK_STARTED.store(false, Ordering::SeqCst);
                return;
            }
        };
        if hook.0.is_null() {
            KEY_HOOK_STARTED.store(false, Ordering::SeqCst);
            return;
        }
        println!("[KeyHook] Installed low-level keyboard hook");

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).into() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        let _ = CallNextHookEx(Some(hook), 0, WPARAM(0), LPARAM(0));
    });
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn mouse_hook_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let msg = wparam.0 as u32;
    if code >= 0
        && (msg == WM_XBUTTONDOWN || msg == WM_XBUTTONUP)
        && MOUSE_HOOK_ENABLED.load(Ordering::SeqCst)
    {
        let info = *(lparam.0 as *const MSLLHOOKSTRUCT);
        let button = (info.mouseData >> 16) & 0xffff;
        let target = MOUSE_HOOK_BUTTON.load(Ordering::SeqCst);
        if target != 0 && button == target {
            let now_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let last_ms = MOUSE_HOOK_LAST_MS.load(Ordering::SeqCst);
            if now_ms.saturating_sub(last_ms) < 180 {
                return CallNextHookEx(None, code, wparam, lparam);
            }
            MOUSE_HOOK_LAST_MS.store(now_ms, Ordering::SeqCst);
            println!("[MouseHook] XBUTTON trigger: {}", button);
            if let Some(ctx) = MOUSE_HOOK_CONTEXT.get() {
                if let Ok(guard) = ctx.lock() {
                    if let Some((app, state)) = guard.as_ref() {
                        let app_handle = app.clone();
                        let state_inner = state.clone();
                        tauri::async_runtime::spawn(async move {
                            handle_shortcut_trigger(app_handle, state_inner).await;
                        });
                    }
                }
            }
        }
    }

    CallNextHookEx(None, code, wparam, lparam)
}

#[cfg(target_os = "windows")]
unsafe extern "system" fn keyboard_hook_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let msg = wparam.0 as u32;
    if code >= 0
        && (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN)
        && KEY_HOOK_ENABLED.load(Ordering::SeqCst)
    {
        let info = *(lparam.0 as *const KBDLLHOOKSTRUCT);
        let vk = info.vkCode;
        let target = KEY_HOOK_VK.load(Ordering::SeqCst);
        if target != 0 && vk == target {
            let now_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let last_ms = KEY_HOOK_LAST_MS.load(Ordering::SeqCst);
            if now_ms.saturating_sub(last_ms) < 180 {
                return CallNextHookEx(None, code, wparam, lparam);
            }
            KEY_HOOK_LAST_MS.store(now_ms, Ordering::SeqCst);
            println!("[KeyHook] VK trigger: {}", vk);
            if let Some(ctx) = KEY_HOOK_CONTEXT.get() {
                if let Ok(guard) = ctx.lock() {
                    if let Some((app, state)) = guard.as_ref() {
                        let app_handle = app.clone();
                        let state_inner = state.clone();
                        tauri::async_runtime::spawn(async move {
                            handle_shortcut_trigger(app_handle, state_inner).await;
                        });
                    }
                }
            }
        }
    }

    CallNextHookEx(None, code, wparam, lparam)
}

#[cfg(target_os = "windows")]
fn parse_mouse_shortcut(shortcut_str: &str) -> Option<u32> {
    let s = shortcut_str.trim().to_lowercase();
    let parts = s.split('+');
    for part in parts {
        let p = part.trim();
        match p {
            "mouse4" | "xbutton1" => return Some(1),
            "mouse5" | "xbutton2" => return Some(2),
            _ => {}
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn parse_special_key_shortcut(shortcut_str: &str) -> Option<u32> {
    let s = shortcut_str.trim().to_lowercase();
    for part in s.split('+') {
        let p = part.trim();
        match p {
            "browserback" => return Some(VK_BROWSER_BACK.0 as u32),
            "browserforward" => return Some(VK_BROWSER_FORWARD.0 as u32),
            "f13" => return Some(VK_F13.0 as u32),
            "f14" => return Some(VK_F14.0 as u32),
            "f15" => return Some(VK_F15.0 as u32),
            "f16" => return Some(VK_F16.0 as u32),
            "f17" => return Some(VK_F17.0 as u32),
            "f18" => return Some(VK_F18.0 as u32),
            "f19" => return Some(VK_F19.0 as u32),
            "f20" => return Some(VK_F20.0 as u32),
            "f21" => return Some(VK_F21.0 as u32),
            "f22" => return Some(VK_F22.0 as u32),
            "f23" => return Some(VK_F23.0 as u32),
            "f24" => return Some(VK_F24.0 as u32),
            _ => {}
        }
    }
    None
}

async fn handle_shortcut_trigger(app_handle_thread: tauri::AppHandle, state_thread: Arc<AppState>) {
    // Check if recording
    let is_recording = {
        let recorder = state_thread.recorder.lock().await;
        recorder.is_recording()
    };

    if is_recording {
        #[cfg(target_os = "macos")]
        {
            // When stopping via shortcut, capture the currently focused app.
            // This fixes "start from main button, stop by shortcut" flow where
            // target app is chosen only at stop time.
            let app_name = get_macos_frontmost_app();
            if let Some((bid, name)) = app_name.clone() {
                println!(
                    "[Shortcut] Captured stop-target macOS app: name={}, bundle_id={}",
                    name, bid
                );
            }
            let mut guard = state_thread.mac_target_app.lock().await;
            *guard = app_name;
        }
        // Stopping path: use transition lock to debounce repeated stop triggers.
        if state_thread.is_transitioning.swap(true, Ordering::SeqCst) {
            println!("[Shortcut] Already transitioning, ignoring shortcut press");
            return;
        }
        println!("[Shortcut] Stopping via emit...");
        let _ = app_handle_thread.emit("shortcut-stop", ());
        if let Some(main_win) = app_handle_thread.get_webview_window("main") {
            let _ = main_win.emit("shortcut-stop", ());
        }
        if let Some(mini_win) = app_handle_thread.get_webview_window("mini") {
            let _ = mini_win.emit("shortcut-stop", ());
        }
        let _ = app_handle_thread.emit("recording-processing", ());
        if let Some(mini_win) = app_handle_thread.get_webview_window("mini") {
            let _ = mini_win.emit("recording-processing", ());
        }
    } else {
        // Starting path: do not take transition lock here, otherwise stop shortcut
        // may be blocked after recording starts.
        // But still block starts while processing/finalizing. If user presses
        // shortcut again during this window, queue a stop request.
        if state_thread.is_transitioning.load(Ordering::SeqCst) {
            state_thread
                .pending_shortcut_stop
                .store(true, Ordering::SeqCst);
            println!("[Shortcut] Busy transitioning/processing, queued stop after start");
            return;
        }
        #[cfg(target_os = "windows")]
        {
            let target = if state_thread
                .restore_focus_after_shortcut
                .load(Ordering::SeqCst)
            {
                get_foreground_window_raw()
            } else {
                None
            };
            let mut guard = state_thread.recording_target_hwnd.lock().await;
            *guard = target;
        }
        #[cfg(target_os = "macos")]
        {
            let app_name = get_macos_frontmost_app();
            if let Some((bid, name)) = app_name.clone() {
                println!(
                    "[Shortcut] Captured frontmost macOS app: name={}, bundle_id={}",
                    name, bid
                );
            }
            let mut guard = state_thread.mac_target_app.lock().await;
            *guard = app_name;
        }
        println!("[Shortcut] Starting via shortcut-start event...");
        let _ = app_handle_thread.emit("shortcut-start", ());
        if let Some(main_win) = app_handle_thread.get_webview_window("main") {
            let _ = main_win.emit("shortcut-start", ());
        }
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.show();
        let _ = main_win.unminimize();
        let _ = main_win.set_focus();
    }
}

#[cfg(target_os = "windows")]
fn show_mini_window_no_activate(mini_win: &tauri::WebviewWindow) {
    if let Ok(hwnd) = mini_win.hwnd() {
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOP),
                0,
                0,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
            );
        }
    } else {
        let _ = mini_win.show();
    }
}

#[cfg(target_os = "windows")]
fn pulse_mini_window_front(mini_win: &tauri::WebviewWindow) {
    if let Ok(hwnd) = mini_win.hwnd() {
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
            );
        }
    }
}

#[cfg(target_os = "windows")]
fn get_foreground_window_raw() -> Option<isize> {
    let hwnd = unsafe { GetForegroundWindow() };
    let raw = hwnd.0 as isize;
    if raw != 0 {
        println!("[Rust] Captured foreground window: HWND={}", raw);
        Some(raw)
    } else {
        println!("[Rust] No foreground window found");
        None
    }
}

#[cfg(target_os = "windows")]
fn restore_foreground_window_raw(raw: isize) {
    use windows::Win32::UI::WindowsAndMessaging::{IsIconic, ShowWindow, SW_RESTORE};
    let hwnd = HWND(raw as *mut _);
    unsafe {
        println!("[Rust] Restoring foreground window: HWND={}", raw);
        // Restore only if minimized to avoid unmaximizing/fullscreen windows
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        // Then bring to foreground
        let result = SetForegroundWindow(hwnd);
        println!("[Rust] SetForegroundWindow result: {}", result.as_bool());
    }
}

/// Shared logic for starting recording, can be called from Command or Shortcut
async fn start_recording_logic(
    app: tauri::AppHandle,
    state: &Arc<AppState>,
    force_show_mini: bool,
    minimize_main_window: bool,
    _from_shortcut: bool,
) -> Result<(), String> {
    // 1. Start recording and release the lock IMMEDIATELY
    {
        let recorder = state.recorder.lock().await;
        if recorder.is_recording() {
            return Ok(()); // Already recording
        }
        recorder.start(app.clone()).map_err(|e| e.to_string())?;
    }

    // 2. Window Management
    let mut showed_mini = false;
    if let Some(main_win) = app.get_webview_window("main") {
        let mini_follow_input = state.mini_follow_input.load(Ordering::SeqCst);
        let is_main_focused = main_win.is_focused().unwrap_or(false);
        let is_main_visible = main_win.is_visible().unwrap_or(false);

        let is_app_globally_focused = {
            #[cfg(target_os = "macos")]
            {
                if let Some((_, name)) = get_macos_frontmost_app() {
                    name == "whisper-secretary" || name == "Whisper Secretary"
                } else {
                    false
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                is_main_focused
            }
        };
        let is_main_globally_focused = is_main_focused && is_app_globally_focused;

        let should_show_mini = force_show_mini
            || minimize_main_window
            || !is_main_globally_focused
            || !is_main_visible;

        if should_show_mini {
            println!("[Window] Main not focused/visible, switching to Mini");
            if minimize_main_window {
                let _ = main_win.minimize();
            }

            if let Some(mini_win) = app.get_webview_window("mini") {
                if mini_follow_input {
                    // In follow mode, place mini window near cursor BEFORE show
                    // to avoid initial "center flash then jump".
                    let _ = place_mini_near_cursor(&app, &mini_win);
                } else if let Ok(Some(monitor)) = main_win.current_monitor() {
                    let size = monitor.size();
                    let scale = monitor.scale_factor();
                    let win_w = 160;
                    let win_h = 56;
                    let margin = (72.0 * scale) as i32;

                    let x = (size.width as i32 - (win_w as f64 * scale) as i32) / 2;
                    let y = size.height as i32 - (win_h as f64 * scale) as i32 - margin;

                    let _ = mini_win.set_size(tauri::PhysicalSize::new(win_w as u32, win_h as u32));
                    let _ = mini_win.set_position(tauri::PhysicalPosition::new(x, y));
                }

                #[cfg(target_os = "windows")]
                show_mini_window_no_activate(&mini_win);
                #[cfg(not(target_os = "windows"))]
                {
                    let _ = mini_win.show();
                }
                showed_mini = true;
            }
        }
    }

    // 3. Give mini window time to mount its event listeners if it was just shown
    if showed_mini {
        println!("[Window] Waiting for Mini window to initialize...");
        tokio::time::sleep(std::time::Duration::from_millis(40)).await;
        println!("[Window] Mini window should be ready now");
        if let Some(mini_win) = app.get_webview_window("mini") {
            #[cfg(target_os = "windows")]
            {
                // Keep mini window topmost while recording to avoid being covered by other apps.
                pulse_mini_window_front(&mini_win);
                // NOTE: We intentionally do NOT release topmost here.
                // The original logic below caused the mini window to drop behind other apps
                // after ~350ms, which made the follow-mouse red dot disappear when switching
                // focus. Keeping it topmost fixes that, but it may affect fixed-position mode
                // (mini window no longer auto-hides behind other windows).
                //
                // let mini_win_clone = mini_win.clone();
                // tauri::async_runtime::spawn(async move {
                //     tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                //     release_mini_window_topmost(&mini_win_clone);
                // });
            }
            #[cfg(not(target_os = "windows"))]
            {
                let _ = mini_win.set_always_on_top(true);
                // NOTE: We intentionally do NOT release always-on-top here.
                // The original logic below caused the mini window to drop behind other apps
                // after ~350ms, which made the follow-mouse red dot disappear when switching
                // focus. Keeping it topmost fixes that, but it may affect fixed-position mode
                // (mini window no longer auto-hides behind other windows).
                //
                // let mini_win_clone = mini_win.clone();
                // tauri::async_runtime::spawn(async move {
                //     tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                //     let _ = mini_win_clone.set_always_on_top(false);
                // });
            }
        }
    }

    #[cfg(target_os = "macos")]
    if _from_shortcut {
        let target = {
            let guard = state.mac_target_app.lock().await;
            guard.clone()
        };
        if let Some((bundle_id, app_name)) = target {
            if app_name != "whisper-secretary" && app_name != "Whisper Secretary" {
                // Ensure mini overlay does not steal focus from target input app.
                let _ = activate_macos_app(&bundle_id, &app_name);
            }
        }
    }

    // 4. Emit event for state sync to all windows
    println!("[Rust] Emitting recording-started event to all windows");
    let _ = app.emit("recording-started", ());
    if let Some(mini_win) = app.get_webview_window("mini") {
        println!("[Rust] Emitting recording-started event to mini window");
        let _ = mini_win.emit("recording-started", ());
    }

    // Ensure follow loop starts even if mini was already visible.
    if state.mini_follow_input.load(Ordering::SeqCst) {
        start_mini_follow(app.clone(), state.clone());
    }

    // 4b. Safety resend for mini window (fix missed listener attach)
    {
        let app_handle = app.clone();
        let state_clone = state.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(180)).await;
            let is_recording = {
                let recorder = state_clone.recorder.lock().await;
                recorder.is_recording()
            };
            if !is_recording {
                return;
            }
            if let Some(mini_win) = app_handle.get_webview_window("mini") {
                let _ = mini_win.emit("recording-started", ());
            }
        });
    }

    // 5. Register global Esc to cancel recording
    register_esc_for_recording(&app, state);

    Ok(())
}

fn register_esc_for_recording(app: &tauri::AppHandle, state: &Arc<AppState>) {
    use tauri_plugin_global_shortcut::{
        Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState,
    };

    let esc_shortcut = Shortcut::new(Some(Modifiers::empty()), Code::Escape);
    let state_thread = state.clone();

    // We ignore errors here (e.g. if already registered)
    let _ = app
        .global_shortcut()
        .on_shortcut(esc_shortcut, move |app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                let app_handle_thread = app.clone();
                let state_thread = state_thread.clone();
                tauri::async_runtime::spawn(async move {
                    let is_recording = {
                        let recorder = state_thread.recorder.lock().await;
                        recorder.is_recording()
                    };
                    if is_recording {
                        println!("[Rust] Global Esc pressed, cancelling recording...");
                        let _ =
                            cancel_recording_logic(app_handle_thread.clone(), &state_thread).await;
                    }
                });
            }
        });
}

fn unregister_esc_for_recording(app: &tauri::AppHandle) {
    use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};
    let esc_shortcut = Shortcut::new(Some(Modifiers::empty()), Code::Escape);
    let _ = app.global_shortcut().unregister(esc_shortcut);
}

/// Start recording audio
#[tauri::command]
async fn start_recording(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    from_shortcut: Option<bool>,
    minimize_main_window: Option<bool>,
    mini_follow_input: Option<bool>,
    system_volume_behavior: Option<String>,
    system_volume_lower_level: Option<f32>,
) -> Result<(), String> {
    if let Some(follow) = mini_follow_input {
        state.mini_follow_input.store(follow, Ordering::SeqCst);
    }

    let volume_behavior = system_volume_behavior.as_deref().unwrap_or("none");
    let volume_adjusted = apply_recording_volume(
        volume_behavior,
        system_volume_lower_level.unwrap_or(20.0) / 100.0,
    )?;

    let preserve_target = from_shortcut.unwrap_or(false);
    if !preserve_target {
        if let Ok(mut guard) = state.recording_target_hwnd.try_lock() {
            *guard = None;
        } else {
            let mut guard = state.recording_target_hwnd.lock().await;
            *guard = None;
        }
    }
    if let Err(error) = start_recording_logic(
        app.clone(),
        &state,
        false,
        minimize_main_window.unwrap_or(false),
        preserve_target,
    )
    .await
    {
        if volume_adjusted {
            restore_recording_volume();
        }
        return Err(error);
    }

    // Drain queued stop generated by a second shortcut press during start transition.
    if state.pending_shortcut_stop.swap(false, Ordering::SeqCst) {
        println!("[Shortcut] Draining queued stop after start");
        let _ = app.emit("shortcut-stop", ());
        if let Some(main_win) = app.get_webview_window("main") {
            let _ = main_win.emit("shortcut-stop", ());
        }
        if let Some(mini_win) = app.get_webview_window("mini") {
            let _ = mini_win.emit("shortcut-stop", ());
        }
        let _ = app.emit("recording-processing", ());
        if let Some(mini_win) = app.get_webview_window("mini") {
            let _ = mini_win.emit("recording-processing", ());
        }
    }

    Ok(())
}

/// Notify all windows that processing has started
#[tauri::command]
async fn notify_processing(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<(), String> {
    if state.is_transitioning.swap(true, Ordering::SeqCst) {
        println!("[Rust] notify_processing ignored: already transitioning");
        return Ok(());
    }
    println!("[Rust] Broadcasting processing state");
    let _ = app.emit("recording-processing", ());
    if let Some(mini_win) = app.get_webview_window("mini") {
        let _ = mini_win.emit("recording-processing", ());
    }
    Ok(())
}

/// Request stop recording from any window
#[tauri::command]
async fn request_stop(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let is_recording = {
        let recorder = state.recorder.lock().await;
        recorder.is_recording()
    };
    if !is_recording {
        println!("[Rust] request_stop ignored: recorder already idle");
        return Ok(());
    }
    if state.is_transitioning.swap(true, Ordering::SeqCst) {
        println!("[Rust] request_stop ignored: already transitioning");
        return Ok(());
    }
    let _ = app.emit("shortcut-stop", ());
    if let Some(mini_win) = app.get_webview_window("mini") {
        let _ = mini_win.emit("shortcut-stop", ());
    }
    let _ = app.emit("recording-processing", ());
    if let Some(mini_win) = app.get_webview_window("mini") {
        let _ = mini_win.emit("recording-processing", ());
    }
    Ok(())
}

/// Stop recording and return base64 WAV audio
#[tauri::command]
async fn stop_recording(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    skip_short: Option<bool>,
    min_duration: Option<f64>,
    skip_silent: Option<bool>,
    silence_threshold: Option<f32>,
) -> Result<String, String> {
    unregister_esc_for_recording(&app);

    restore_recording_volume();

    let audio_data = {
        let recorder = state.recorder.lock().await;
        recorder
            .stop_with_validation(
                skip_short.unwrap_or(true),
                min_duration.unwrap_or(1.0),
                skip_silent.unwrap_or(false),
                silence_threshold.unwrap_or(0.15),
            )
            .map_err(|e| e.to_string())?
    };

    if let Ok(mut level_guard) = state.audio_level.try_lock() {
        *level_guard = 0.0;
    }
    // DO NOT clear recording_target_hwnd here. It must be preserved for paste_clipboard.
    // It will be cleared in paste_clipboard (on success) or cancel_recording/finalize_processing.
    // if let Ok(mut target_guard) = state.recording_target_hwnd.try_lock() {
    //     *target_guard = None;
    // }

    let _ = app.emit("recording-stopped", ());
    if let Some(mini_win) = app.get_webview_window("mini") {
        let _ = mini_win.emit("recording-stopped", ());
    }

    use base64::{engine::general_purpose, Engine as _};
    Ok(general_purpose::STANDARD.encode(audio_data))
}

/// Get last audio level for UI polling
#[tauri::command]
async fn get_audio_level(state: tauri::State<'_, Arc<AppState>>) -> Result<f32, String> {
    let level = *state.audio_level.lock().await;
    Ok(level)
}

/// Update the global shortcut dynamically from frontend config
#[tauri::command]
async fn update_global_shortcut(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    shortcut_str: String,
    restore_focus_after_shortcut: Option<bool>,
    mini_follow_input: Option<bool>,
) -> Result<(), String> {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

    // Convert State back to Arc<AppState> to move into closure
    let state_inner = state.inner().clone();

    if let Some(restore) = restore_focus_after_shortcut {
        state_inner
            .restore_focus_after_shortcut
            .store(restore, Ordering::SeqCst);
    }
    if let Some(follow) = mini_follow_input {
        state_inner
            .mini_follow_input
            .store(follow, Ordering::SeqCst);
    }

    #[cfg(target_os = "windows")]
    {
        if shortcut_str.is_empty() {
            set_mouse_shortcut(app.clone(), state_inner.clone(), 0, false);
            set_keyboard_shortcut(app.clone(), state_inner.clone(), 0, false);
        } else if let Some(btn) = parse_mouse_shortcut(&shortcut_str) {
            set_mouse_shortcut(app.clone(), state_inner.clone(), btn, true);
            set_keyboard_shortcut(app.clone(), state_inner.clone(), 0, false);
            return Ok(());
        } else if let Some(vk) = parse_special_key_shortcut(&shortcut_str) {
            set_mouse_shortcut(app.clone(), state_inner.clone(), 0, false);
            set_keyboard_shortcut(app.clone(), state_inner.clone(), vk, true);
            return Ok(());
        } else {
            set_mouse_shortcut(app.clone(), state_inner.clone(), 0, false);
            set_keyboard_shortcut(app.clone(), state_inner.clone(), 0, false);
        }
    }

    // Parse the new shortcut if not empty
    let new_shortcut = if !shortcut_str.is_empty() {
        let s = shortcut_str
            .parse::<Shortcut>()
            .map_err(|e| format!("Invalid shortcut format: {}", e))?;
        Some(s)
    } else {
        None
    };

    // Check if the shortcut is already registered to avoid redundant unregistration/re-registration
    let already_registered = if let Some(ref s) = new_shortcut {
        app.global_shortcut().is_registered(*s)
    } else {
        false
    };

    if !already_registered {
        // Only unregister and register if the shortcut actually changed/needs registration
        let _ = app.global_shortcut().unregister_all();

        if let Some(shortcut) = new_shortcut {
            println!("[Rust] Updating global shortcut to: {}", shortcut_str);
            app.global_shortcut()
                .on_shortcut(shortcut, move |app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        println!("[Rust-Shortcut] Triggered: {}", _shortcut.id());
                        let app_handle_thread = app.clone();
                        let state_thread = state_inner.clone();

                        tauri::async_runtime::spawn(async move {
                            handle_shortcut_trigger(app_handle_thread, state_thread).await;
                        });
                    }
                })
                .map_err(|e| {
                    format!(
                        "Failed to register global shortcut '{}': {}",
                        shortcut_str, e
                    )
                })?;
        }
    } else {
        println!(
            "[Rust] Shortcut '{}' is already registered, skipping re-registration",
            shortcut_str
        );
    }

    Ok(())
}

/// Cancel recording without uploading or transcribing
#[tauri::command]
async fn cancel_recording(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<(), String> {
    cancel_recording_logic(app, &state).await
}

#[tauri::command]
async fn hide_mini_window(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let is_recording = {
        let recorder = state.recorder.lock().await;
        recorder.is_recording()
    };
    if is_recording {
        println!("[Window] hide_mini_window ignored: recording still active");
        return Ok(());
    }
    if state.is_transitioning.load(Ordering::SeqCst) {
        println!("[Window] hide_mini_window ignored: processing still active");
        return Ok(());
    }
    if let Some(mini_win) = app.get_webview_window("mini") {
        #[cfg(target_os = "windows")]
        {
            if let Ok(hwnd) = mini_win.hwnd() {
                unsafe {
                    let _ = ShowWindow(hwnd, SW_HIDE);
                }
            }
        }
        let _ = mini_win.hide();
    }
    Ok(())
}

fn stop_mini_follow(state: &Arc<AppState>) {
    state.mini_follow_seq.fetch_add(1, Ordering::SeqCst);
}

// Mini follow window size/offset, expressed in logical points.
// They are converted to physical pixels per-monitor (using that monitor's
// scale factor) so placement is correct in mixed-DPI multi-monitor setups.
const MINI_FOLLOW_LOGICAL_WIDTH: f64 = 32.0;
const MINI_FOLLOW_LOGICAL_HEIGHT: f64 = 32.0;
const MINI_FOLLOW_LOGICAL_OFFSET_X: f64 = 12.0;
const MINI_FOLLOW_LOGICAL_OFFSET_Y: f64 = 12.0;
const MINI_FOLLOW_LOGICAL_EDGE_MARGIN: f64 = 8.0;

/// Placement of the follow-mouse mini window.
///
/// All values are in **physical pixels** in the global desktop coordinate
/// space (origin = top-left of the primary monitor). Keeping everything
/// physical avoids the logical/physical conversion that broke multi-monitor
/// placement when monitors have different scale factors.
#[derive(Clone, Copy)]
struct MiniFollowPlacement {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

fn current_cursor_position(_app: &tauri::AppHandle) -> Option<tauri::PhysicalPosition<f64>> {
    #[cfg(target_os = "windows")]
    {
        let mut pt = POINT { x: 0, y: 0 };
        if unsafe { GetCursorPos(&mut pt) }.is_ok() {
            Some(tauri::PhysicalPosition::new(pt.x as f64, pt.y as f64))
        } else {
            None
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        _app.cursor_position().ok()
    }
}

#[allow(dead_code)]
fn monitor_bounds(monitor: &tauri::window::Monitor) -> (f64, f64, f64, f64) {
    let work_area = monitor.work_area();
    if work_area.size.width > 0 && work_area.size.height > 0 {
        return (
            work_area.position.x as f64,
            work_area.position.y as f64,
            work_area.size.width as f64,
            work_area.size.height as f64,
        );
    }

    let pos = monitor.position();
    let size = monitor.size();
    (
        pos.x as f64,
        pos.y as f64,
        size.width as f64,
        size.height as f64,
    )
}

fn monitor_full_bounds(monitor: &tauri::window::Monitor) -> (f64, f64, f64, f64) {
    let pos = monitor.position();
    let size = monitor.size();
    (
        pos.x as f64,
        pos.y as f64,
        size.width as f64,
        size.height as f64,
    )
}

fn distance_to_monitor_sq(cursor_x: f64, cursor_y: f64, monitor: &tauri::window::Monitor) -> f64 {
    let (x, y, width, height) = monitor_full_bounds(monitor);
    let right = x + width;
    let bottom = y + height;

    let dx = if cursor_x < x {
        x - cursor_x
    } else if cursor_x > right {
        cursor_x - right
    } else {
        0.0
    };
    let dy = if cursor_y < y {
        y - cursor_y
    } else if cursor_y > bottom {
        cursor_y - bottom
    } else {
        0.0
    };

    dx * dx + dy * dy
}

fn monitor_for_cursor(
    app: &tauri::AppHandle,
    cursor_x: f64,
    cursor_y: f64,
) -> Option<tauri::window::Monitor> {
    app.monitor_from_point(cursor_x, cursor_y)
        .ok()
        .flatten()
        .or_else(|| {
            app.available_monitors().ok().and_then(|monitors| {
                monitors.into_iter().min_by(|a, b| {
                    distance_to_monitor_sq(cursor_x, cursor_y, a)
                        .partial_cmp(&distance_to_monitor_sq(cursor_x, cursor_y, b))
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
            })
        })
        .or_else(|| app.primary_monitor().ok().flatten())
}

fn mini_follow_placement_for_cursor(
    app: &tauri::AppHandle,
    cursor: tauri::PhysicalPosition<f64>,
) -> Option<MiniFollowPlacement> {
    let monitor = monitor_for_cursor(app, cursor.x, cursor.y)?;
    let scale = monitor.scale_factor().max(1.0);

    // Everything below is in physical pixels. Monitor bounds from Tauri are
    // physical, `cursor` is physical, so no logical/physical mixing — this is
    // what keeps the dot on the right monitor in multi-screen / mixed-DPI setups.
    let (mon_x, mon_y, mon_w, mon_h) = monitor_full_bounds(&monitor);

    let win_w = MINI_FOLLOW_LOGICAL_WIDTH * scale;
    let win_h = MINI_FOLLOW_LOGICAL_HEIGHT * scale;
    let offset_x = MINI_FOLLOW_LOGICAL_OFFSET_X * scale;
    let offset_y = MINI_FOLLOW_LOGICAL_OFFSET_Y * scale;
    let edge_margin = MINI_FOLLOW_LOGICAL_EDGE_MARGIN * scale;

    let right_edge = mon_x + mon_w;
    let bottom_edge = mon_y + mon_h;

    let mut px = cursor.x + offset_x;
    let mut py = cursor.y + offset_y;

    // Flip to the other side of the cursor if it would overflow this monitor.
    if px + win_w > right_edge {
        px = cursor.x - win_w - offset_x;
    }
    if py + win_h > bottom_edge {
        py = cursor.y - win_h - offset_y;
    }

    // Clamp so the window always stays inside the monitor the cursor is on,
    // never bleeding onto an adjacent screen.
    let min_x = mon_x + edge_margin;
    let min_y = mon_y + edge_margin;
    let max_x = (right_edge - win_w - edge_margin).max(min_x);
    let max_y = (bottom_edge - win_h - edge_margin).max(min_y);

    let final_px = px.clamp(min_x, max_x);
    let final_py = py.clamp(min_y, max_y);

    Some(MiniFollowPlacement {
        x: final_px.round() as i32,
        y: final_py.round() as i32,
        width: win_w.round() as u32,
        height: win_h.round() as u32,
    })
}

fn place_mini_near_cursor(app: &tauri::AppHandle, mini_win: &tauri::WebviewWindow) -> bool {
    if let Some(cursor) = current_cursor_position(app) {
        if let Some(placement) = mini_follow_placement_for_cursor(app, cursor) {
            // Use physical coordinates everywhere. Logical positioning was the
            // source of multi-screen drift: LogicalPosition is interpreted with
            // the primary monitor's scale factor, which is wrong when the cursor
            // is on a monitor with a different scale factor.
            let _ = mini_win.set_size(tauri::PhysicalSize::new(placement.width, placement.height));
            let _ = mini_win.set_position(tauri::PhysicalPosition::new(placement.x, placement.y));
            return true;
        }
    }
    false
}

fn start_mini_follow(app: tauri::AppHandle, state: Arc<AppState>) {
    if !state.mini_follow_input.load(Ordering::SeqCst) {
        return;
    }
    let seq = state.mini_follow_seq.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn(async move {
        // Single physical-pixel loop for all platforms. Physical coordinates
        // are correct in multi-monitor / mixed-DPI setups; the old per-platform
        // split used LogicalPosition on non-Windows, which drifted because
        // logical coordinates are resolved against the primary monitor's scale.
        let mut last_x: i32 = i32::MIN;
        let mut last_y: i32 = i32::MIN;
        let mut last_width: u32 = 0;
        let mut last_height: u32 = 0;
        loop {
            if state.mini_follow_seq.load(Ordering::SeqCst) != seq {
                break;
            }
            if !state.mini_follow_input.load(Ordering::SeqCst) {
                break;
            }
            let mini_win = match app.get_webview_window("mini") {
                Some(win) => win,
                None => break,
            };

            if let Some(cursor) = current_cursor_position(&app) {
                if let Some(placement) = mini_follow_placement_for_cursor(&app, cursor) {
                    if placement.width != last_width || placement.height != last_height {
                        last_width = placement.width;
                        last_height = placement.height;
                        let _ = mini_win
                            .set_size(tauri::PhysicalSize::new(placement.width, placement.height));
                    }

                    let xi = placement.x;
                    let yi = placement.y;
                    let should_move = last_x == i32::MIN
                        || last_y == i32::MIN
                        || xi.abs_diff(last_x) > 1
                        || yi.abs_diff(last_y) > 1;
                    if should_move {
                        last_x = xi;
                        last_y = yi;
                        // On Windows, SetWindowPos with SWP_NOACTIVATE avoids
                        // stealing focus while following the cursor. Other
                        // platforms fall back to set_position.
                        #[cfg(target_os = "windows")]
                        {
                            // Keep the non-Send HWND entirely inside this
                            // synchronous scope so it cannot live across the
                            // async sleep below.
                            let positioned_with_hwnd = {
                                if let Ok(hwnd) = mini_win.hwnd() {
                                    unsafe {
                                        let _ = SetWindowPos(
                                            hwnd,
                                            None,
                                            xi,
                                            yi,
                                            0,
                                            0,
                                            SWP_NOACTIVATE | SWP_NOSIZE | SWP_SHOWWINDOW,
                                        );
                                    }
                                    true
                                } else {
                                    false
                                }
                            };
                            if positioned_with_hwnd {
                                tokio::time::sleep(std::time::Duration::from_millis(16)).await;
                                continue;
                            }
                        }
                        let _ = mini_win.set_position(tauri::PhysicalPosition::new(xi, yi));
                    }
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(16)).await;
        }
    });
}

/// Mini window ready handshake: re-sync state if mini missed early events
#[tauri::command]
async fn mini_ready(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let is_recording = {
        let recorder = state.recorder.lock().await;
        recorder.is_recording()
    };
    if is_recording {
        let _ = app.emit("recording-started", ());
        if let Some(mini_win) = app.get_webview_window("mini") {
            let _ = mini_win.emit("recording-started", ());
        }
        return Ok(());
    }

    if state.is_transitioning.load(Ordering::SeqCst) {
        let _ = app.emit("recording-processing", ());
        if let Some(mini_win) = app.get_webview_window("mini") {
            let _ = mini_win.emit("recording-processing", ());
        }
    }
    Ok(())
}

async fn cancel_recording_logic(
    app: tauri::AppHandle,
    state: &Arc<AppState>,
) -> Result<(), String> {
    unregister_esc_for_recording(&app);
    stop_mini_follow(state);

    restore_recording_volume();

    {
        let recorder = state.recorder.lock().await;
        if recorder.is_recording() {
            recorder.stop_and_discard().map_err(|e| e.to_string())?;
        } else {
            return Ok(());
        }
    }

    if let Ok(mut level_guard) = state.audio_level.try_lock() {
        *level_guard = 0.0;
    }
    if let Ok(mut target_guard) = state.recording_target_hwnd.try_lock() {
        *target_guard = None;
    }

    let _ = app.emit("recording-cancelled", ());
    if let Some(mini_win) = app.get_webview_window("mini") {
        let _ = mini_win.emit("recording-cancelled", ());
    }
    let _ = app.emit("recording-idle", ());
    if let Some(mini_win) = app.get_webview_window("mini") {
        let _ = mini_win.emit("recording-idle", ());
    }

    Ok(())
}

/// Paste clipboard content into the currently focused window
#[tauri::command]
async fn paste_clipboard(
    state: tauri::State<'_, Arc<AppState>>,
    text: Option<String>,
    method: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
            KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, VK_CONTROL, VK_V,
        };

        let restore_focus = state.restore_focus_after_shortcut.load(Ordering::SeqCst);
        println!(
            "[paste_clipboard] restore_focus_after_shortcut: {}",
            restore_focus
        );

        if restore_focus {
            // Follow current foreground window each time when restore_focus is enabled.
            // First try to use the specific window captured at the start of recording
            let stored_target = {
                let guard = state.recording_target_hwnd.lock().await;
                *guard
            };

            if let Some(target) = stored_target {
                let current = get_foreground_window_raw();
                if current != Some(target) {
                    println!("[paste_clipboard] Restoring stored target HWND: {}", target);
                    restore_foreground_window_raw(target);
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                } else {
                    println!(
                        "[paste_clipboard] Target {} is already foreground, skipping restore",
                        target
                    );
                }
            } else {
                // Fallback: Follow current foreground window - no need to restore if we just got it
                let target_hwnd_raw = get_foreground_window_raw();
                println!(
                    "[paste_clipboard] No stored target, sending to current foreground: {:?}",
                    target_hwnd_raw
                );
            }
        } else {
            println!("[paste_clipboard] Focus restore disabled; send input to current foreground");
        }

        let input_method = method.as_deref().unwrap_or("inject");
        println!("[paste_clipboard] input_method: {}", input_method);

        let send_ctrl_v = || -> Result<(), String> {
            unsafe {
                let inputs = [
                    INPUT {
                        r#type: INPUT_KEYBOARD,
                        Anonymous: INPUT_0 {
                            ki: KEYBDINPUT {
                                wVk: VK_CONTROL,
                                wScan: 0,
                                dwFlags: KEYBD_EVENT_FLAGS(0),
                                time: 0,
                                dwExtraInfo: 0,
                            },
                        },
                    },
                    INPUT {
                        r#type: INPUT_KEYBOARD,
                        Anonymous: INPUT_0 {
                            ki: KEYBDINPUT {
                                wVk: VK_V,
                                wScan: 0,
                                dwFlags: KEYBD_EVENT_FLAGS(0),
                                time: 0,
                                dwExtraInfo: 0,
                            },
                        },
                    },
                    INPUT {
                        r#type: INPUT_KEYBOARD,
                        Anonymous: INPUT_0 {
                            ki: KEYBDINPUT {
                                wVk: VK_V,
                                wScan: 0,
                                dwFlags: KEYEVENTF_KEYUP,
                                time: 0,
                                dwExtraInfo: 0,
                            },
                        },
                    },
                    INPUT {
                        r#type: INPUT_KEYBOARD,
                        Anonymous: INPUT_0 {
                            ki: KEYBDINPUT {
                                wVk: VK_CONTROL,
                                wScan: 0,
                                dwFlags: KEYEVENTF_KEYUP,
                                time: 0,
                                dwExtraInfo: 0,
                            },
                        },
                    },
                ];

                let sent = SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
                if sent == 0 {
                    return Err("Failed to send paste input".to_string());
                }
            }
            Ok(())
        };

        let send_unicode_text = |text: String| -> Result<(), String> {
            let normalized = text.replace("\r\n", "\n").replace('\n', "\r");
            let utf16: Vec<u16> = normalized.encode_utf16().collect();
            if utf16.is_empty() {
                return Ok(());
            }

            let mut inputs = Vec::with_capacity(utf16.len() * 2);
            for code in utf16 {
                inputs.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: windows::Win32::UI::Input::KeyboardAndMouse::VIRTUAL_KEY(0),
                            wScan: code,
                            dwFlags: KEYEVENTF_UNICODE,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                });
                inputs.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: windows::Win32::UI::Input::KeyboardAndMouse::VIRTUAL_KEY(0),
                            wScan: code,
                            dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                });
            }

            let mut sent_total = 0;
            let input_size = std::mem::size_of::<INPUT>() as i32;

            // Send inputs character by character (Atomic Down+Up per char)
            // This prevents "drops" (by pacing) and "duplicates" (by zero hold time)
            const PAIR: usize = 2; // Down + Up
            for chunk in inputs.chunks(PAIR) {
                unsafe {
                    let sent = SendInput(chunk, input_size) as usize;
                    sent_total += sent;
                    if sent == 0 {
                        return Err("Failed to send text input".to_string());
                    }
                }

                // Pacing delay between characters to simulate typing
                // and prevent event buffer overflow in apps like WeChat
                std::thread::sleep(std::time::Duration::from_millis(8));
            }
            if sent_total == 0 {
                return Err("Failed to send text input".to_string());
            }
            Ok(())
        };

        match input_method {
            "paste" => {
                send_ctrl_v()?;
                // Add delay to ensure paste operation completes
                tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                return Ok(());
            }
            "paste_then_inject" => {
                if send_ctrl_v().is_ok() {
                    tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                    return Ok(());
                }
                let text = text.ok_or_else(|| "Text is required for auto input".to_string())?;
                send_unicode_text(text)?;
                tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                return Ok(());
            }
            _ => {}
        }

        let text = text.ok_or_else(|| "Text is required for auto input".to_string())?;
        send_unicode_text(text)?;
        // Add delay to ensure input operation completes
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;

        // Do not clear target_hwnd here. It should persist for the duration of the recording session
        // so that multiple injections (streaming) or subsequent pastes work correctly.
        // It will be overwritten by the next start_recording call.

        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        #[cfg(target_os = "macos")]
        {
            if !ensure_macos_accessibility_with_prompt() {
                return Err(
                    "macOS auto input blocked: please enable Accessibility for Whisper Secretary in System Settings > Privacy & Security > Accessibility, then retry."
                        .to_string(),
                );
            }

            let target_app = {
                let guard = state.mac_target_app.lock().await;
                guard.clone()
            };
            let input_method = method.as_deref().unwrap_or("inject");
            println!("[paste_clipboard] macOS input_method: {}", input_method);

            if let Some((bundle_id, app_name)) = target_app {
                if app_name != "whisper-secretary" && app_name != "Whisper Secretary" {
                    let _ = activate_macos_app(&bundle_id, &app_name);
                    std::thread::sleep(std::time::Duration::from_millis(80));
                }
            }

            let run_paste = || -> Result<(), String> {
                if macos_send_cmd_v().is_ok() {
                    Ok(())
                } else {
                    let output = std::process::Command::new("osascript")
                        .arg("-e")
                        .arg(r#"tell application "System Events" to keystroke "v" using command down"#)
                        .output()
                        .map_err(|e| format!("Failed to execute osascript: {}", e))?;
                    if output.status.success() {
                        Ok(())
                    } else {
                        let stderr = String::from_utf8_lossy(&output.stderr);
                        if stderr.contains("1002") {
                            return Err("macOS auto input blocked (Accessibility permission required for Codex/Terminal and whisper-secretary)".to_string());
                        }
                        Err(
                            "macOS auto input failed (Accessibility/Automation permission may be required)"
                                .to_string(),
                        )
                    }
                }
            };

            let run_inject = |content: &str| -> Result<(), String> {
                if content.is_empty() {
                    return Ok(());
                }
                if macos_send_text(content).is_ok() {
                    Ok(())
                } else {
                    // Keep script robust by passing text as argv instead of inlining into AppleScript.
                    let output = std::process::Command::new("osascript")
                        .arg("-e")
                        .arg(
                            r#"on run argv
set t to item 1 of argv
tell application "System Events" to keystroke t
end run"#,
                        )
                        .arg(content)
                        .output()
                        .map_err(|e| format!("Failed to execute osascript: {}", e))?;
                    if output.status.success() {
                        Ok(())
                    } else {
                        let stderr = String::from_utf8_lossy(&output.stderr);
                        if stderr.contains("1002") {
                            return Err("macOS auto input blocked (Accessibility permission required for Codex/Terminal and whisper-secretary)".to_string());
                        }
                        Err(
                            "macOS auto input failed (Accessibility/Automation permission may be required)"
                                .to_string(),
                        )
                    }
                }
            };

            let result = match input_method {
                "paste" => run_paste(),
                "paste_then_inject" => {
                    if run_paste().is_ok() {
                        Ok(())
                    } else {
                        let content = text
                            .as_deref()
                            .ok_or_else(|| "Text is required for inject".to_string())?;
                        run_inject(content)
                    }
                }
                _ => {
                    let content = text
                        .as_deref()
                        .ok_or_else(|| "Text is required for inject".to_string())?;
                    run_inject(content)
                }
            };

            // Add delay to ensure input operation completes before returning
            tokio::time::sleep(std::time::Duration::from_millis(80)).await;

            result
        }

        #[cfg(not(target_os = "macos"))]
        {
            let _ = (&state, &text, &method);
            println!("[paste_clipboard] Unsupported platform");
            Err("Auto input is not supported on this platform".to_string())
        }
    }
}

/// Transcribe audio using OpenAI Whisper API (Rust HTTP for performance)
#[tauri::command]
async fn transcribe_openai(
    audio_base64: String,
    api_key: String,
    base_url: Option<String>,
    model: Option<String>,
    language: Option<String>,
    _state: tauri::State<'_, Arc<AppState>>,
) -> Result<String, String> {
    use base64::Engine;
    use reqwest::multipart::{Form, Part};

    // Decode base64 to bytes
    let audio_data = base64::engine::general_purpose::STANDARD
        .decode(&audio_base64)
        .map_err(|e| format!("Failed to decode base64: {}", e))?;

    println!(
        "[OpenAI] Transcribing audio, size: {} bytes",
        audio_data.len()
    );

    // API reference: https://platform.openai.com/docs/guides/speech-to-text
    let base_url = base_url.unwrap_or_else(|| "https://api.openai.com/v1".to_string());
    let base_url = base_url.trim_end_matches('/');
    let model = model.unwrap_or_else(|| "whisper-1".to_string());
    let url = format!("{}/audio/transcriptions", base_url);

    println!("[OpenAI] URL: {}", url);
    println!("[OpenAI] Model: {}", model);

    // Build multipart form
    let file_part = Part::bytes(audio_data)
        .file_name("audio.wav")
        .mime_str("audio/wav")
        .map_err(|e| e.to_string())?;

    let mut form = Form::new().part("file", file_part).text("model", model);

    if let Some(lang) = language {
        form = form.text("language", lang);
    }

    // Send request
    let client = build_http_client(120)?;
    let mut request = client.post(&url).multipart(form);
    let key = api_key.trim();
    if !key.is_empty() && key != "EMPTY" {
        request = request.bearer_auth(key);
    }
    let response = request
        .send()
        .await
        .map_err(|e| format!("Request failed: {}", e))?;

    if !response.status().is_success() {
        let status = response.status();
        let error_text = bounded_response_text(response).await;
        eprintln!("[OpenAI] Request failed with HTTP {status}");
        return Err(format!("HTTP {}: {}", status, error_text));
    }

    #[derive(serde::Deserialize)]
    struct WhisperResponse {
        text: String,
    }

    let whisper_response: WhisperResponse = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse response: {}", e))?;

    println!(
        "[OpenAI] Success, text length: {}",
        whisper_response.text.len()
    );

    Ok(whisper_response.text)
}

/// Test reachability of a local OpenAI-compatible endpoint by hitting {base_url}/models.
/// Used by the Settings "Local Models" tab to give quick feedback before recording.
#[tauri::command]
async fn test_local_connection(base_url: String, api_key: String) -> Result<String, String> {
    let base_url = base_url.trim().trim_end_matches('/');
    if base_url.is_empty() {
        return Err("Base URL is empty".to_string());
    }
    let url = format!("{}/models", base_url);

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {}", e))?;

    let mut req = client.get(&url);
    let key = api_key.trim();
    if !key.is_empty() && key != "EMPTY" {
        req = req.bearer_auth(key);
    }

    match req.send().await {
        Ok(resp) => {
            let status = resp.status();
            if status.is_success() || status.as_u16() == 401 || status.as_u16() == 403 {
                // 401/403 means the server is reachable but needs auth — still "reachable"
                if status.is_success() {
                    Ok(format!("{} (200 OK)", url))
                } else {
                    Ok(format!(
                        "{} ({} — reachable, may need API key)",
                        url,
                        status.as_u16()
                    ))
                }
            } else {
                Err(format!("{} responded {}", url, status.as_u16()))
            }
        }
        Err(e) => {
            if e.is_connect() {
                Err(format!(
                    "Cannot connect to {} — is the service running?",
                    url
                ))
            } else if e.is_timeout() {
                Err(format!("Timeout connecting to {} (3s)", url))
            } else {
                Err(format!("Request failed: {}", e))
            }
        }
    }
}

/// Transcribe audio using OpenAI Chat Completion API with Audio Input (e.g. Qwen3-ASR)
#[tauri::command]
async fn transcribe_openai_chat(
    audio_base64: String,
    api_key: String,
    base_url: Option<String>,
    model: Option<String>,
    language: Option<String>,
    _state: tauri::State<'_, Arc<AppState>>,
) -> Result<String, String> {
    use serde_json::json;

    let base_url = base_url.unwrap_or_else(|| "https://api.openai.com/v1".to_string());
    // Strip trailing slash if present
    let base_url = base_url.trim_end_matches('/');

    // For standard OpenAI-compatible chat endpoints, we append /chat/completions
    let url = format!("{}/chat/completions", base_url);
    let model = model.unwrap_or_else(|| "qwen3-asr-flash".to_string());

    println!("[OpenAI-Chat] Transcribing with model: {}", model);

    // Check if audio_base64 is an OSS URL or actual base64 data
    let is_oss_url = audio_base64.starts_with("oss://");

    // Build input_audio object based on input type
    let input_audio = if is_oss_url {
        json!({ "data": audio_base64 })
    } else {
        json!({ "data": audio_base64, "format": "wav" })
    };

    // DashScope Qwen3-ASR OpenAI-compatible reference:
    // https://help.aliyun.com/zh/model-studio/non-realtime-speech-recognition-user-guide
    let mut asr_options = serde_json::Map::new();
    asr_options.insert("enable_itn".to_string(), json!(false));
    if let Some(lang) = language.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        asr_options.insert("language".to_string(), json!(lang));
    }

    let body_json = json!({
        "model": model,
        "messages": [
            {
                "role": "user",
                "content": [
                    {
                        "type": "input_audio",
                        "input_audio": input_audio
                    }
                ]
            }
        ],
        "stream": false,
        "asr_options": asr_options
    });

    println!(
        "[OpenAI-Chat] Request prepared (model: {}, oss_url: {})",
        model, is_oss_url
    );

    let client = build_http_client(180)?;
    let mut request = client.post(&url);
    let key = api_key.trim();
    if !key.is_empty() && key != "EMPTY" {
        request = request.bearer_auth(key);
    }

    // Add special header for OSS URLs (Aliyun DashScope)
    if is_oss_url && url.contains("dashscope") {
        request = request.header("X-DashScope-OssResourceResolve", "enable");
        println!("[OpenAI-Chat] Added X-DashScope-OssResourceResolve header for OSS URL");
    }

    let response = request
        .json(&body_json)
        .send()
        .await
        .map_err(|e| format!("Request failed: {}", e))?;

    if !response.status().is_success() {
        let status = response.status();
        let error_text = bounded_response_text(response).await;
        eprintln!("[OpenAI-Chat] Request failed with HTTP {status}");
        return Err(format!("HTTP {}: {}", status, error_text));
    }

    let response_json: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Parse error: {}", e))?;

    // Check choices[0].message.content (standard text response)
    if let Some(content) = response_json["choices"][0]["message"]["content"].as_str() {
        println!("[OpenAI-Chat] Response text length: {}", content.len());
        return Ok(content.to_string());
    }

    Err("Unexpected response format from transcription provider".to_string())
}

/// Get recording status
#[tauri::command]
async fn get_recording_status(state: tauri::State<'_, Arc<AppState>>) -> Result<bool, String> {
    let recorder = state.recorder.lock().await;
    Ok(recorder.is_recording())
}

/// Get processing/finalizing status
#[tauri::command]
fn get_processing_status(state: tauri::State<'_, Arc<AppState>>) -> Result<bool, String> {
    Ok(state.is_transitioning.load(Ordering::SeqCst))
}

/// Get recording duration in seconds
#[tauri::command]
async fn get_recording_duration(state: tauri::State<'_, Arc<AppState>>) -> Result<f64, String> {
    let recorder = state.recorder.lock().await;
    Ok(recorder.duration())
}

/// List available input devices
#[tauri::command]
#[allow(deprecated)]
async fn list_input_devices() -> Result<Vec<serde_json::Value>, String> {
    use cpal::traits::{DeviceTrait, HostTrait};

    // Initialize cpal
    let host = cpal::default_host();
    let input_devices = host.input_devices().map_err(|e| e.to_string())?;

    // On Windows, fetch detailed info map
    #[cfg(target_os = "windows")]
    let win_devices = windows_audio::utils::enumerate_input_devices().ok();

    let default_in = host.default_input_device().and_then(|d| d.name().ok());

    let mut seen_names = std::collections::HashSet::new();
    let mut unique_devices = Vec::new();

    for d in input_devices {
        if let Ok(name) = d.name() {
            let is_default = default_in.as_deref() == Some(&name);

            // Determine display name
            #[cfg(target_os = "windows")]
            let mut display_name = name.clone();
            #[cfg(not(target_os = "windows"))]
            let display_name = name.clone();

            #[cfg(target_os = "windows")]
            if let Some(list) = &win_devices {
                // User reports `cpal` returns simplified names like "耳机"
                // Windows detailed list has "耳机 (WH-1000XM3)"

                // Try to find a match in the detailed list
                // Priority 1: Exact FriendlyName
                // Priority 2: Exact Description (sometimes cpal uses description)
                // Priority 3: Partial match (cpal name is substring of friendly name) - e.g. "耳机" inside "耳机 (WH-1000XM3)"

                let matched = list
                    .iter()
                    .find(|info| info.friendly_name == name)
                    .or_else(|| list.iter().find(|info| info.description == name))
                    .or_else(|| list.iter().find(|info| info.friendly_name.contains(&name)));

                if let Some(info) = matched {
                    display_name = info.friendly_name.clone();
                }
            }

            // Deduplicate based on display_name
            if !seen_names.contains(&display_name) {
                seen_names.insert(display_name.clone());
                unique_devices.push(serde_json::json!({
                    "name": name,          // ID for cpal (must match what cpal expects for input)
                    "displayName": display_name, // For UI
                    "isDefault": is_default,
                }));
            }
        }
    }

    println!(
        "[Devices] Found {} unique input devices",
        unique_devices.len()
    );
    Ok(unique_devices)
}

/// Get the current input device name (preferred if set, otherwise system default)
#[tauri::command]
async fn get_current_input_device(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<String, String> {
    let recorder = state.recorder.lock().await;
    recorder
        .current_device_name()
        .ok_or_else(|| "No input device available".to_string())
}

fn finalize_processing(app: &tauri::AppHandle, state: &Arc<AppState>) {
    state.is_transitioning.store(false, Ordering::SeqCst);
    state.pending_shortcut_stop.store(false, Ordering::SeqCst);
    stop_mini_follow(state);
    #[cfg(target_os = "macos")]
    if let Ok(mut app_guard) = state.mac_target_app.try_lock() {
        *app_guard = None;
    }
    println!("[Rust] Transition lock released");
    // Don't clear target_hwnd here - it will be cleared after paste_clipboard uses it
    // if let Ok(mut target_guard) = state.recording_target_hwnd.try_lock() {
    //     *target_guard = None;
    // }
    println!("[Rust] Keeping target_hwnd for paste_clipboard to use");
    let _ = app.emit("recording-idle", ());
    if let Some(mini_win) = app.get_webview_window("mini") {
        let _ = mini_win.emit("recording-idle", ());
    }
}

/// Force-cancel the current processing/transcription cycle.
/// Called when the user hits Escape while stuck in the green "processing"
/// animation (e.g. upstream API hung). Releases the transition lock, hides the
/// mini window, and emits recording-idle so the UI exits the stuck state.
#[tauri::command]
async fn force_cancel(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<(), String> {
    println!("[Rust] force_cancel: releasing transition lock and hiding mini window");
    // Best-effort: stop & discard any active recording first so the recorder is released.
    {
        let recorder = state.recorder.lock().await;
        let _ = recorder.stop_and_discard();
    }
    finalize_processing(&app, state.inner());
    if let Some(mini_win) = app.get_webview_window("mini") {
        #[cfg(target_os = "windows")]
        {
            if let Ok(hwnd) = mini_win.hwnd() {
                unsafe {
                    let _ = ShowWindow(hwnd, SW_HIDE);
                }
            }
        }
        let _ = mini_win.hide();
    }
    Ok(())
}

/// Enable or disable shortcut-capture mode (Esc cancels capture in UI)
#[tauri::command]
fn set_shortcut_capture_mode(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    enabled: bool,
) -> Result<(), String> {
    use tauri_plugin_global_shortcut::{
        Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState,
    };

    state.shortcut_capture_mode.store(enabled, Ordering::SeqCst);

    let esc_shortcut = Shortcut::new(Some(Modifiers::empty()), Code::Escape);
    if enabled {
        let _ = app
            .global_shortcut()
            .on_shortcut(esc_shortcut, move |app, _shortcut, event| {
                if event.state() == ShortcutState::Pressed {
                    let _ = app.emit("shortcut-capture-cancel", ());
                    if let Some(main_win) = app.get_webview_window("main") {
                        let _ = main_win.emit("shortcut-capture-cancel", ());
                    }
                    if let Some(mini_win) = app.get_webview_window("mini") {
                        let _ = mini_win.emit("shortcut-capture-cancel", ());
                    }
                }
            });
    } else {
        let _ = app.global_shortcut().unregister(esc_shortcut);
    }

    Ok(())
}

/// Finalize processing (idle + hide) after transcription completes/fails
#[tauri::command]
fn finish_processing(app: tauri::AppHandle, state: tauri::State<'_, Arc<AppState>>) {
    finalize_processing(&app, state.inner());
}

/// Set the preferred input device by name
#[tauri::command]
async fn set_input_device(
    state: tauri::State<'_, Arc<AppState>>,
    device_name: String,
) -> Result<(), String> {
    let mut recorder = state.recorder.lock().await;
    recorder.set_device_name(Some(device_name.clone()));
    println!("[Recording] Set preferred device: {}", device_name);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app_state = Arc::new(AppState::new());

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // When a second instance is launched, show and focus the existing window
            println!("[SingleInstance] Second instance detected, activating existing window");
            show_main_window(app);
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(
            PluginBuilder::<_, ()>::new("macos-reopen-handler")
                .on_event(|_app, _event| {
                    #[cfg(target_os = "macos")]
                    if matches!(_event, tauri::RunEvent::Reopen { .. }) {
                        // Clicking the Dock icon should re-show the hidden main window.
                        show_main_window(_app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            #[cfg(desktop)]
            crate::tray::create_tray(app.handle())?;

            // 1. Prevent Main window from being destroyed on close
            if let Some(main_win) = app.get_webview_window("main") {
                let main_win_clone = main_win.clone();
                main_win.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = main_win_clone.hide();
                    }
                });
            }

            // 2. Make Mini window visible on all workspaces (Spaces) on macOS
            #[cfg(target_os = "macos")]
            if let Some(mini_win) = app.get_webview_window("mini") {
                let _ = mini_win.set_visible_on_all_workspaces(true);
            }

            Ok(())
        })
        .manage(app_state)
        .invoke_handler(tauri::generate_handler![
            start_recording,
            stop_recording,
            cancel_recording,
            force_cancel,
            get_recording_status,
            get_processing_status,
            get_recording_duration,
            get_audio_level,
            request_stop,
            save_audio_to_history,
            delete_audio_file,
            transcribe_openai,
            transcribe_openai_chat,
            test_local_connection,
            list_input_devices,
            get_current_input_device,
            finish_processing,
            mini_ready,
            set_input_device,
            check_auto_input_permission,
            hide_mini_window,
            paste_clipboard,
            update_global_shortcut,
            set_shortcut_capture_mode,
            notify_processing,
            commands::doubao::doubao_nostream_transcribe,
            commands::doubao::doubao_realtime_connect,
            commands::doubao::doubao_realtime_stop,
            commands::aliyun::aliyun_realtime_connect,
            commands::aliyun::aliyun_realtime_stop,
            commands::aliyun::aliyun_file_transcribe_ws,
            commands::aliyun::aliyun_upload_audio,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
