# Throwaway: installs Ghost on GitHub's Windows as a person does, through its wizard, with a picture of every page; opens it;
# puts the installer over the installed copy; and takes it away again through the uninstaller.
param([Parameter(Mandatory)] [string] $Installer, [Parameter(Mandatory)] [string] $Out)
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type @'
using System; using System.Runtime.InteropServices;
public class Win { [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); }
'@
[void][Win]::SetProcessDPIAware()
New-Item -ItemType Directory -Force $Out | Out-Null
function Say([string] $line) { Write-Host $line; Add-Content -Path "$Out\windows.txt" -Value $line -Encoding utf8 }
function Shot([string] $name, $window = $null) {
  $area = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  if ($window) { $r = $window.Current.BoundingRectangle; if ($r.Width -gt 50) { $area = New-Object System.Drawing.Rectangle ([int]$r.X), ([int]$r.Y), ([int]$r.Width), ([int]$r.Height) } }
  $picture = New-Object System.Drawing.Bitmap $area.Width, $area.Height
  $pen = [System.Drawing.Graphics]::FromImage($picture); $pen.CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size); $pen.Dispose()
  $picture.Save("$Out\$name.png"); $picture.Dispose()
}
$auto = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
function WindowOf([int[]] $ids) {
  $all = $auto::RootElement.FindAll($scope::Children, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($one in $all) { if ($ids -contains $one.Current.ProcessId -and $one.Current.BoundingRectangle.Width -gt 100) { return $one } }
}
function Parts($window) { $window.FindAll($scope::Descendants, [System.Windows.Automation.Condition]::TrueCondition) }
function Tell($window) {
  foreach ($part in (Parts $window)) {
    $kind = $part.Current.ControlType.ProgrammaticName -replace 'ControlType\.', ''
    if ($part.Current.Name -and $kind -in 'Text', 'Button', 'CheckBox', 'RadioButton', 'Edit') { Say "    ${kind}: $($part.Current.Name -replace '\s+', ' ')$(if (-not $part.Current.IsEnabled) { ' (off)' })" }
  }
}
function Press($window, [string[]] $names) {
  foreach ($part in (Parts $window)) {
    if ($part.Current.ControlType -ne [System.Windows.Automation.ControlType]::Button -or -not $part.Current.IsEnabled) { continue }
    $name = $part.Current.Name -replace '&', ''
    foreach ($wanted in $names) { if ($name -like $wanted) { $part.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); return $name } }
  }
}
function Walk([System.Diagnostics.Process] $process, [string] $label, [string[]] $order, [int] $most = 14) {
  $page = 0; $last = ''
  for ($turn = 0; $turn -lt 240 -and $page -lt $most; $turn += 1) {
    Start-Sleep -Milliseconds 500
    $ids = @($process.Id) + @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($process.Id)" | ForEach-Object ProcessId) + @(Get-Process | Where-Object { $_.ProcessName -like 'Un*' -or $_.ProcessName -like 'Au_*' } | ForEach-Object Id)
    $window = WindowOf $ids
    if (-not $window) { if ($process.HasExited -and $turn -gt 6) { Say "  $label ended with $($process.ExitCode)"; return }; continue }
    $texts = (@(Parts $window) | Where-Object { $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Text } | ForEach-Object { $_.Current.Name }) -join ' / '
    $buttons = (@(Parts $window) | Where-Object { $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button } | ForEach-Object { "$($_.Current.Name)$($_.Current.IsEnabled)" }) -join ' '
    if ("$texts|$buttons" -eq $last) { continue }
    $last = "$texts|$buttons"; $page += 1
    [void][Win]::SetForegroundWindow([IntPtr]$window.Current.NativeWindowHandle); Start-Sleep -Milliseconds 500
    Shot "$label-$page" $window
    Say "  $label page ${page}: $($window.Current.Name)"; Tell $window
    $pressed = Press $window $order
    if ($pressed) { Say "    pressed $pressed" }
    if ($pressed -like '*Finish*' -or $pressed -like 'Close') { Start-Sleep 2; return }
  }
  Say "  $label stopped after $page pages"
}
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
Say "$((Get-CimInstance Win32_OperatingSystem).Caption), screen $($screen.Width)x$($screen.Height)"
Say "installing $(Split-Path $Installer -Leaf)"
$setup = Start-Process $Installer -PassThru
Walk $setup 'setup' @('*Next*', '*Install*', '*Finish*')
$folder = Join-Path $env:LOCALAPPDATA 'Ghost'
Say "in ${folder}: $((Get-ChildItem $folder -ErrorAction SilentlyContinue | ForEach-Object Name) -join ', ')"
foreach ($at in 4, 6, 12) {
  Start-Sleep $at; $app = Get-Process ghost -ErrorAction SilentlyContinue | Select-Object -First 1
  Say "the app runs: $([bool]$app)"; Shot "app-screen-$at"
  if ($app) { $window = WindowOf @($app.Id); if ($window) { Shot "app-window-$at" $window; Say "  window '$($window.Current.Name)' $($window.Current.BoundingRectangle.Width)x$($window.Current.BoundingRectangle.Height)" } }
}
if (-not $app) { $app = Start-Process "$folder\ghost.exe" -PassThru; Start-Sleep 15; Shot 'app-started-by-hand' }
Say 'its entry in the list of apps:'
Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Ghost' -ErrorAction SilentlyContinue | Select-Object DisplayName, DisplayVersion, Publisher, DisplayIcon, InstallLocation, EstimatedSize, URLInfoAbout | Format-List | Out-String | ForEach-Object { Say $_.Trim() }
$shell = New-Object -ComObject WScript.Shell
foreach ($place in "$env:APPDATA\Microsoft\Windows\Start Menu\Programs", [Environment]::GetFolderPath('Desktop')) {
  Get-ChildItem $place -Recurse -Filter '*host*.lnk' -ErrorAction SilentlyContinue | ForEach-Object { $link = $shell.CreateShortcut($_.FullName); Say "shortcut $($_.FullName) > $($link.TargetPath), icon $($link.IconLocation)" }
}
Get-Item "$folder\ghost.exe" | ForEach-Object { $v = $_.VersionInfo; Say "ghost.exe: $($v.ProductName) | $($v.FileDescription) | $($v.CompanyName) | $($v.LegalCopyright) | $($v.FileVersion)" }
foreach ($file in "$folder\ghost.exe", "$folder\uninstall.exe", $Installer) { $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($file); $icon.ToBitmap().Save("$Out\icon-$([IO.Path]::GetFileNameWithoutExtension($file) -replace '[^a-zA-Z]', '').png") }
Get-Process ghost -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.Id -Force }
Start-Sleep 3
Say 'the installer once more, over the installed copy'
$again = Start-Process $Installer -PassThru
Walk $again 'again' @('*Next*', '*Install*', '*Finish*')
Start-Sleep 8; Shot 'again-screen'
Get-Process ghost -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.Id -Force }
Start-Sleep 2
Say 'away again'
$data = Join-Path $env:LOCALAPPDATA 'dev.onghost.desktop'
Say "its data before: $(Test-Path $data)"
$gone = Start-Process "$folder\uninstall.exe" -PassThru
Walk $gone 'away' @('*Uninstall*', '*Next*', '*Finish*', 'Close', 'Yes', 'OK')
Start-Sleep 4; Shot 'away-screen'
Say "the program is gone: $(-not (Test-Path "$folder\ghost.exe")); its data is gone: $(-not (Test-Path $data)); its entry is gone: $(-not (Test-Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Ghost'))"
exit 0
