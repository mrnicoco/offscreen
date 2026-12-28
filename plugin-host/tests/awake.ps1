# Chooses in the window of the program that the PC stays awake, and asks Windows whether it does. Needs an administrator.
param([string]$program, [string]$pictures)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Win -Name Api -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowW(string kind, string name);
[DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr window, int id);
[DllImport("user32.dll")] public static extern IntPtr SendMessageW(IntPtr window, uint message, IntPtr a, IntPtr b);
'@
$stay = 109; $sleep = 111  # kStay and kSleep in tray_win.cpp
function Held { (powercfg /requests | Out-String) -match 'offscreen-plugins\.exe' }
function Expect([bool]$held, [string]$when) {
  foreach ($i in 1..20) { if ((Held) -eq $held) { "$when`: held awake is $held"; return }; Start-Sleep -Milliseconds 500 }
  powercfg /requests
  throw "$when`: held awake should be $held"
}
function Choose([int]$index) {
  $list = [Win.Api]::GetDlgItem($window, $stay)
  [void][Win.Api]::SendMessageW($list, 0x14E, $index, 0)  # CB_SETCURSEL
  [void][Win.Api]::SendMessageW($window, 0x111, (1 -shl 16) -bor $stay, $list)  # WM_COMMAND with CBN_SELCHANGE
}
function Start-Program {
  $script:p = Start-Process $program -PassThru
  foreach ($i in 1..40) { $script:window = [Win.Api]::FindWindowW('OffscreenPlugins', 'Offscreen Plugins'); if ($window -ne 0) { break }; Start-Sleep -Milliseconds 250 }
  if ($window -eq 0) { throw 'the window did not open' }
  Start-Sleep 3
}
try {
  Start-Program
  Expect $false 'At first'
  Choose 4
  Expect $true 'As long as it is connected'
  & "$PSScriptRoot/picture.ps1" "$pictures/awake.png"
  Stop-Process $p; $p.WaitForExit()
  Expect $false 'After the program was killed'
  Start-Program
  Expect $true 'After a new start'
  [void][Win.Api]::SendMessageW($window, 0x218, 7, 0)  # WM_POWERBROADCAST: the person woke the PC
  Expect $true 'After waking'
  [void][Win.Api]::SendMessageW($window, 0x111, $sleep, 0)
  Expect $false 'After "Let this PC sleep again"'
} finally { Stop-Process $p -ErrorAction SilentlyContinue }
