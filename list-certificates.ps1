# Query installed code signing certificates
# Usage: .\list-certificates.ps1

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "Query Code Signing Certificates" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# Query local machine certificates
Write-Host "[Local Machine - Personal Certificate Store]" -ForegroundColor Yellow
$localMachineCerts = Get-ChildItem -Path Cert:\LocalMachine\My -ErrorAction SilentlyContinue |
    Where-Object { $_.EnhancedKeyUsageList -like "*Code Signing*" -or $_.Extensions.EnhancedKeyUsages -like "*1.3.6.1.5.5.7.3.3*" } |
    Select-Object Subject, Thumbprint, NotBefore, NotAfter,
        @{Name="DaysRemaining";Expression={(($_.NotAfter - (Get-Date)).Days)}}

if ($localMachineCerts) {
    $localMachineCerts | Format-List
} else {
    Write-Host "  No code signing certificates found" -ForegroundColor Gray
}

Write-Host ""

# Query current user certificates
Write-Host "[Current User - Personal Certificate Store]" -ForegroundColor Yellow
$currentUserCerts = Get-ChildItem -Path Cert:\CurrentUser\My -ErrorAction SilentlyContinue |
    Where-Object { $_.EnhancedKeyUsageList -like "*Code Signing*" -or $_.Extensions.EnhancedKeyUsages -like "*1.3.6.1.5.5.7.3.3*" } |
    Select-Object Subject, Thumbprint, NotBefore, NotAfter,
        @{Name="DaysRemaining";Expression={(($_.NotAfter - (Get-Date)).Days)}}

if ($currentUserCerts) {
    $currentUserCerts | Format-List
} else {
    Write-Host "  No code signing certificates found" -ForegroundColor Gray
}

Write-Host ""

# Query all certificates (including those not marked as code signing)
Write-Host "[All Personal Certificates (may include code signing capability)]" -ForegroundColor Yellow
Write-Host "Note: Some certificates may not have explicit code signing usage but may still work" -ForegroundColor Gray
Write-Host ""

$allCerts = Get-ChildItem -Path Cert:\LocalMachine\My, Cert:\CurrentUser\My -ErrorAction SilentlyContinue |
    Where-Object { $_.NotAfter -gt (Get-Date) } |
    Select-Object @{Name="Store";Expression={$_.PSParentPath -replace '.*\\'}},
        Subject,
        Thumbprint,
        NotAfter,
        @{Name="DaysRemaining";Expression={(($_.NotAfter - (Get-Date)).Days)}}

if ($allCerts) {
    $allCerts | Format-Table -AutoSize

    Write-Host ""
    Write-Host "How to use:" -ForegroundColor Cyan
    Write-Host "  1. Select a certificate from above" -ForegroundColor White
    Write-Host "  2. Copy the Thumbprint" -ForegroundColor White
    Write-Host "  3. Set in .env file: TAURI_CERTIFICATE_THUMBPRINT=your_thumbprint" -ForegroundColor White
    Write-Host "  4. Or run: .\build-and-package.ps1 -CertificateThumbprint 'your_thumbprint'" -ForegroundColor White
} else {
    Write-Host "  No valid certificates found" -ForegroundColor Gray
}

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "How to import a code signing certificate?" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "If you have a .pfx or .p12 certificate file:" -ForegroundColor Yellow
Write-Host "  1. Double-click the certificate file to open the Certificate Import Wizard" -ForegroundColor White
Write-Host "  2. Select store location: Local Machine or Current User" -ForegroundColor White
Write-Host "  3. Enter the certificate password" -ForegroundColor White
Write-Host "  4. After import completes, run this script again to verify" -ForegroundColor White
Write-Host ""
