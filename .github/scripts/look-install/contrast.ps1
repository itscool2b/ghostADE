# Throwaway, for GitHub's Windows only: turns Windows' high contrast on and says which colours it has now; takes pictures of the screen.
#   contrast.ps1 -Do on -Theme hcblack|hcwhite|hc1|hc2      contrast.ps1 -Do shot -File x.png      contrast.ps1 -Do front
param([Parameter(Mandatory)] [string] $Do, [string] $Theme = 'hcblack', [string] $File = '')
$ErrorActionPreference = 'Continue'
if (-not $env:GITHUB_ACTIONS) { throw 'only on GitHub' }
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class C {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct High { public int Size; public int Flags; public string Scheme; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool SystemParametersInfo(uint a, uint p, ref High h, uint f);
  [DllImport("user32.dll")] public static extern int GetSysColor(int i);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int how);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int t, bool paint);
  public static string Off() { var h = new High(); h.Size = Marshal.SizeOf(typeof(High)); h.Flags = 0x7E; bool ok = SystemParametersInfo(0x43, (uint)h.Size, ref h, 3); return "asked for none: " + ok; }
  public static string On(string scheme) { var h = new High(); h.Size = Marshal.SizeOf(typeof(High)); h.Flags = 0x7F; h.Scheme = scheme; bool ok = SystemParametersInfo(0x43, (uint)h.Size, ref h, 3); return "asked for " + scheme + ": " + ok + " " + Marshal.GetLastWin32Error(); }
  public static string Is() { var h = new High(); h.Size = Marshal.SizeOf(typeof(High)); SystemParametersInfo(0x42, (uint)h.Size, ref h, 0); string s = "high contrast " + ((h.Flags & 1) == 1 ? "on" : "off") + " (" + h.Scheme + ")"; foreach (int i in new[] { 5, 8, 13, 14, 15, 18, 17, 26 }) { int c = GetSysColor(i); s += " " + i + "=#" + (c & 255).ToString("x2") + ((c >> 8) & 255).ToString("x2") + ((c >> 16) & 255).ToString("x2"); } return s; }
}
'@
[void][C]::SetProcessDPIAware()
if ($Do -eq 'on') {
  $folder = Join-Path $env:WINDIR 'Resources\Ease of Access Themes'
  (Get-ChildItem $folder -ErrorAction SilentlyContinue | ForEach-Object Name) -join ' '
  $path = Join-Path $folder "$Theme.theme"
  if (Test-Path $path) { Start-Process $path; Start-Sleep 9; Get-Process SystemSettings, ApplicationFrameHost -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue }
  [C]::Is()
  if (-not [System.Windows.Forms.SystemInformation]::HighContrast) { [C]::On($(if ($Theme -eq 'hcwhite') { 'High Contrast White' } else { 'High Contrast Black' })); Start-Sleep 6; [C]::Is() }
  exit 0
}
if ($Do -eq 'off') {
  Start-Process (Join-Path $env:WINDIR 'Resources\Themes\aero.theme'); Start-Sleep 9
  Get-Process SystemSettings, ApplicationFrameHost -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  if ([C]::Is() -match 'contrast on') { [C]::Off(); Start-Sleep 6 }
  [C]::Is(); exit 0
}
if ($Do -eq 'size') {
  $app = @(Get-Process ghost -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })[0]
  if (-not $app) { 'no window'; exit 1 }
  [void][C]::MoveWindow($app.MainWindowHandle, 120, 40, 1100, 760, $true); Start-Sleep -Milliseconds 700
  # A picture in the middle of a window growing in one step: what stands where the page has not been drawn yet.
  [void][C]::MoveWindow($app.MainWindowHandle, 120, 40, 1700, 960, $true)
}
if ($Do -eq 'front') {
  $app = @(Get-Process ghost -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })[0]
  if (-not $app) { 'no window'; exit 1 }
  [void][C]::ShowWindow($app.MainWindowHandle, 9); [void][C]::SetForegroundWindow($app.MainWindowHandle); "in front: $($app.MainWindowTitle)"; exit 0
}
$a = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$b = New-Object System.Drawing.Bitmap $a.Width, $a.Height; $g = [System.Drawing.Graphics]::FromImage($b)
$g.CopyFromScreen($a.Location, [System.Drawing.Point]::Empty, $a.Size); $b.Save($File); exit 0
