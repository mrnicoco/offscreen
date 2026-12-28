# Installs the program over an older one that runs, installs it again, and removes it. Only for a computer that nobody uses.
param([string]$setup, [string]$program)
$ErrorActionPreference = 'Stop'
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$name = 'Offscreen Plugins'
$folder = "$env:LOCALAPPDATA\Programs\$name"
$data = "$env:LOCALAPPDATA\$name"
$link = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\$name.lnk"
function check([bool]$is, [string]$what) { if (!$is) { throw "not so: $what" }; "ok: $what" }
function running { @(Get-CimInstance Win32_Process -Filter "Name = 'offscreen-plugins.exe'" | Where-Object { $_.CommandLine -notmatch ' (worker|scan) ?' }) }
function wait([scriptblock]$for) { foreach ($i in 1..60) { if (& $for) { return $true }; Start-Sleep -Milliseconds 500 }; $false }
function install {
  $p = Start-Process $setup '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/LOG=$env:TEMP\setup.log" -PassThru
  if (!$p.WaitForExit(90000)) { throw 'the installer hangs' }
  if ($p.ExitCode) { Get-Content "$env:TEMP\setup.log"; throw "the installer ended with $($p.ExitCode)" }
}

New-Item -ItemType Directory -Force "$env:TEMP\before", $data | Out-Null
Copy-Item $program "$env:TEMP\before\offscreen-plugins.exe"
Set-Content "$data\kept.txt" 'kept'
Set-ItemProperty $run $name "`"$env:TEMP\before\offscreen-plugins.exe`" quiet"
Start-Process "$env:TEMP\before\offscreen-plugins.exe" quiet
check (wait { (running).Count -eq 1 }) 'an older program runs from another folder'

install
check (wait { $r = running; $r.Count -eq 1 -and $r[0].ExecutablePath -eq "$folder\offscreen-plugins.exe" }) 'only the installed program runs'
check ((Get-ItemProperty $run).$name -eq "`"$folder\offscreen-plugins.exe`" quiet") 'Windows starts the installed one'
check (Test-Path $link) 'it is in the Start menu'
check ((Get-Item "$folder\offscreen-plugins.exe").VersionInfo.ProductName -eq $name) 'the file says what it is'

$before = (running)[0].ProcessId
install
check (wait { $r = running; $r.Count -eq 1 -and $r[0].ProcessId -ne $before }) 'it is replaced while it runs, and starts again'

Start-Process "$folder\unins000.exe" '/VERYSILENT', '/SUPPRESSMSGBOXES' -Wait
check (wait { !(Test-Path "$folder\offscreen-plugins.exe") -and !(running).Count }) 'it is gone'
check (wait { !(Test-Path $link) -and $null -eq (Get-ItemProperty $run).$name }) 'Windows no longer knows it'
check (Test-Path "$data\kept.txt") 'its own files stay'
Remove-Item "$data\kept.txt"
