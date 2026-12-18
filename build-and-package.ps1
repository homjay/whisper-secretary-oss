# Whisper Secretary - Automatic Build and Package Script
# Usage: .\build-and-package.ps1

param(
    [string]$CertificateThumbprint = $env:TAURI_CERTIFICATE_THUMBPRINT
)

$ErrorActionPreference = "Stop"

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "Whisper Secretary - Build and Package" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# Check environment
Write-Host "[1/6] Checking environment..." -ForegroundColor Yellow

# Check Node.js
try {
    $nodeVersion = node --version
    Write-Host "  ✓ Node.js: $nodeVersion" -ForegroundColor Green
} catch {
    Write-Host "  ✗ Node.js not installed, please install Node.js first" -ForegroundColor Red
    exit 1
}

# Check Rust
try {
    $rustVersion = rustc --version
    Write-Host "  ✓ Rust: $rustVersion" -ForegroundColor Green
} catch {
    Write-Host "  ✗ Rust not installed, please install Rust first" -ForegroundColor Red
    exit 1
}

# Check certificate (Windows only)
if ($IsWindows -or $ENV:OS -eq "Windows_NT") {
    if (-not $CertificateThumbprint) {
        Write-Host "  ⚠ Warning: Certificate thumbprint not configured (TAURI_CERTIFICATE_THUMBPRINT)" -ForegroundColor Yellow
        Write-Host "    The built exe will not be signed" -ForegroundColor Yellow
        Write-Host "    To sign, set the environment variable or use -CertificateThumbprint parameter" -ForegroundColor Yellow
    } else {
        $CertificateThumbprint = $CertificateThumbprint.Replace(" ", "").ToUpperInvariant()
        $certificate = Get-ChildItem -Path Cert:\CurrentUser\My, Cert:\LocalMachine\My -ErrorAction SilentlyContinue |
            Where-Object { $_.Thumbprint -eq $CertificateThumbprint } |
            Select-Object -First 1
        if (-not $certificate) {
            throw "Certificate $CertificateThumbprint was not found in CurrentUser or LocalMachine certificate stores"
        }
        if ($certificate.NotAfter -le (Get-Date)) {
            throw "Certificate $CertificateThumbprint has expired"
        }
        if (-not $certificate.HasPrivateKey) {
            throw "Certificate $CertificateThumbprint does not have an accessible private key"
        }
        Write-Host "  ✓ Signing certificate: $($certificate.Subject) ($CertificateThumbprint)" -ForegroundColor Green
    }
}

Write-Host ""

# Install dependencies
Write-Host "[2/6] Installing NPM dependencies..." -ForegroundColor Yellow
npm ci
if ($LASTEXITCODE -ne 0) {
    Write-Host "  ✗ npm install failed" -ForegroundColor Red
    exit 1
}
Write-Host "  ✓ Dependencies installed" -ForegroundColor Green
Write-Host ""

# Clean old build files
Write-Host "[3/6] Cleaning old build files..." -ForegroundColor Yellow
if (Test-Path "dist") {
    Remove-Item -Path "dist" -Recurse -Force
    Write-Host "  ✓ Cleaned dist directory" -ForegroundColor Green
}
if (Test-Path "src-tauri/target") {
    Write-Host "  ✓ src-tauri/target directory kept (incremental build)" -ForegroundColor Green
}
Write-Host ""

# Build frontend
Write-Host "[4/6] Building frontend..." -ForegroundColor Yellow
npm run build
if ($LASTEXITCODE -ne 0) {
    Write-Host "  ✗ Frontend build failed" -ForegroundColor Red
    exit 1
}
Write-Host "  ✓ Frontend build completed" -ForegroundColor Green
Write-Host ""

# Build and package Tauri application
Write-Host "[5/6] Building Tauri application..." -ForegroundColor Yellow
Write-Host "  Target platform: Windows" -ForegroundColor Cyan
Write-Host "  Build mode: Standard" -ForegroundColor Cyan

$tauriConfigPath = Join-Path $PSScriptRoot "src-tauri/tauri.conf.json"
$originalTauriConfig = $null

try {
    if (($IsWindows -or $ENV:OS -eq "Windows_NT") -and $CertificateThumbprint) {
        # Tauri reads the thumbprint from bundle.windows.certificateThumbprint.
        # Patch it only for this build and restore the exact original file below.
        $originalTauriConfig = [System.IO.File]::ReadAllText($tauriConfigPath)
        $tauriConfig = $originalTauriConfig | ConvertFrom-Json
        $tauriConfig.bundle.windows.certificateThumbprint = $CertificateThumbprint
        $patchedTauriConfig = $tauriConfig | ConvertTo-Json -Depth 100
        [System.IO.File]::WriteAllText(
            $tauriConfigPath,
            $patchedTauriConfig,
            [System.Text.UTF8Encoding]::new($false)
        )
    }

    npm run tauri:build
    if ($LASTEXITCODE -ne 0) {
        throw "Tauri build failed with exit code $LASTEXITCODE"
    }
} finally {
    if ($null -ne $originalTauriConfig) {
        [System.IO.File]::WriteAllText(
            $tauriConfigPath,
            $originalTauriConfig,
            [System.Text.UTF8Encoding]::new($false)
        )
    }
}
Write-Host "  ✓ Tauri build completed" -ForegroundColor Green
Write-Host ""

# Find generated installer
Write-Host "[6/6] Finding installer..." -ForegroundColor Yellow

$bundlePaths = @(
    "src-tauri/target/release/bundle/nsis",
    "src-tauri/target/release/bundle/msi",
    "src-tauri/target/release/bundle"
)

$foundFiles = @()
foreach ($path in $bundlePaths) {
    if (Test-Path $path) {
        $files = Get-ChildItem -Path $path -Recurse -Include "*.exe","*.msi"
        $foundFiles += $files
    }
}

if ($foundFiles.Count -gt 0) {
    if (($IsWindows -or $ENV:OS -eq "Windows_NT") -and $CertificateThumbprint) {
        foreach ($file in $foundFiles) {
            $signature = Get-AuthenticodeSignature -FilePath $file.FullName
            if ($signature.Status -ne "Valid") {
                throw "Invalid Authenticode signature for $($file.FullName): $($signature.StatusMessage)"
            }
        }
        Write-Host "  ✓ Authenticode signatures verified" -ForegroundColor Green
    }

    Write-Host ""
    Write-Host "========================================" -ForegroundColor Green
    Write-Host "Build successful! Generated files:" -ForegroundColor Green
    Write-Host "========================================" -ForegroundColor Green
    foreach ($file in $foundFiles) {
        $size = [math]::Round($file.Length / 1MB, 2)
        Write-Host "  📦 $($file.Name) ($size MB)" -ForegroundColor Cyan
        Write-Host "     Path: $($file.FullName)" -ForegroundColor Gray
    }
    Write-Host ""
    Write-Host "Installer location: src-tauri\target\release\bundle\" -ForegroundColor Green
} else {
    Write-Host "  ⚠ No installer found" -ForegroundColor Yellow
    Write-Host "  Please check src-tauri\target\release\ directory" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "All done!" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
