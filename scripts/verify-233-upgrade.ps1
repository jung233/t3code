# Exercise the user's Nightly upgrade path on an isolated GitHub-hosted Windows runner.
$ErrorActionPreference = "Stop"
if ($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_ENVIRONMENT -ne "github-hosted") {
  throw "This check requires a disposable GitHub-hosted runner."
}

$baseline = "0.1.17-nightly.20261216.6316"
$prior = Join-Path $env:RUNNER_TEMP "prior-nightly.exe"
$expected = "37c3ff6aeb0d721a0540cbf1c872c23f1597d6ddf8d1a4b7df8e9cb9e29c6d0c"
$package = Get-Item -LiteralPath "release/T3-Code-$env:DESKTOP_VERSION-x64.exe"
$root = Join-Path $env:LOCALAPPDATA "Programs\t3code"
$registration = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\e9197887-efb3-55e0-985e-d6d3b5dd594a"
$userdata = Join-Path $env:USERPROFILE ".t3\userdata"
if ((Test-Path -LiteralPath $root) -or (Test-Path -LiteralPath $userdata)) { throw "Expected a fresh runner." }
Invoke-WebRequest -Uri "https://github.com/pingdotgg/t3code/releases/download/v$baseline/T3-Code-$baseline-x64.exe" -OutFile $prior -MaximumRetryCount 3
if ((Get-FileHash -LiteralPath $prior -Algorithm SHA256).Hash -ne $expected) { throw "Baseline checksum mismatch" }

function Install-NightlyFixture([string] $path, [string] $version) {
  $installer = Start-Process -FilePath $path -ArgumentList @("/S", "/currentuser") -WindowStyle Hidden -Wait -PassThru
  if ($installer.ExitCode -ne 0) { throw "Installer exit code $($installer.ExitCode)" }
  $entry = Get-ItemProperty -LiteralPath $registration
  if ($entry.DisplayVersion -ne $version) { throw "Unexpected installed version $($entry.DisplayVersion)" }
  if (!(Test-Path -LiteralPath (Join-Path $root "T3 Code (Nightly).exe"))) { throw "Nightly executable location changed" }
  Write-Host "Verified Nightly registration and install path for $version"
}

Install-NightlyFixture $prior $baseline
New-Item -ItemType Directory -Force -Path $userdata | Out-Null
$env:FIXTURE_DIR = $userdata
node -e "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(require('node:path').join(process.env.FIXTURE_DIR,'statev2.sqlite')); db.exec('CREATE TABLE fixture(id INTEGER); INSERT INTO fixture VALUES(233)'); db.close()"
if ($LASTEXITCODE -ne 0) { throw "Fixture creation failed" }
Set-Content -LiteralPath (Join-Path $userdata "settings.json") -Value '{"fixture":233}'
Set-Content -LiteralPath (Join-Path $userdata "desktop-settings.json") -Value '{"tailscaleServeEnabled":false}'
$before = Get-ChildItem -LiteralPath $userdata -File | Get-FileHash -Algorithm SHA256
Install-NightlyFixture $package.FullName $env:DESKTOP_VERSION
foreach ($item in $before) {
  if ((Get-FileHash -LiteralPath $item.Path -Algorithm SHA256).Hash -ne $item.Hash) { throw "Changed fixture $($item.Path)" }
}
foreach ($name in @("server.asar","app.asar","wsl-runtime.tar.gz","wsl-runtime.tar.gz.sha256","mesh-host.exe")) {
  if (!(Test-Path -LiteralPath (Join-Path $root "resources\$name") -PathType Leaf)) { throw "Missing $name" }
}
$hostPath = Join-Path $root "resources\mesh-host.exe"
if ((Get-FileHash $hostPath).Hash -ne (Get-FileHash "mesh-windows/mesh-host.exe").Hash) { throw "Network binary mismatch" }
Write-Host "Upgrade preserved the SQLite and settings fixtures and installed the embedded host and WSL runtime."
