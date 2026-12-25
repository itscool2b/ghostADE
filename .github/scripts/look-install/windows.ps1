# Throwaway: installs Ghost on GitHub's Windows as a person does, through its wizard, with a picture of every page; opens it;
# puts the installer over the installed copy; and takes it away again through the uninstaller.
param([Parameter(Mandatory)] [string] $Installer, [Parameter(Mandatory)] [string] $Out)
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public class Part { public IntPtr Handle; public string Kind; public string Text; public bool On; public bool Shown; public int Style; }
public class Win {
  public delegate bool Each(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct Box { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, Each f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, StringBuilder l, uint f, uint t, out IntPtr r);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Box b);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static string Text(IntPtr h) { var s = new StringBuilder(2000); IntPtr r; SendMessageTimeout(h, 0x000D, (IntPtr)2000, s, 2, 2000, out r); return s.ToString(); }
  public static string Kind(IntPtr h) { var s = new StringBuilder(200); GetClassName(h, s, 200); return s.ToString(); }
  public static IntPtr[] Windows(int[] ids) {
    var all = new List<IntPtr>();
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); Box b; GetWindowRect(h, out b); if (Array.IndexOf(ids, (int)p) >= 0 && IsWindowVisible(h) && b.Right - b.Left > 100 && b.Bottom - b.Top > 60) all.Add(h); return true; }, IntPtr.Zero);
    return all.ToArray();
  }
  public static Part[] Parts(IntPtr w) {
    var all = new List<Part>();
    EnumChildWindows(w, (h, l) => { all.Add(new Part { Handle = h, Kind = Kind(h), Text = Text(h), On = IsWindowEnabled(h), Shown = IsWindowVisible(h), Style = GetWindowLong(h, -16) }); return true; }, IntPtr.Zero);
    return all.ToArray();
  }
}
'@
[void][Win]::SetProcessDPIAware()
New-Item -ItemType Directory -Force $Out | Out-Null
function Say([string] $line) { Write-Host $line; Add-Content -Path "$Out\windows.txt" -Value $line -Encoding utf8 }
function Shot([string] $name, [IntPtr] $window = [IntPtr]::Zero) {
  $area = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  if ($window -ne [IntPtr]::Zero) {
    $box = New-Object Win+Box
    if ([Win]::GetWindowRect($window, [ref]$box) -and $box.Right - $box.Left -gt 50) {
      $area = [System.Drawing.Rectangle]::Intersect($area, [System.Drawing.Rectangle]::FromLTRB($box.Left, $box.Top, $box.Right, $box.Bottom))
    }
  }
  $picture = New-Object System.Drawing.Bitmap $area.Width, $area.Height
  $pen = [System.Drawing.Graphics]::FromImage($picture); $pen.CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size); $pen.Dispose()
  $picture.Save("$Out\$name.png"); $picture.Dispose()
}
function WindowOf([int[]] $ids) { @([Win]::Windows($ids)) | Select-Object -First 1 }
function Tell([IntPtr] $window) {
  foreach ($part in [Win]::Parts($window)) {
    if ($part.Shown -and $part.Text) { Say "    $($part.Kind): $($part.Text -replace '\s+', ' ')$(if (-not $part.On) { ' (off)' })" }
  }
}
function Press([IntPtr] $window, [string[]] $names) {
  $buttons = @([Win]::Parts($window) | Where-Object { $_.Kind -eq 'Button' -and $_.On -and $_.Shown })
  foreach ($wanted in $names) {
    foreach ($part in $buttons) {
      $name = $part.Text -replace '&', ''
      if ($name -like $wanted) { [void][Win]::PostMessage($part.Handle, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero); return $name }
    }
  }
}
function Walk([System.Diagnostics.Process] $process, [string] $label, [string[]] $order, [int] $most = 16) {
  $page = 0; $last = ''; $began = Get-Date
  while (((Get-Date) - $began).TotalSeconds -lt 240 -and $page -lt $most) {
    Start-Sleep -Milliseconds 400
    $ids = @($process.Id) + @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($process.Id)" | ForEach-Object ProcessId) + @(Get-Process | Where-Object { $_.ProcessName -like 'Un*' -or $_.ProcessName -like 'Au_*' } | ForEach-Object Id)
    $window = WindowOf $ids
    if (-not $window) { if ($process.HasExited -and ((Get-Date) - $began).TotalSeconds -gt 6) { Say "  $label ended with $($process.ExitCode)"; return }; continue }
    $now = (@([Win]::Parts($window)) | Where-Object { $_.Shown -and $_.Kind -in 'Static', 'Button' -and $_.Text -notmatch '^(Extract|Delete|Remove folder|Create|Output|Execut|Skipped|Error opening)' } | ForEach-Object { "$($_.Text)$($_.On)" }) -join ' / '
    if ($now -eq $last) { continue }
    $last = $now; $page += 1
    [void][Win]::SetForegroundWindow($window); Start-Sleep -Milliseconds 600
    Shot "$label-$page" $window
    Say "  $label page ${page}: $([Win]::Text($window)), $([int]((Get-Date) - $began).TotalSeconds) s"; Tell $window
    $pressed = Press $window $order
    if ($pressed) { Say "    pressed $pressed" }
    if ($pressed -like '*Finish*' -or $pressed -eq 'Close') {
      # A press sent to a dialog that is not in front can get lost: again, then the dialog's own command, until the page is gone.
      foreach ($try in 1..6) {
        Start-Sleep 2
        if ([Win]::Windows(@($ids)) -notcontains $window) { Say "    the wizard closed after $try"; return }
        [void][Win]::SetForegroundWindow($window)
        if ($try % 2) { [void][Win]::PostMessage($window, 0x0111, [IntPtr]1, [IntPtr]::Zero) } else { [void](Press $window $order) }
      }
      Say '    the wizard does not close'; return
    }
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
  if ($app) { $window = WindowOf @($app.Id); if ($window) { $box = New-Object Win+Box; [void][Win]::GetWindowRect($window, [ref]$box); Shot "app-window-$at" $window; Say "  window '$([Win]::Text($window))' $($box.Right - $box.Left)x$($box.Bottom - $box.Top)" } }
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
