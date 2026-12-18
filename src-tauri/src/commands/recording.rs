//! Audio recording module
//!
//! Cross-platform audio recording using cpal and hound.

use std::io::{Cursor, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread;

use base64::{engine::general_purpose, Engine as _};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat};
use hound::{WavSpec, WavWriter};
use std::fs;
use std::fs::OpenOptions;
use std::path::{Path, PathBuf};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use uuid::Uuid;

use crate::AppState;
use thiserror::Error;

const VISUAL_LEVEL_GAIN: f32 = 1.2;
const MAX_RECORDING_BUFFER_BYTES: usize = 256 * 1024 * 1024;
const MAX_RECORDING_BUFFER_SAMPLES: usize = MAX_RECORDING_BUFFER_BYTES / std::mem::size_of::<f32>();
const HISTORY_DIR_NAME: &str = "history";
static HISTORY_FILE_LOCK: Mutex<()> = Mutex::new(());

fn accepted_recording_sample_count(current: usize, incoming: usize) -> usize {
    incoming.min(MAX_RECORDING_BUFFER_SAMPLES.saturating_sub(current))
}

fn history_file_path(history_dir: &Path, id: &str) -> Result<PathBuf, String> {
    let id = Uuid::parse_str(id).map_err(|_| "Invalid history entry ID".to_string())?;
    Ok(history_dir.join(format!("{id}.wav")))
}

fn history_file_for_delete(
    history_dir: &Path,
    requested_path: &Path,
) -> Result<Option<PathBuf>, String> {
    if !requested_path.exists() {
        return Ok(None);
    }

    let canonical_history = fs::canonicalize(history_dir)
        .map_err(|e| format!("Failed to resolve history directory: {e}"))?;
    let metadata = fs::symlink_metadata(requested_path)
        .map_err(|e| format!("Failed to inspect history audio: {e}"))?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err("History audio path must be a regular file".to_string());
    }

    let canonical_file = fs::canonicalize(requested_path)
        .map_err(|e| format!("Failed to resolve history audio: {e}"))?;
    let is_direct_child = canonical_file.parent() == Some(canonical_history.as_path());
    let is_wav = canonical_file
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("wav"));
    let has_uuid_stem = canonical_file
        .file_stem()
        .and_then(|stem| stem.to_str())
        .is_some_and(|stem| Uuid::parse_str(stem).is_ok());

    if !is_direct_child || !is_wav || !has_uuid_stem {
        return Err("Refusing to delete an unmanaged history file".to_string());
    }

    Ok(Some(canonical_file))
}

fn write_history_audio(
    history_dir: &Path,
    id: &str,
    audio_bytes: &[u8],
) -> Result<PathBuf, String> {
    let _guard = HISTORY_FILE_LOCK
        .lock()
        .map_err(|_| "History file lock is unavailable".to_string())?;
    fs::create_dir_all(history_dir).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(history_dir, fs::Permissions::from_mode(0o700))
            .map_err(|e| e.to_string())?;
    }

    let file_path = history_file_path(history_dir, id)?;
    if file_path.exists() {
        return Err("History audio already exists".to_string());
    }

    let temporary_path = history_dir.join(format!(".history-{}-{}.tmp", id, Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }

    let write_result = (|| -> Result<(), String> {
        let mut temporary_file = options.open(&temporary_path).map_err(|e| e.to_string())?;
        temporary_file
            .write_all(audio_bytes)
            .map_err(|e| e.to_string())?;
        temporary_file.sync_all().map_err(|e| e.to_string())?;
        if file_path.exists() {
            return Err("History audio already exists".to_string());
        }
        fs::rename(&temporary_path, &file_path).map_err(|e| e.to_string())?;
        Ok(())
    })();

    if let Err(error) = write_result {
        let _ = fs::remove_file(&temporary_path);
        return Err(error);
    }

    Ok(file_path)
}

fn visual_threshold_to_raw_amplitude(threshold: f32) -> f32 {
    let visual_threshold = threshold.clamp(0.0, 1.0);
    (visual_threshold / VISUAL_LEVEL_GAIN)
        .powi(2)
        .clamp(0.0, 1.0)
}

/// Errors that can occur during recording
#[derive(Error, Debug)]
pub enum RecordingError {
    #[error("No input device available")]
    NoInputDevice,

    #[error("Failed to get default input config: {0}")]
    ConfigError(String),

    #[error("Failed to build input stream: {0}")]
    StreamError(String),

    #[error("Recording is not active")]
    NotRecording,

    #[error("Recording is already active")]
    AlreadyRecording,

    #[error("Failed to encode audio: {0}")]
    EncodingError(String),

    #[error("没有音频")]
    NoAudio,

    #[error("录音时间太短")]
    TooShort,

    #[error("录音无内容")]
    Silent,
}

/// Audio recorder state
pub struct AudioRecorder {
    is_recording: Arc<AtomicBool>,
    audio_buffer: Arc<Mutex<Vec<f32>>>,
    sample_rate: Arc<Mutex<u32>>,
    channels: Arc<Mutex<u16>>,
    stream: Arc<Mutex<Option<cpal::Stream>>>,
    preferred_device: Option<String>,
}

#[derive(Clone, Copy)]
struct WavValidation {
    skip_short: bool,
    min_duration: f64,
    skip_silent: bool,
    silence_threshold: f32,
}

impl AudioRecorder {
    /// Create a new audio recorder
    pub fn new() -> Self {
        Self {
            is_recording: Arc::new(AtomicBool::new(false)),
            audio_buffer: Arc::new(Mutex::new(Vec::new())),
            sample_rate: Arc::new(Mutex::new(44100)),
            channels: Arc::new(Mutex::new(1)),
            stream: Arc::new(Mutex::new(None)),
            preferred_device: None,
        }
    }

    /// Set the preferred input device name
    pub fn set_device_name(&mut self, name: Option<String>) {
        self.preferred_device = name;
    }

    /// Get the preferred input device name (if set)
    pub fn preferred_device_name(&self) -> Option<String> {
        self.preferred_device.clone()
    }

    /// Resolve the current input device name (preferred if set, otherwise system default)
    #[allow(deprecated)]
    pub fn current_device_name(&self) -> Option<String> {
        if let Some(name) = &self.preferred_device {
            return Some(name.clone());
        }
        let host = cpal::default_host();
        host.default_input_device().and_then(|d| d.name().ok())
    }

    /// Check if recording is active
    pub fn is_recording(&self) -> bool {
        self.is_recording.load(Ordering::SeqCst)
    }

    /// Start recording audio
    pub fn start<R: Runtime>(&self, app_handle: AppHandle<R>) -> Result<(), RecordingError> {
        if self.is_recording.load(Ordering::SeqCst) {
            return Err(RecordingError::AlreadyRecording);
        }

        // Clear the buffer
        self.audio_buffer.lock().unwrap().clear();

        // Get the default host and input device
        let host = cpal::default_host();

        // Find preferred device or use default
        #[allow(deprecated)]
        let device = if let Some(ref preferred_name) = self.preferred_device {
            // Try to find the device by name
            host.input_devices()
                .map_err(|e| RecordingError::ConfigError(e.to_string()))?
                .find(|d| d.name().map(|n| n == *preferred_name).unwrap_or(false))
                .or_else(|| {
                    println!(
                        "[Recording] Preferred device '{}' not found, using default",
                        preferred_name
                    );
                    host.default_input_device()
                })
                .ok_or(RecordingError::NoInputDevice)?
        } else {
            host.default_input_device()
                .ok_or(RecordingError::NoInputDevice)?
        };

        // Log device info
        #[allow(deprecated)]
        let device_name = device.name().unwrap_or_else(|_| "Unknown".to_string());
        println!("[Recording] Using input device: {}", device_name);

        // Get the default input config
        let config = device
            .default_input_config()
            .map_err(|e| RecordingError::ConfigError(e.to_string()))?;

        let sr: u32 = config.sample_rate();
        println!(
            "[Recording] Config: {}Hz, {} channels, format: {:?}",
            sr,
            config.channels(),
            config.sample_format()
        );

        // Store sample rate and channels
        let sample_rate_val: u32 = config.sample_rate();
        *self.sample_rate.lock().unwrap() = sample_rate_val;
        *self.channels.lock().unwrap() = config.channels();

        let buffer = Arc::clone(&self.audio_buffer);

        // Create a channel for audio samples
        // Audio callbacks must never allocate an unbounded backlog when the
        // processing thread is temporarily slower than the input device.
        let (sender, receiver) = sync_channel::<Vec<f32>>(32);

        // Start processing thread
        let app_handle_clone = app_handle.clone();
        let is_recording_clone = Arc::clone(&self.is_recording);
        let channels_count = config.channels();

        thread::spawn(move || {
            Self::audio_processing_loop(
                receiver,
                app_handle_clone,
                is_recording_clone,
                sample_rate_val,
                channels_count,
            );
        });

        // Build the input stream based on sample format
        let stream = match config.sample_format() {
            SampleFormat::F32 => self.build_stream::<f32, R>(
                &device,
                &config.into(),
                buffer,
                sender,
                app_handle.clone(),
            ),
            SampleFormat::I16 => self.build_stream::<i16, R>(
                &device,
                &config.into(),
                buffer,
                sender,
                app_handle.clone(),
            ),
            SampleFormat::U16 => self.build_stream::<u16, R>(
                &device,
                &config.into(),
                buffer,
                sender,
                app_handle.clone(),
            ),
            _ => {
                return Err(RecordingError::ConfigError(
                    "Unsupported sample format".to_string(),
                ))
            }
        }?;

        // Mark recording before starting the stream. Some hosts invoke the
        // input callback immediately after play(), and the processing loop
        // exits if it still sees the recorder as idle.
        self.is_recording.store(true, Ordering::SeqCst);

        if let Err(e) = stream.play() {
            self.is_recording.store(false, Ordering::SeqCst);
            return Err(RecordingError::StreamError(e.to_string()));
        }

        *self.stream.lock().unwrap() = Some(stream);

        Ok(())
    }

    /// Audio processing loop (runs in separate thread)
    fn audio_processing_loop<R: Runtime>(
        receiver: Receiver<Vec<f32>>,
        app_handle: AppHandle<R>,
        is_recording: Arc<AtomicBool>,
        sample_rate: u32,
        channels: u16,
    ) {
        let mut raw_buffer: Vec<f32> = Vec::new();
        let mut last_emit = Instant::now();
        let mut last_chunk_emit = Instant::now();
        let mut current_peak = 0.0f32;
        let chunk_target_rate = 16000u32;
        let channels_usize = channels as usize;

        let emit_chunk = |buffer: &mut Vec<f32>| {
            // Ensure we only process full frames (all channels)
            let full_frames_len = (buffer.len() / channels_usize) * channels_usize;
            if full_frames_len == 0 {
                return;
            }

            let frames_to_process: Vec<f32> = buffer.drain(0..full_frames_len).collect();

            // 1. Mono conversion
            let mono_samples: Vec<f32> = if channels_usize > 1 {
                frames_to_process
                    .chunks(channels_usize)
                    .map(|chunk| chunk.iter().sum::<f32>() / channels as f32)
                    .collect()
            } else {
                frames_to_process
            };

            // 2. Robust Resampling (Linear Interpolation)
            let resampled: Vec<f32> = if sample_rate != chunk_target_rate {
                let ratio = sample_rate as f64 / chunk_target_rate as f64;
                let new_len = (mono_samples.len() as f64 / ratio) as usize;
                let mut out = Vec::with_capacity(new_len);

                for i in 0..new_len {
                    let src_pos = i as f64 * ratio;
                    let src_idx = src_pos as usize;
                    let frac = src_pos - src_idx as f64;

                    if src_idx + 1 < mono_samples.len() {
                        let s1 = mono_samples[src_idx];
                        let s2 = mono_samples[src_idx + 1];
                        out.push(s1 + (s2 - s1) * frac as f32);
                    } else if src_idx < mono_samples.len() {
                        out.push(mono_samples[src_idx]);
                    }
                }
                out
            } else {
                mono_samples
            };

            // 3. Encode to raw i16 PCM (s16le)
            if !resampled.is_empty() {
                use base64::{engine::general_purpose, Engine as _};
                let mut pcm_data = Vec::with_capacity(resampled.len() * 2);
                for &sample in &resampled {
                    let clamped = sample.clamp(-1.0, 1.0);
                    let amplitude = (clamped * i16::MAX as f32) as i16;
                    pcm_data.extend_from_slice(&amplitude.to_le_bytes());
                }

                let b64 = general_purpose::STANDARD.encode(pcm_data);
                let _ = app_handle.emit("audio-input-chunk", b64);
            }
        };

        // Loop until channel disconnects
        while let Ok(samples) = receiver.recv() {
            raw_buffer.extend_from_slice(&samples);

            for &s in &samples {
                let abs_val = s.abs();
                if abs_val > current_peak {
                    current_peak = abs_val;
                }
            }

            // Emit Audio Chunk every ~80ms for lower latency
            if last_chunk_emit.elapsed().as_millis() >= 80 {
                emit_chunk(&mut raw_buffer);

                last_chunk_emit = Instant::now();
            }

            // Emit level every ~20ms (50fps)
            if last_emit.elapsed().as_millis() >= 20 {
                let visual_level: f32 = (current_peak.sqrt() * VISUAL_LEVEL_GAIN).min(1.0);

                if let Ok(mut level_guard) =
                    app_handle.state::<Arc<AppState>>().audio_level.try_lock()
                {
                    *level_guard = visual_level;
                }

                let _ = app_handle.emit("audio-level", visual_level);
                if let Some(mini_win) = app_handle.get_webview_window("mini") {
                    let _ = mini_win.emit("audio-level", visual_level);
                }
                last_emit = Instant::now();
                current_peak = 0.0;
            }

            if !is_recording.load(Ordering::SeqCst) {
                // Flush remaining audio before exiting to avoid missing tail chunks
                emit_chunk(&mut raw_buffer);
                break;
            }
        }

        emit_chunk(&mut raw_buffer);
    }

    /// Build an input stream for the given sample type
    fn build_stream<T, R: Runtime>(
        &self,
        device: &cpal::Device,
        config: &cpal::StreamConfig,
        buffer: Arc<Mutex<Vec<f32>>>,
        sender: SyncSender<Vec<f32>>,
        app_handle: AppHandle<R>,
    ) -> Result<cpal::Stream, RecordingError>
    where
        T: Sample + cpal::SizedSample,
        f32: FromSample<T>,
    {
        let err_fn = |err| eprintln!("Audio stream error: {}", err);

        let mut limit_emitted = false;
        device
            .build_input_stream(
                config,
                move |data: &[T], _: &_| {
                    // Minimal processing in callback
                    // Convert to f32 and buffer globally
                    // Locking buffer here is standard practice, usually fast enough
                    let mut buf = buffer.lock().unwrap();
                    let accepted = accepted_recording_sample_count(buf.len(), data.len());
                    let mut float_samples = Vec::with_capacity(accepted);

                    for sample in data.iter().take(accepted) {
                        let val_f32 = f32::from_sample(*sample);
                        buf.push(val_f32);
                        float_samples.push(val_f32);
                    }

                    if accepted < data.len() && !limit_emitted {
                        limit_emitted = true;
                        let _ = app_handle.emit("recording-limit-reached", ());
                    }

                    // Send to processing thread (non-blocking if buffer has space, but unbounded channel won't block)
                    // We clone the vector, but that's a necessary copy to cross threads safely.
                    // The vector is usually small (e.g. 10ms of audio).
                    if !float_samples.is_empty() {
                        let _ = sender.try_send(float_samples);
                    }
                },
                err_fn,
                None,
            )
            .map_err(|e| RecordingError::StreamError(e.to_string()))
    }

    /// Stop recording and return the audio data as WAV bytes
    pub fn stop(&self) -> Result<Vec<u8>, RecordingError> {
        if !self.is_recording.load(Ordering::SeqCst) {
            return Err(RecordingError::NotRecording);
        }

        // Stop recording flag
        self.is_recording.store(false, Ordering::SeqCst);

        // Drop the stream to stop the callback and drop the sender
        *self.stream.lock().unwrap() = None;

        // Get the recorded data
        let buffer = self.audio_buffer.lock().unwrap();
        let sample_rate = *self.sample_rate.lock().unwrap();
        let channels = *self.channels.lock().unwrap();

        // Encode to WAV
        self.encode_wav(
            &buffer,
            sample_rate,
            channels,
            WavValidation {
                skip_short: false,
                min_duration: 1.0,
                skip_silent: false,
                silence_threshold: 0.01,
            },
        )
    }

    /// Stop recording with validation and return the audio data as WAV bytes
    pub fn stop_with_validation(
        &self,
        skip_short: bool,
        min_duration: f64,
        skip_silent: bool,
        silence_threshold: f32,
    ) -> Result<Vec<u8>, RecordingError> {
        if !self.is_recording.load(Ordering::SeqCst) {
            return Err(RecordingError::NotRecording);
        }

        // Stop recording
        self.is_recording.store(false, Ordering::SeqCst);

        // Drop the stream
        *self.stream.lock().unwrap() = None;

        // Get the recorded data
        let buffer = self.audio_buffer.lock().unwrap();
        let sample_rate = *self.sample_rate.lock().unwrap();
        let channels = *self.channels.lock().unwrap();

        // Encode to WAV with validation
        self.encode_wav(
            &buffer,
            sample_rate,
            channels,
            WavValidation {
                skip_short,
                min_duration,
                skip_silent,
                silence_threshold,
            },
        )
    }

    /// Stop recording and discard audio data
    pub fn stop_and_discard(&self) -> Result<(), RecordingError> {
        if !self.is_recording.load(Ordering::SeqCst) {
            return Err(RecordingError::NotRecording);
        }

        // Stop recording
        self.is_recording.store(false, Ordering::SeqCst);

        // Drop the stream
        *self.stream.lock().unwrap() = None;

        // Clear buffered audio
        self.audio_buffer.lock().unwrap().clear();

        Ok(())
    }

    /// Encode audio samples to WAV format
    /// Resamples to 16kHz mono for better speech recognition compatibility
    fn encode_wav(
        &self,
        samples: &[f32],
        sample_rate: u32,
        channels: u16,
        validation: WavValidation,
    ) -> Result<Vec<u8>, RecordingError> {
        println!(
            "[Audio] Input: {} samples, {}Hz, {} channels",
            samples.len(),
            sample_rate,
            channels
        );

        // Convert to mono if stereo
        let mono_samples: Vec<f32> = if channels > 1 {
            samples
                .chunks(channels as usize)
                .map(|chunk| chunk.iter().sum::<f32>() / channels as f32)
                .collect()
        } else {
            samples.to_vec()
        };

        println!(
            "[Audio] After mono conversion: {} samples",
            mono_samples.len()
        );

        // Resample to 16kHz if necessary (simple linear interpolation)
        let target_rate = 16000u32;
        let resampled: Vec<f32> = if sample_rate != target_rate {
            let ratio = sample_rate as f64 / target_rate as f64;
            let new_len = (mono_samples.len() as f64 / ratio) as usize;
            let mut out = Vec::with_capacity(new_len);
            for i in 0..new_len {
                let src_idx = (i as f64 * ratio) as usize;
                if src_idx < mono_samples.len() {
                    out.push(mono_samples[src_idx]);
                }
            }
            out
        } else {
            mono_samples
        };

        println!(
            "[Audio] After resample to {}Hz: {} samples",
            target_rate,
            resampled.len()
        );

        // Calculate audio duration
        let duration = resampled.len() as f64 / target_rate as f64;
        println!("[Audio] Duration: {:.2}s", duration);

        // Validate duration if enabled
        if validation.skip_short && duration < validation.min_duration {
            println!(
                "[Audio] Recording too short: {:.2}s < {:.2}s (minimum)",
                duration, validation.min_duration
            );
            return Err(RecordingError::TooShort);
        }

        // Check if audio has actual content (not just silence)
        let max_amplitude = resampled.iter().map(|s| s.abs()).fold(0.0f32, f32::max);
        let silence_threshold = visual_threshold_to_raw_amplitude(validation.silence_threshold);
        println!("[Audio] Max amplitude: {:.4}", max_amplitude);

        if max_amplitude == 0.0 {
            println!("[Audio] No audio detected (max amplitude is zero).");
            return Err(RecordingError::NoAudio);
        }

        // Validate silence if enabled
        if validation.skip_silent && max_amplitude < silence_threshold {
            println!(
                "[Audio] Recording is silent: max amplitude {:.4} < raw threshold {:.4} (visual threshold {:.4})",
                max_amplitude,
                silence_threshold,
                validation.silence_threshold.clamp(0.0, 1.0)
            );
            return Err(RecordingError::Silent);
        }

        if max_amplitude < silence_threshold {
            println!(
                "[Audio] WARNING: Audio appears to be silence! raw threshold={:.4}, visual threshold={:.4}",
                silence_threshold,
                validation.silence_threshold.clamp(0.0, 1.0)
            );
        }

        let spec = WavSpec {
            channels: 1,
            sample_rate: target_rate,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };

        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = WavWriter::new(&mut cursor, spec)
                .map_err(|e| RecordingError::EncodingError(e.to_string()))?;

            for &sample in &resampled {
                // Convert f32 [-1.0, 1.0] to i16, clamp to prevent overflow
                let clamped = sample.clamp(-1.0, 1.0);
                let amplitude = (clamped * i16::MAX as f32) as i16;
                writer
                    .write_sample(amplitude)
                    .map_err(|e| RecordingError::EncodingError(e.to_string()))?;
            }

            writer
                .finalize()
                .map_err(|e| RecordingError::EncodingError(e.to_string()))?;
        }

        let wav_data = cursor.into_inner();
        println!("[Audio] WAV output: {} bytes", wav_data.len());

        Ok(wav_data)
    }

    /// Get the current recording duration in seconds
    pub fn duration(&self) -> f64 {
        let buffer_len = self.audio_buffer.lock().unwrap().len();
        let sample_rate = *self.sample_rate.lock().unwrap();
        let channels = *self.channels.lock().unwrap() as usize;

        if sample_rate == 0 || channels == 0 {
            return 0.0;
        }

        buffer_len as f64 / (sample_rate as f64 * channels as f64)
    }
}

impl Default for AudioRecorder {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::{
        accepted_recording_sample_count, history_file_for_delete, history_file_path,
        visual_threshold_to_raw_amplitude, write_history_audio, MAX_RECORDING_BUFFER_SAMPLES,
    };
    use std::fs;
    use uuid::Uuid;

    #[test]
    fn converts_visual_threshold_to_raw_amplitude() {
        let raw = visual_threshold_to_raw_amplitude(0.15);

        assert!(raw > 0.015);
        assert!(raw < 0.016);
    }

    #[test]
    fn clamps_visual_threshold_before_conversion() {
        assert_eq!(visual_threshold_to_raw_amplitude(-1.0), 0.0);
        assert!(visual_threshold_to_raw_amplitude(2.0) <= 1.0);
    }

    #[test]
    fn recording_buffer_never_accepts_more_than_the_memory_cap() {
        assert_eq!(accepted_recording_sample_count(0, 512), 512);
        assert_eq!(
            accepted_recording_sample_count(MAX_RECORDING_BUFFER_SAMPLES - 10, 512),
            10
        );
        assert_eq!(
            accepted_recording_sample_count(MAX_RECORDING_BUFFER_SAMPLES, 512),
            0
        );
    }

    #[test]
    fn history_file_path_accepts_only_uuid_ids() {
        let history_dir = std::path::Path::new("/app/history");
        let id = Uuid::new_v4().to_string();

        assert_eq!(
            history_file_path(history_dir, &id).unwrap(),
            history_dir.join(format!("{id}.wav"))
        );
        for invalid in ["../escape", "/tmp/escape", "legacy_123", ""] {
            assert!(history_file_path(history_dir, invalid).is_err());
        }
    }

    #[test]
    fn delete_validation_rejects_files_outside_history() {
        let test_root =
            std::env::temp_dir().join(format!("whisper-secretary-history-test-{}", Uuid::new_v4()));
        let history_dir = test_root.join("history");
        fs::create_dir_all(&history_dir).unwrap();

        let inside = history_dir.join(format!("{}.wav", Uuid::new_v4()));
        let outside = test_root.join("outside.wav");
        fs::write(&inside, b"wav").unwrap();
        fs::write(&outside, b"wav").unwrap();

        assert_eq!(
            history_file_for_delete(&history_dir, &inside).unwrap(),
            Some(fs::canonicalize(&inside).unwrap())
        );
        assert!(history_file_for_delete(&history_dir, &outside).is_err());
        assert_eq!(
            history_file_for_delete(&history_dir, &history_dir.join("missing.wav")).unwrap(),
            None
        );

        fs::remove_dir_all(test_root).unwrap();
    }

    #[test]
    fn delete_validation_requires_uuid_wav_name() {
        let test_root =
            std::env::temp_dir().join(format!("whisper-secretary-history-test-{}", Uuid::new_v4()));
        let history_dir = test_root.join("history");
        fs::create_dir_all(&history_dir).unwrap();
        let arbitrary_wav = history_dir.join("arbitrary.wav");
        fs::write(&arbitrary_wav, b"wav").unwrap();

        assert!(history_file_for_delete(&history_dir, &arbitrary_wav).is_err());

        fs::remove_dir_all(test_root).unwrap();
    }

    #[test]
    fn history_audio_write_is_atomic_and_does_not_overwrite() {
        let test_root =
            std::env::temp_dir().join(format!("whisper-secretary-history-test-{}", Uuid::new_v4()));
        let history_dir = test_root.join("history");
        let id = Uuid::new_v4().to_string();

        let path = write_history_audio(&history_dir, &id, b"first").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"first");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&history_dir).unwrap().permissions().mode() & 0o777,
                0o700
            );
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        assert!(write_history_audio(&history_dir, &id, b"second").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"first");
        assert!(fs::read_dir(&history_dir).unwrap().all(|entry| !entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .ends_with(".tmp")));

        fs::remove_dir_all(test_root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn delete_validation_rejects_symlinks() {
        use std::os::unix::fs::symlink;

        let test_root =
            std::env::temp_dir().join(format!("whisper-secretary-history-test-{}", Uuid::new_v4()));
        let history_dir = test_root.join("history");
        fs::create_dir_all(&history_dir).unwrap();
        let outside = test_root.join("outside.wav");
        let link = history_dir.join(format!("{}.wav", Uuid::new_v4()));
        fs::write(&outside, b"wav").unwrap();
        symlink(&outside, &link).unwrap();

        assert!(history_file_for_delete(&history_dir, &link).is_err());

        fs::remove_dir_all(test_root).unwrap();
    }
}

// Make AudioRecorder Send + Sync safe
unsafe impl Send for AudioRecorder {}
unsafe impl Sync for AudioRecorder {}

#[tauri::command]
pub async fn save_audio_to_history<R: Runtime>(
    app: AppHandle<R>,
    audio_base64: String,
    id: String,
) -> Result<String, String> {
    let mut history_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    history_dir.push(HISTORY_DIR_NAME);

    let audio_bytes = general_purpose::STANDARD
        .decode(&audio_base64)
        .map_err(|e| e.to_string())?;

    let file_path = write_history_audio(&history_dir, &id, &audio_bytes)?;

    Ok(file_path.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn delete_audio_file<R: Runtime>(app: AppHandle<R>, path: String) -> Result<(), String> {
    let mut history_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    history_dir.push(HISTORY_DIR_NAME);

    let _guard = HISTORY_FILE_LOCK
        .lock()
        .map_err(|_| "History file lock is unavailable".to_string())?;
    if let Some(file_path) = history_file_for_delete(&history_dir, Path::new(&path))? {
        fs::remove_file(file_path).map_err(|e| e.to_string())?;
    }
    Ok(())
}
