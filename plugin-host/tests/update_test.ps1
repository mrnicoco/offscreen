# Installs the program, and lets it update itself to a newer one and to one that does not start. Changes the program in the
# build folder, so it comes last. Only for a computer that nobody uses. Usage: update_test.ps1 <build folder> <test plugins>
param([string]$build, [string]$plugins)
$ErrorActionPreference = 'Stop'
$iscc = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
$work = New-Item -ItemType Directory -Force "$env:TEMP\update"
$folder = "$env:LOCALAPPDATA\Programs\Offscreen Plugins"
function make([string]$version, [string]$program, [string]$name) {
  $from = New-Item -ItemType Directory -Force "$work\$name"
  Copy-Item $program "$from\offscreen-plugins.exe"
  & $iscc /Q "/DVersion=$version" "/DFrom=$from" "$PSScriptRoot\..\installer\offscreen.iss"
  if ($LASTEXITCODE) { throw "no installer for $version" }
  "$from\offscreen-plugins-setup.exe"
}

$first = "$work\first-setup.exe"
Copy-Item "$build\Release\offscreen-plugins-setup.exe" $first
Copy-Item "$build\Release\offscreen-plugins.exe" "$work\first.exe"
$old = (Get-Item "$build\Release\offscreen-plugins.exe").VersionInfo.ProductVersion
cmake $build '-DOFFSCREEN_VERSION=2099-01-01 bbbbbbb' | Out-Null
cmake --build $build --config Release --target offscreen-plugins
if ($LASTEXITCODE) { throw 'the newer program was not built' }
$newer = make '2099-01-01 bbbbbbb' "$build\Release\offscreen-plugins.exe" 'newer'
$broken = make '2099-01-02 ccccccc' "$env:SystemRoot\System32\where.exe" 'broken'
cmake $build "-DOFFSCREEN_VERSION=$old" | Out-Null
Copy-Item "$work\first.exe" "$build\Release\offscreen-plugins.exe" -Force  # what the next steps publish

$env:OFFSCREEN_PLUGINS_DATA = "$work\data"
$env:OFFSCREEN_PLUGINS_PATH = $plugins
$env:OFFSCREEN_PLUGINS_RELEASE = 'http://127.0.0.1:8123'
New-Item -ItemType Directory -Force $env:OFFSCREEN_PLUGINS_DATA | Out-Null
Set-Content "$work\data\settings.json" '{"server": "http://127.0.0.1:8123", "updates": false}'
Set-Content "$work\data\kept.txt" 'kept'
$p = Start-Process $first '/VERYSILENT', '/SUPPRESSMSGBOXES' -PassThru
if (!$p.WaitForExit(90000) -or $p.ExitCode) { throw 'the first one was not installed' }
try {
  node "$PSScriptRoot\update_test.mjs" "$folder\offscreen-plugins.exe" $plugins $newer '2099-01-01 bbbbbbb' $broken
  if ($LASTEXITCODE) { throw 'the update failed' }
  if (!(Test-Path "$work\data\kept.txt")) { throw 'the files of the program are gone' }
} finally {
  Get-Content "$work\data\log.txt" -Tail 60
  Start-Process "$folder\unins000.exe" '/VERYSILENT', '/SUPPRESSMSGBOXES' -Wait
}
