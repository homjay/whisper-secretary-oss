# Whisper Secretary Build and Package Guide

## Quick Start

### Method 1: Double-click to Run (Recommended)

Simply double-click the `build.bat` file to start automatic compilation and packaging.

### Method 2: Command Line

```powershell
# Full build
.\build-and-package.ps1

# Specify certificate thumbprint
.\build-and-package.ps1 -CertificateThumbprint "YOUR_CERT_THUMBPRINT"
```

## Windows Code Signing Configuration

### Getting Certificate Thumbprint

1. Open PowerShell as Administrator
2. Run the following command to view installed certificates:

```powershell
Get-ChildItem -Path Cert:\LocalMachine\My | Select-Object Subject, Thumbprint, NotAfter
```

Or view current user certificates:

```powershell
Get-ChildItem -Path Cert:\CurrentUser\My | Select-Object Subject, Thumbprint, NotAfter
```

3. Copy the thumbprint of the certificate you want to use

### Configuring Certificate

#### Method 1: Environment Variables (Recommended)

Add to system environment variables:

- `TAURI_CERTIFICATE_THUMBPRINT`: Your certificate thumbprint

The certificate must already be installed in `Cert:\CurrentUser\My` or
`Cert:\LocalMachine\My` with an accessible private key. An installed certificate
does not need a password during the build.

#### Method 2: Command Line Parameter

```powershell
.\build-and-package.ps1 -CertificateThumbprint "YOUR_CERT_THUMBPRINT"
```

### Certificate Requirements

- Code signing certificate must be installed in Windows certificate store
- Certificate must have "Code Signing" usage
- Recommended to use certificates from trusted CAs (e.g., DigiCert, Sectigo, etc.)

When a thumbprint is supplied, the script temporarily sets Tauri's
`bundle.windows.certificateThumbprint`, restores `tauri.conf.json` after the
build, and verifies every generated installer with `Get-AuthenticodeSignature`.
An invalid or missing signature fails the build.

## Build Process

The script will automatically execute the following steps:

1. **Check Environment**: Verify Node.js and Rust are installed
2. **Install Dependencies**: Run `npm ci` to install frontend dependencies
3. **Clean Build**: Remove old build files
4. **Build Frontend**: Run `npm run build` to build frontend resources
5. **Build Tauri**: Compile Rust code and package into installer
6. **Find Output**: Display the location of generated installer

## Output Files

After building, installers are located at:

```
src-tauri/target/release/bundle/
├── nsis/          # NSIS installer (.exe)
└── ...            # Other package formats
```

## GitHub Release Build

Use semantic versions on `main`. For each release, update `package.json`, both lockfiles, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`. Add the changes to [CHANGELOG.md](CHANGELOG.md). Run `npm run check:version`, commit the changes and wait for CI to pass before tagging that commit.

For example, after preparing version 2.4.1, run

```bash
git tag -a v2.4.1 -m "Whisper Secretary 2.4.1"
git push origin v2.4.1
```

The release workflow builds and uploads draft release assets for:

- macOS Apple Silicon
- macOS Intel
- Windows x64 NSIS (`.exe`) installer

Linux packages are not enabled in the release workflow yet because package
formats and runtime dependencies vary across distributions.

### macOS signing and notarization

macOS release packages need an Apple Developer ID Application certificate and
Apple notarization credentials for a notarized build. Without a certificate, the workflow skips Developer ID signing.

Official references:

- Tauri macOS code signing: https://v2.tauri.app/distribute/sign/macos/
- Apple Developer ID: https://developer.apple.com/support/developer-id/
- Apple Gatekeeper warning behavior: https://support.apple.com/102445

Required GitHub Secrets for notarized macOS release builds:

- `APPLE_CERTIFICATE`: Base64-encoded Developer ID Application `.p12`
- `APPLE_CERTIFICATE_PASSWORD`: Password for the exported `.p12`
- `APPLE_ID`: Apple ID email
- `APPLE_PASSWORD`: App-specific password for the Apple ID
- `APPLE_TEAM_ID`: Apple Developer Team ID

Configure all five secrets for notarization.

Optional GitHub Secret:

- `APPLE_SIGNING_IDENTITY`: Explicit certificate identity if Tauri cannot infer
  it from `APPLE_CERTIFICATE`

### Windows release signing

The GitHub release workflow imports an Authenticode `.pfx` into the runner's
current-user certificate store when both secrets are configured.

- `WINDOWS_CERTIFICATE`: Base64-encoded `.pfx`
- `WINDOWS_CERTIFICATE_PASSWORD`: Password for the `.pfx`

The password is only used while importing the CI `.pfx`; it is not needed for a
certificate that is already installed for a local build.

Without signing secrets, generated packages may be unsigned. Verify the packages and signatures before publishing a draft.

## FAQ

### Q: Build fails with certificate not found?

A: Ensure the certificate is properly installed in the certificate store and the thumbprint is configured correctly.

### Q: How to skip code signing?

A: For a local development build, leave the certificate thumbprint empty. For CI, omit both certificate secrets for the platform.

### Q: Build is very slow?

A: First build downloads Rust dependencies. Subsequent builds will be much faster. You can use `npm run tauri:build` to build directly.

### Q: How to build without packaging?

A: Use the following command:

```powershell
cd src-tauri
cargo build --release
```

## Requirements

- **Node.js**: >= 20.19.0
- **Rust**: latest stable
- **Operating System**: Windows 10/11 (Windows 11 recommended)
- **Visual Studio**: C++ build tools required

## Development Mode

Run in development mode (with hot reload):

```bash
npm run tauri:dev
```
