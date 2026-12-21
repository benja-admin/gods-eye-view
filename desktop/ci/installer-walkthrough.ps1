# Clicks through the Windows installer the way a person would and fails if a
# page or a piece of information is missing. CI runs it on every build
# (.github/workflows/desktop-release.yml); it also works on any Windows PC:
#
#   powershell -ExecutionPolicy Bypass -File desktop\ci\installer-walkthrough.ps1 `
#     -Installer app\release\GodsEyeView-Setup-1.2.3.exe -OutDir shots
#
# It then installs once more silently, the way the app's own updater does, to
# prove an update over an existing install still works and shows no wizard.
#
# Each page is saved as a PNG in -OutDir. -EchoImages also prints them into the
# log as base64 JPEGs (between GEV-IMAGE markers) for when only the log is at hand.
param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [string]$OutDir = 'installer-walkthrough',
  [string]$ProductName = "God's Eye View",
  [switch]$EchoImages
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class GevWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
'@

$Installer = (Resolve-Path $Installer).Path
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$script:problems = @()
$script:shot = 0

function Get-Window($process, $timeoutSec = 60) {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  while ((Get-Date) -lt $deadline) {
    $process.Refresh()
    if ($process.HasExited) { throw "The installer exited (code $($process.ExitCode)) before showing a window." }
    if ($process.MainWindowHandle -ne [IntPtr]::Zero) { return $process.MainWindowHandle }
    Start-Sleep -Milliseconds 250
  }
  throw "The installer showed no window within $timeoutSec s."
}

function Get-Elements($hwnd) {
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
}

# Everything a person can read in the window right now, one string per control.
function Get-Texts($hwnd) {
  $out = @()
  foreach ($e in (Get-Elements $hwnd)) {
    try {
      $name = $e.Current.Name
      if ($name) { $out += $name }
      $p = $null
      if ($e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$p)) {
        if ($p.Current.Value) { $out += $p.Current.Value }
      } elseif ($e.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$p)) {
        $t = $p.DocumentRange.GetText(4000)
        if ($t) { $out += $t }
      }
    } catch { }
  }
  $out
}

function Find-Button($hwnd, $pattern) {
  foreach ($e in (Get-Elements $hwnd)) {
    try {
      # Not filtered on IsOffscreen: on a CI runner every control reports it.
      $type = $e.Current.ControlType.ProgrammaticName
      if ($type -ne 'ControlType.Button' -and $type -ne 'ControlType.CheckBox') { continue }
      if (($e.Current.Name -replace '&', '') -match $pattern) { return $e }
    } catch { }
  }
  $null
}

function Wait-Page($hwnd, $marker, $timeoutSec = 60) {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  while ((Get-Date) -lt $deadline) {
    $texts = Get-Texts $hwnd
    if (($texts -join "`n") -match [regex]::Escape($marker)) { return $texts }
    Start-Sleep -Milliseconds 300
  }
  throw "Expected a page containing '$marker' within $timeoutSec s. The window shows:`n$((Get-Texts $hwnd) -join "`n")"
}

function Save-Shot($hwnd, $name) {
  try {
    $script:shot++
    $r = New-Object GevWin+RECT
    [void][GevWin]::GetWindowRect($hwnd, [ref]$r)
    $w = $r.Right - $r.Left; $h = $r.Bottom - $r.Top
    if ($w -le 0 -or $h -le 0) { return }
    $bmp = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $g.GetHdc()
    $ok = [GevWin]::PrintWindow($hwnd, $hdc, 2)
    $g.ReleaseHdc($hdc)
    if (-not $ok) { $g.CopyFromScreen($r.Left, $r.Top, 0, 0, $bmp.Size) }
    $g.Dispose()
    $file = Join-Path $OutDir ('{0:d2}-{1}.png' -f $script:shot, $name)
    $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
    if ($EchoImages) {
      $ms = New-Object System.IO.MemoryStream
      $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
      $ep = New-Object System.Drawing.Imaging.EncoderParameters 1
      $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]70)
      $bmp.Save($ms, $codec, $ep)
      Write-Host "::group::Screenshot $name"
      Write-Host "GEV-IMAGE-BEGIN $name"
      $b64 = [Convert]::ToBase64String($ms.ToArray())
      for ($i = 0; $i -lt $b64.Length; $i += 4000) { Write-Host $b64.Substring($i, [Math]::Min(4000, $b64.Length - $i)) }
      Write-Host "GEV-IMAGE-END $name"
      Write-Host "::endgroup::"
    }
    $bmp.Dispose()
  } catch {
    Write-Host "(could not capture a screenshot of '$name': $($_.Exception.Message))"
  }
}

function Assert-Shows($page, $texts, [string[]]$expected) {
  $all = $texts -join "`n"
  foreach ($e in $expected) {
    if ($all -notmatch [regex]::Escape($e)) { $script:problems += "$page page: '$e' is not shown" }
  }
}

function Show-Page($title, $texts) {
  Write-Host ''
  Write-Host "===== $title ====="
  $texts | Select-Object -Unique | ForEach-Object { Write-Host "  $_" }
}

function Click($hwnd, $pattern) {
  $b = Find-Button $hwnd $pattern
  if (-not $b) {
    $seen = (Get-Elements $hwnd | ForEach-Object { "$($_.Current.ControlType.ProgrammaticName) '$($_.Current.Name)'" }) -join "`n"
    throw "No button matching '$pattern'. The window has:`n$seen"
  }
  $b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}

function Assert-Installed($when) {
  $exe = Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Programs') -Filter "$ProductName.exe" -Recurse -Depth 1 -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $exe) { $script:problems += "${when}: $ProductName.exe is not under %LOCALAPPDATA%\Programs"; return }
  Write-Host "${when}: installed at $($exe.DirectoryName)"
  $desktop = Join-Path ([Environment]::GetFolderPath('Desktop')) "$ProductName.lnk"
  $menu = Join-Path ([Environment]::GetFolderPath('Programs')) "$ProductName.lnk"
  if (-not (Test-Path -LiteralPath $desktop)) { $script:problems += "${when}: no desktop shortcut" }
  if (-not (Test-Path -LiteralPath $menu)) { $script:problems += "${when}: no Start menu shortcut" }
  if (-not (Get-ChildItem $exe.DirectoryName -Filter 'Uninstall*.exe')) { $script:problems += "${when}: no uninstaller" }
}

# ---- 1. The wizard, page by page ---------------------------------------------
$started = Get-Date
$proc = Start-Process -FilePath $Installer -PassThru
$null = $proc.Handle  # keeps ExitCode readable after the process ends
$hwnd = Get-Window $proc
[void][GevWin]::SetForegroundWindow($hwnd)

$t = Wait-Page $hwnd "Welcome to $ProductName"
Show-Page 'Welcome' $t
Assert-Shows 'Welcome' $t @('Setup will install', 'No administrator rights are needed')
Save-Shot $hwnd 'welcome'
Click $hwnd '^Next'

$t = Wait-Page $hwnd 'License Agreement'
Show-Page 'License' ($t | ForEach-Object { if ($_.Length -gt 300) { $_.Substring(0, 300) + ' [...]' } else { $_ } })
Assert-Shows 'License' $t @('MIT License')
Save-Shot $hwnd 'license'
Click $hwnd '^I Agree'

$t = Wait-Page $hwnd 'Before you install'
Show-Page 'Before you install' $t
Assert-Shows 'Before you install' $t @('Location', (Join-Path $env:LOCALAPPDATA 'Programs'), 'Disk space', 'MB', 'Also adds', 'Internet', 'No API keys are needed', 'Updates', 'Time')
Save-Shot $hwnd 'before-you-install'
Click $hwnd '^Install'

$installStart = Get-Date
Start-Sleep -Seconds 4
Save-Shot $hwnd 'installing'
$deadline = (Get-Date).AddMinutes(20)
while ($true) {
  if ($proc.HasExited) { throw "The installer exited (code $($proc.ExitCode)) while installing." }
  $next = Find-Button $hwnd '^Next'
  if ($next -and $next.Current.IsEnabled) { break }
  if ((Get-Date) -gt $deadline) { throw "Installing did not finish within 20 minutes. The window shows:`n$((Get-Texts $hwnd) -join "`n")" }
  Start-Sleep -Seconds 2
}
$installSeconds = [int]((Get-Date) - $installStart).TotalSeconds
$t = Get-Texts $hwnd
Show-Page "Installing (finished after $installSeconds s)" $t
Assert-Shows 'Installing' $t @("Installing $ProductName", 'Location:', 'Step 1 of 3', 'Step 2 of 3', 'Step 3 of 3', 'is installed. Click Next to finish.')
Save-Shot $hwnd 'installed-log'
Click $hwnd '^Next'

$t = Wait-Page $hwnd "$ProductName is installed"
Show-Page 'Finish' $t
Assert-Shows 'Finish' $t @('Start menu', 'POWER UP', 'keeps itself up to date', "Start $ProductName now", 'guide')
Save-Shot $hwnd 'finish'
# Leave the app closed: the smoke tests start it separately.
$run = Find-Button $hwnd "^Start $([regex]::Escape($ProductName)) now"
if ($run) {
  $toggle = $run.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
  if ($toggle.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On) { $toggle.Toggle() }
}
Click $hwnd '^Finish'
if (-not $proc.WaitForExit(60000)) { throw 'The installer did not close after Finish.' }
if ($proc.ExitCode -ne 0) { $script:problems += "The wizard exited with code $($proc.ExitCode)" }
Assert-Installed 'After the wizard'
$wizardSeconds = [int]((Get-Date) - $started).TotalSeconds

# ---- 2. A silent update over that install, as the app's updater runs it ------
$silentStart = Get-Date
$silent = Start-Process -FilePath $Installer -ArgumentList '--updated', '/S' -PassThru
$null = $silent.Handle
$sawWindow = $false
while (-not $silent.WaitForExit(500)) {
  $silent.Refresh()
  if ($silent.MainWindowHandle -ne [IntPtr]::Zero) { $sawWindow = $true }
  if (((Get-Date) - $silentStart).TotalMinutes -gt 20) { $silent.Kill(); throw 'The silent update did not finish within 20 minutes.' }
}
$silentSeconds = [int]((Get-Date) - $silentStart).TotalSeconds
if ($silent.ExitCode -ne 0) { $script:problems += "The silent update exited with code $($silent.ExitCode)" }
if ($sawWindow) { $script:problems += 'The silent update showed a window' }
Assert-Installed 'After the silent update'

Write-Host ''
Write-Host "Wizard: $wizardSeconds s in total, of which installing took $installSeconds s. Silent update: $silentSeconds s."
if ($env:GITHUB_STEP_SUMMARY) {
  @(
    '### Installer walkthrough',
    "- Wizard pages shown: Welcome, License, Before you install, Installing (with log), Finish",
    "- Installing took $installSeconds s; a silent update over it took $silentSeconds s",
    "- Problems: $(if ($script:problems) { $script:problems -join '; ' } else { 'none' })"
  ) | Add-Content -Path $env:GITHUB_STEP_SUMMARY
}
if ($script:problems) {
  $script:problems | ForEach-Object { Write-Host "::error::$_" }
  exit 1
}
Write-Host 'Installer walkthrough passed.'
