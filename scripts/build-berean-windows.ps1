# Assemble the local portable edition only in a new folder.
[CmdletBinding()]
param(
    [ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$Name = 'Windows'
)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$edition = Split-Path -Parent $repo
$destination = Join-Path $edition $Name
if (Test-Path -LiteralPath $destination) { throw "Folder exists. Choose another -Name." }
Set-Location -LiteralPath $repo
$env:CARGO_TARGET_DIR = "$repo\src-tauri\target"
$env:BIBLEAPP_DESKTOP_EDITION="$edition\Berean"
$env:TAURI_CONFIG='{"identifier":"com.nobodyworld.bibleappreader.berean"}'
node scripts/build-berean.mjs --check
if ($LASTEXITCODE) { throw "Verify the source files and edition." }
$env:CARGO_BUILD_JOBS="5"
$env:CARGO_PROFILE_RELEASE_LTO="false"
$env:CARGO_PROFILE_RELEASE_CODEGEN_UNITS="16"
$env:CARGO_PROFILE_RELEASE_OPT_LEVEL="1"
npm.cmd run desktop:prepare
if ($LASTEXITCODE) { throw "Desktop preparation failed." }
npm.cmd run desktop:prepare:check
if ($LASTEXITCODE) { throw "Check the desktop staging." }
cargo build --release --locked --features tauri/custom-protocol --manifest-path src-tauri/Cargo.toml
if ($LASTEXITCODE) { throw "Desktop build failed." }
$binary = "$repo\src-tauri\target\release\bible-app-reader.exe"
if (!(Test-Path -LiteralPath $binary)) { throw "No desktop executable." }
New-Item -ItemType Directory -Path $destination | Out-Null
Copy-Item -LiteralPath "$repo\.desktop-resources\data" -Destination "$destination\data" -Recurse
Copy-Item -LiteralPath "$repo\LICENSE","$repo\NOTICE.md" -Destination $destination
Copy-Item -LiteralPath "$repo\docs\BEREAN.md" -Destination "$destination\Read me.md"
$files = (Get-Content -LiteralPath "$edition\Berean\desktop-inventory.json" -Raw | ConvertFrom-Json).files
foreach ($file in $files) {
    $path = Join-Path $destination $file.path
    if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $file.sha256) {
        throw "Packaged file does not match inventory, $path"
    }
}
Copy-Item -LiteralPath $binary -Destination "$destination\Bible Language Study.exe"
Write-Output "Ready. Verified $($files.Count) files alongside Bible Language Study.exe in $destination."
