# Whisper Secretary

Whisper Secretary transcribes speech into the active app on Windows and macOS. Record with a global shortcut, or drag an audio file into the app for transcription. The desktop client uses Tauri 2, React and TypeScript.

**Data flow** — Audio goes to the transcription endpoint you configure. Optional text polishing sends transcripts to your chosen language model. For local processing, configure local endpoints for both services or disable polishing. Keep the app’s local configuration private because it can contain API keys.

## ✨ Key Features

### 🎙️ Intelligent Recording
- **Global Hotkeys**: Start/Stop recording from anywhere (Default: `Alt+Shift+R`). Restores focus to your previous window automatically.
- **Voice Activity Detection (VAD)**: Automatically detects silence to stop recording, keeping your workflow fluid.
- **Smart Filtering**: Ignores accidental short clicks or empty audio.
- **Visual Feedback**:
  - **Mini Mode**: A discreet recording window that follows you or stays out of the way.
  - **Tray Icon**: Shows status and allows quick access (Show/Hide/Quit).
  - **Dynamic Taskbar Icon**: Changes color to indicate recording state.

### ⚡ Real-Time Transcription
- **Instant Output**: Watch your words appear as you speak (supported with Aliyun, Doubao, etc.).
- **Incremental Typing**: Text is injected or pasted into your active application in real-time.
- **Auto-Correction**: Automatically handles spacing and punctuation (e.g., between CJK characters and English).

### 🌐 Multi-Provider Support
Connect to your preferred AI Speech-to-Text provider:
- **Aliyun (DashScope)**: Real-time and file transcription with Qwen/Fun-ASR models.
- **SiliconFlow**: Access to `FunAudioLLM/SenseVoiceSmall`.
- **ElevenLabs**: Premium transcription services.
- **Doubao (Volcano Engine)**: Enhanced Chinese/English recognition.
- **Qwen**: Local server possibilities.
- **Custom OpenAI**: Connect to any OpenAI-compatible API endpoint.

### 🔒 Privacy & Control
- **Run Locally**: Support for local AI servers (via Qwen provider or Custom).
- **Local History**: History is opt-in. Text and raw WAV storage can be enabled separately with a configurable retention period.

## 🚀 Getting Started

### Installation
Build from source using the [development instructions](#-development) below. Run `npm run tauri:build` for a desktop package. See the [build guide](BUILD.md) for signing and packaging. On macOS, grant microphone access for recording and Accessibility access for automatic typing.

### Usage
1. **Configure Provider**: Open Settings -> Models, select a provider (e.g., SiliconFlow), and enter your API Key.
2. **Start Recording**: Press `Alt+Shift+R` or click the microphone icon.
3. **Speak**: Your speech is transcribed in real-time.
4. **Stop**: Press the hotkey again or wait for auto-stop (silence detection).
5. **Done**: The text is automatically pasted/typed into your active document.

## ⚙️ Configuration

### General
- **Global Shortcut**: Customize the key combination for triggering recording.
- **Auto Input Method**:
  - **Inject**: Simulates keystrokes (Fast, works in most apps).
  - **Paste**: Uses clipboard (Best for large blocks of text).
- **Silence Detection**: Adjust threshold and duration for auto-stop.

### Models
- **Manage Backends**: Add multiple API keys for different services.
- **Custom Models**: Add unrecognized model IDs manually.

## 🛠️ Development

### Prerequisites
- **Node.js**: 22 LTS (22.12 or newer)
- **Rust**: Latest stable (install via [rustup](https://rustup.rs/))
- [Tauri system prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS

### Quick Start
```bash
# 1. Install dependencies
npm ci

# 2. Run in development mode
npm run tauri:dev
```

### Project Structure
- `src/`: React Frontend (UI, Settings, Recorders).
  - `components/`: UI components (Settings, MiniRecorder, etc.).
  - `services/`: API integration (Aliyun, OpenAI, etc.).
  - `hooks/`: Core logic hooks (`useRecording`).
- `src-tauri/`: Rust Backend (System hooks, Audio, Tray).
  - `src/lib.rs`: Main entry point and state management.

## ❓ Troubleshooting

### macOS: Auto Input Not Working
- Ensure Whisper Secretary is checked in **System Settings > Privacy & Security > Accessibility**.
- If it is already checked, try removing it (-) and adding it again (+).

### Windows: Hotkey Conflict
- If `Alt+Shift+R` is taken by another app (e.g., Radeon software), change it in **Settings > Shortcuts**.

### API Errors
- Check your network connection.
- Verify your API Key and Balance in the provider's dashboard.

## 📄 License

This project is licensed under the **GNU General Public License v3.0 or later** (GPL-3.0-or-later) - see the [LICENSE](LICENSE) file for details.
