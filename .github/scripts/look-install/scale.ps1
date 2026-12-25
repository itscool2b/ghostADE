# Throwaway: Ghost installed on GitHub's Windows, open while the screen's scale changes, as when its window goes to a second screen
# of another scale. A picture at every scale, the window's own size and dots per inch, and the two icons it hands to Windows.
param([Parameter(Mandatory)] [string] $Installer, [Parameter(Mandatory)] [string] $Out)
$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public class Win {
  public delegate bool Each(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct Box { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct Mode {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Device; public short SpecVersion, DriverVersion, Size, DriverExtra; public int Fields;
    public int X, Y, Orientation, FixedOutput; public short Color, Duplex, YResolution, TTOption, Collate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Form; public short LogPixels; public int Bits, Width, Height, Flags, Frequency, A, B, C, D, E, F, G, H; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettings(string d, int n, ref Mode m);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettings(ref Mode m, int flags);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint action, int param, IntPtr v, uint ini);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll")] public static extern int GetSystemMetricsForDpi(int i, uint dpi);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Box b);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out Box b);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint t, out IntPtr r);
  public static IntPtr Find(int id) {
    IntPtr found = IntPtr.Zero; int most = 0;
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); Box b; GetWindowRect(h, out b); int area = (b.Right - b.Left) * (b.Bottom - b.Top); if (p == id && IsWindowVisible(h) && area > most) { most = area; found = h; } return true; }, IntPtr.Zero);
    return found;
  }
  public static string Resolution(int width, int height) {
    var all = new List<string>(); var m = new Mode(); m.Size = (short)Marshal.SizeOf(typeof(Mode));
    for (int n = 0; EnumDisplaySettings(null, n, ref m); n++) {
      string one = m.Width + "x" + m.Height; if (!all.Contains(one)) all.Add(one);
      if (m.Width == width && m.Height == height) { int r = ChangeDisplaySettings(ref m, 0); return "asked for " + one + ": " + r; }
    }
    return "there are only " + string.Join(" ", all.ToArray());
  }
}
'@
[void][Win]::SetThreadDpiAwarenessContext([IntPtr](-4))
New-Item -ItemType Directory -Force $Out | Out-Null
function Say([string] $line) { Write-Host $line; Add-Content -Path "$Out\scale.txt" -Value $line -Encoding utf8 }
function Shot([string] $name) {
  $width = [Win]::GetSystemMetrics(0); $height = [Win]::GetSystemMetrics(1)
  $picture = New-Object System.Drawing.Bitmap $width, $height
  $pen = [System.Drawing.Graphics]::FromImage($picture); $pen.CopyFromScreen(0, 0, 0, 0, (New-Object System.Drawing.Size $width, $height)); $pen.Dispose()
  $picture.Save("$Out\$name.png"); $picture.Dispose()
}
foreach ($size in @(2560, 1440), @(1920, 1080), @(1920, 1200), @(1600, 1200)) { $answer = [Win]::Resolution($size[0], $size[1]); Say $answer; if ($answer -like '*: 0') { break } }
Start-Sleep 3
Say "screen $([Win]::GetSystemMetrics(0))x$([Win]::GetSystemMetrics(1))"
$setup = Start-Process $Installer -ArgumentList '/S' -PassThru -Wait; Say "installed: $($setup.ExitCode)"
Get-Process ghost -ErrorAction SilentlyContinue | Stop-Process -Force
$app = Start-Process "$env:LOCALAPPDATA\Ghost\ghost.exe" -PassThru
Start-Sleep 14
$window = [Win]::Find($app.Id); [void][Win]::SetForegroundWindow($window)
(New-Object -ComObject Shell.Application).ToggleDesktop | Out-Null
Start-Sleep 1; [void][Win]::SetForegroundWindow($window)
$turn = 0
foreach ($step in 0, 1, 2, 3, 1, 0) {
  $turn += 1
  $set = [Win]::SystemParametersInfo(0x009F, $step, [IntPtr]::Zero, 1)
  Start-Sleep 5
  $dpi = [Win]::GetDpiForWindow($window); $box = New-Object Win+Box; [void][Win]::GetWindowRect($window, [ref]$box); $in = New-Object Win+Box; [void][Win]::GetClientRect($window, [ref]$in)
  Say "step $step ($set): $([math]::Round($dpi / 0.96)) percent, window $($box.Right - $box.Left)x$($box.Bottom - $box.Top) at $($box.Left),$($box.Top), page $([math]::Round($in.Right * 96 / $dpi))x$([math]::Round($in.Bottom * 96 / $dpi)) css, small icons here are $([Win]::GetSystemMetricsForDpi(49, $dpi)), large $([Win]::GetSystemMetricsForDpi(11, $dpi))"
  foreach ($kind in 0, 1, 2) {
    $icon = [IntPtr]::Zero; [void][Win]::SendMessageTimeout($window, 0x007F, [IntPtr]$kind, [IntPtr][int]$dpi, 2, 2000, [ref]$icon)
    if ($icon -ne [IntPtr]::Zero) { $made = [System.Drawing.Icon]::FromHandle($icon); Say "    icon of kind ${kind}: $($made.Width)x$($made.Height)"; $made.ToBitmap().Save("$Out\$turn-icon-$kind.png") }
  }
  Shot "$turn-$([math]::Round($dpi / 0.96))"
}
Say "the app still runs: $(-not $app.HasExited)"
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}'); Start-Sleep 4; Shot 'after-enter'
exit 0
