# Exercise the user's Nightly upgrade path on an isolated GitHub-hosted Windows runner.
$ErrorActionPreference = "Stop"
if ($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_ENVIRONMENT -ne "github-hosted") {
  throw "This check requires a disposable GitHub-hosted runner."
}

$baseline = "0.1.17-nightly.20261218.2-233"
$prior = Join-Path $env:RUNNER_TEMP "prior-nightly.exe"
$expected = "3dbef1d23199c0e0b82c2ff3c77b2be1ab9fc75a51e603347e78b5f4eabf51f5"
$package = Get-Item -LiteralPath "release/T3-Code-$env:DESKTOP_VERSION-x64.exe"
$root = Join-Path $env:LOCALAPPDATA "Programs\t3code"
$registration = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\e9197887-efb3-55e0-985e-d6d3b5dd594a"
$userdata = Join-Path $env:USERPROFILE ".t3\userdata"
if ((Test-Path -LiteralPath $root) -or (Test-Path -LiteralPath $userdata)) { throw "Expected a fresh runner." }
Invoke-WebRequest -Uri "https://github.com/jung233/t3code/releases/download/v$baseline/T3-Code-$baseline-x64.exe" -OutFile $prior -MaximumRetryCount 3
if ((Get-FileHash -LiteralPath $prior -Algorithm SHA256).Hash -ne $expected) { throw "Baseline checksum mismatch" }

function Install-NightlyFixture([string] $path, [string] $version) {
  $installer = Start-Process -FilePath $path -ArgumentList @("/S", "/currentuser") -WindowStyle Hidden -Wait -PassThru
  if ($installer.ExitCode -ne 0) { throw "Installer exit code $($installer.ExitCode)" }
  $entry = Get-ItemProperty -LiteralPath $registration
  if ($entry.DisplayVersion -ne $version) { throw "Unexpected installed version $($entry.DisplayVersion)" }
  $executable = if ($version.Contains("-nightly.")) { "T3 Code (Nightly).exe" } else { "T3 Code.exe" }
  if (!(Test-Path -LiteralPath (Join-Path $root $executable))) { throw "Executable location changed" }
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
$feed = Get-Content -LiteralPath (Join-Path $root "resources\app-update.yml") -Raw
if (!$feed.Contains("https://raw.githubusercontent.com/jung233/t3code/raymond-updates/desktop/") -or !$feed.Contains("provider: generic")) { throw "Unexpected update feed" }
if ((Get-FileHash $hostPath).Hash -ne (Get-FileHash "mesh-windows/mesh-host.exe").Hash) { throw "Network binary mismatch" }
Write-Host "Upgrade preserved the SQLite and settings fixtures and installed the embedded host and WSL runtime."
