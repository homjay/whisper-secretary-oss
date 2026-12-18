#[cfg(target_os = "windows")]
pub mod utils {
    // use std::collections::HashMap;
    // Removed unused Interface, PCWSTR
    // use windows::core::{Interface, PCWSTR};
    use std::sync::Mutex;
    use windows::core::GUID;
    use windows::Win32::Foundation::PROPERTYKEY;
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{
        eCapture, eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ,
    };
    use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;

    // Define PROPERTYKEYs manually if not found in windows-rs easily or simpler to copy
    // PKEY_Device_FriendlyName: {a45c254e-df1c-4efd-8020-67d146a850e0}, 14
    const PKEY_DEVICE_FRIENDLY_NAME: PROPERTYKEY = PROPERTYKEY {
        fmtid: windows::core::GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0),
        pid: 14,
    };

    // PKEY_Device_DeviceDesc: {a45c254e-df1c-4efd-8020-67d146a850e0}, 2
    const PKEY_DEVICE_DEVICE_DESC: PROPERTYKEY = PROPERTYKEY {
        fmtid: windows::core::GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0),
        pid: 2,
    };

    #[allow(dead_code)]
    pub struct DeviceInfo {
        pub id: String,
        pub friendly_name: String,
        pub description: String,
    }

    pub fn enumerate_input_devices() -> Result<Vec<DeviceInfo>, String> {
        let mut devices = Vec::new();

        unsafe {
            // Ensure COM is initialized
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);

            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|e| format!("Failed to create MMDeviceEnumerator: {}", e))?;

            let collection = enumerator
                .EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE)
                .map_err(|e| format!("Failed to enum endpoints: {}", e))?;

            let count = collection
                .GetCount()
                .map_err(|e| format!("Failed to get count: {}", e))?;

            for i in 0..count {
                if let Ok(device) = collection.Item(i) {
                    if let Ok(id) = device.GetId() {
                        let id_str = id.to_string().unwrap_or_default();

                        // Get Properties
                        if let Ok(props) = device.OpenPropertyStore(STGM_READ) {
                            let friendly_name =
                                get_property_value(&props, &PKEY_DEVICE_FRIENDLY_NAME)
                                    .unwrap_or_else(|| "Unknown".to_string());

                            let desc = get_property_value(&props, &PKEY_DEVICE_DEVICE_DESC)
                                .unwrap_or_default();

                            devices.push(DeviceInfo {
                                id: id_str,
                                friendly_name,
                                description: desc,
                            });
                        }
                    }
                }
            }

            // CoUninitialize(); // Better let OS handle cleanup or use RAII if strictly needed, but in Rust main thread usually fine.
        }

        Ok(devices)
    }

    unsafe fn get_property_value(props: &IPropertyStore, key: &PROPERTYKEY) -> Option<String> {
        if let Ok(prop_var) = props.GetValue(key) {
            // PropVariantToStringAlloc is not easily available, let's try direct conversion if it's VT_LPWSTR
            // windows-rs PROPVARIANT handling is tricky.
            // Simplified approach: convert to string via Display if possible or specialized helper

            // Actually, windows crate PropVariant has helper methods
            // prop_var.to_string() might not work directly.
            // Let's use basic check depending on type

            // For simplicity in this script, let's try assuming it works or returning None if complex.
            // But Wait, PROPVARIANT in windows 0.52 is a struct.
            // We need Win32::System::Com::StructuredStorage::PropVariantToStringAlloc? NO, that's a function.

            // Using `PropVariantToString` from Shlwapi or PropVariantChangeType?
            // Let's manually access the union if VT_LPWSTR (31)

            if prop_var.Anonymous.Anonymous.vt == windows::Win32::System::Variant::VT_LPWSTR {
                let pwsz_val = prop_var.Anonymous.Anonymous.Anonymous.pwszVal;
                if !pwsz_val.is_null() {
                    return Some(pwsz_val.to_string().unwrap_or_default());
                }
            }
        }
        None
    }

    #[derive(Clone, Copy)]
    struct OutputVolumeState {
        level: f32,
        muted: bool,
    }

    // Store both fields so a recording never changes the user's original mute state.
    static ORIGINAL_VOLUME: Mutex<Option<OutputVolumeState>> = Mutex::new(None);

    fn output_endpoint() -> Result<IAudioEndpointVolume, String> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|e| format!("Failed to create MMDeviceEnumerator: {e}"))?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .map_err(|e| format!("Failed to get default output device: {e}"))?;
            device
                .Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None)
                .map_err(|e| format!("Failed to activate output volume endpoint: {e}"))
        }
    }

    /// Get the current system output volume level (0.0 to 1.0)
    pub fn get_system_volume() -> Result<f32, String> {
        unsafe {
            output_endpoint()?
                .GetMasterVolumeLevelScalar()
                .map_err(|e| format!("Failed to get output volume: {e}"))
        }
    }

    /// Set the system output volume level (0.0 to 1.0)
    pub fn set_system_volume(level: f32) -> Result<(), String> {
        let clamped = level.clamp(0.0, 1.0);
        unsafe {
            output_endpoint()?
                .SetMasterVolumeLevelScalar(clamped, std::ptr::null::<GUID>())
                .map_err(|e| format!("Failed to set output volume: {e}"))
        }
    }

    /// Mute the system output
    pub fn mute_system() -> Result<(), String> {
        set_system_mute(true)
    }

    fn get_system_mute() -> Result<bool, String> {
        unsafe {
            output_endpoint()?
                .GetMute()
                .map(|value| value.as_bool())
                .map_err(|e| format!("Failed to get output mute state: {e}"))
        }
    }

    fn set_system_mute(muted: bool) -> Result<(), String> {
        unsafe {
            output_endpoint()?
                .SetMute(muted, std::ptr::null::<GUID>())
                .map_err(|e| format!("Failed to set output mute state: {e}"))
        }
    }

    /// Save the current volume before modifying
    pub fn save_volume() -> Result<(), String> {
        let state = OutputVolumeState {
            level: get_system_volume()?,
            muted: get_system_mute()?,
        };
        let mut saved = ORIGINAL_VOLUME
            .lock()
            .map_err(|e| format!("Failed to lock: {}", e))?;
        // Preserve the first snapshot if start is accidentally invoked twice.
        if saved.is_none() {
            *saved = Some(state);
        }
        Ok(())
    }

    /// Restore the previously saved volume
    pub fn restore_volume() -> Result<(), String> {
        let mut saved = ORIGINAL_VOLUME
            .lock()
            .map_err(|e| format!("Failed to lock: {}", e))?;
        if let Some(state) = *saved {
            set_system_volume(state.level)?;
            set_system_mute(state.muted)?;
            *saved = None;
        }
        Ok(())
    }
}
