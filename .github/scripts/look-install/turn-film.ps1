# Throwaway: films Ghost's window as the desktop composes it, while Windows itself changes its look or a button is pressed.
#   turn-film.ps1 -Do prepare                              a larger screen, transparency on, dark
#   turn-film.ps1 -Do backdrop -Ms 900000                  a loud desktop of our own behind everything
#   turn-film.ps1 -Do film -Out dir -Ms 3000 [-System light|dark -At 600] [-Press "Dark" -At 600] [-Points "x,y x,y"] [-Width 760]
param([Parameter(Mandatory)] [string] $Do, [string] $Out, [int] $Ms = 3000, [int] $At = 600, [string] $System = '', [string] $Press = '', [string] $Points = '700,14 120,700 60,860 480,500', [int] $Width = 760)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms, UIAutomationClient, UIAutomationTypes
Add-Type -ReferencedAssemblies System.Drawing, System.Windows.Forms @'
using System; using System.Collections.Generic; using System.Diagnostics; using System.Drawing; using System.Drawing.Imaging; using System.IO; using System.Runtime.InteropServices; using System.Threading; using System.Windows.Forms;
public static class T {
  public delegate bool Each(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct Box { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct Mode {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Device; public short SpecVersion, DriverVersion, Size, DriverExtra; public int Fields;
    public int X, Y, Orientation, FixedOutput; public short Color, Duplex, YResolution, TTOption, Collate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Form; public short LogPixels; public int Bits, Width, Height, Flags, Frequency, A, B, C, D, E, F, G, H; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettings(string d, int n, ref Mode m);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettings(ref Mode m, int flags);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out Box b, int size);
  [DllImport("dwmapi.dll")] static extern int DwmFlush();
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, string l, uint f, uint t, out IntPtr r);
  [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr d, int x, int y, int w, int h, IntPtr s, int sx, int sy, uint rop);
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
  public static string Larger(int width, int height) {
    var m = new Mode(); m.Size = (short)Marshal.SizeOf(typeof(Mode));
    for (int n = 0; EnumDisplaySettings(null, n, ref m); n++) if (m.Width == width && m.Height == height) return "asked for " + width + "x" + height + ": " + ChangeDisplaySettings(ref m, 0);
    return "no " + width + "x" + height;
  }
  public static IntPtr Find(int id) {
    IntPtr found = IntPtr.Zero; long most = 0;
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); Box b; if (p != id || !IsWindowVisible(h) || DwmGetWindowAttribute(h, 9, out b, 16) != 0) return true; long area = (long)(b.Right - b.Left) * (b.Bottom - b.Top); if (area > most) { most = area; found = h; } return true; }, IntPtr.Zero);
    return found;
  }
  public static Box Bounds(IntPtr h) { Box b; DwmGetWindowAttribute(h, 9, out b, 16); return b; }
  public static void Turn(bool light) {
    using (var key = Microsoft.Win32.Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")) { key.SetValue("AppsUseLightTheme", light ? 1 : 0); key.SetValue("SystemUsesLightTheme", light ? 1 : 0); key.SetValue("EnableTransparency", 1); }
    IntPtr r; for (int i = 0; i < 3; i++) SendMessageTimeout(new IntPtr(0xffff), 0x001A, IntPtr.Zero, "ImmersiveColorSet", 2, 400, out r);
  }
  public static void Click(int x, int y) { SetCursorPos(x, y); mouse_event(2, 0, 0, 0, UIntPtr.Zero); mouse_event(4, 0, 0, 0, UIntPtr.Zero); }
  static string Hex(Color c) { return "#" + c.R.ToString("x2") + c.G.ToString("x2") + c.B.ToString("x2"); }
  public static string Film(int x, int y, int w, int h, int ms, int at, string system, int px, int py, string dir, int[] points) {
    var frames = new List<Bitmap>(); var times = new List<double>(); double acted = -1;
    IntPtr screen = GetDC(IntPtr.Zero); var clock = Stopwatch.StartNew(); Thread act = null;
    while (clock.ElapsedMilliseconds < ms) {
      if (act == null && clock.ElapsedMilliseconds >= at) { acted = clock.Elapsed.TotalMilliseconds; act = new Thread(() => { if (system != "") Turn(system == "light"); else Click(px, py); }); act.Start(); }
      DwmFlush();
      var b = new Bitmap(w, h, PixelFormat.Format32bppRgb);
      using (var g = Graphics.FromImage(b)) { IntPtr d = g.GetHdc(); BitBlt(d, 0, 0, w, h, screen, x, y, 0x00CC0020); g.ReleaseHdc(d); }
      times.Add(clock.Elapsed.TotalMilliseconds); frames.Add(b);
    }
    ReleaseDC(IntPtr.Zero, screen); Directory.CreateDirectory(dir);
    var text = new System.Text.StringBuilder(); text.AppendLine(frames.Count + " frames, acted at " + (int)acted + " ms"); string last = "";
    for (int i = 0; i < frames.Count; i++) {
      string line = ""; for (int k = 0; k + 1 < points.Length; k += 2) line += " " + Hex(frames[i].GetPixel(Math.Min(points[k], w - 1), Math.Min(points[k + 1], h - 1)));
      bool changes = line != last; if (changes) text.AppendLine("  " + ((int)(times[i] - acted)).ToString().PadLeft(6) + " ms " + line); last = line;
      if (times[i] > acted - 120 && times[i] < acted + 2200) frames[i].Save(Path.Combine(dir, i.ToString("000") + "-" + ((int)(times[i] - acted + 1000)).ToString("0000") + ".jpg"), ImageFormat.Jpeg);
      frames[i].Dispose();
    }
    return text.ToString();
  }
  public static void Backdrop(int ms) {
    var f = new Form { FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual, ShowInTaskbar = false, Bounds = Screen.PrimaryScreen.Bounds };
    f.Paint += (s, e) => { var r = new Random(1); var g = e.Graphics; g.Clear(Color.FromArgb(240, 190, 20)); for (int i = 0; i < 160; i++) using (var b = new SolidBrush(Color.FromArgb(r.Next(256), r.Next(256), r.Next(256)))) g.FillRectangle(b, r.Next(f.Width), r.Next(f.Height), r.Next(60, 420), r.Next(60, 320)); };
    var t = new System.Windows.Forms.Timer { Interval = ms }; t.Tick += (s, e) => f.Close(); t.Start(); Application.Run(f);
  }
}
'@
[void][T]::SetThreadDpiAwarenessContext([IntPtr](-4))
if ($Do -eq 'prepare') {
  foreach ($size in @(1920, 1080), @(1920, 1200), @(1600, 1200)) { $said = [T]::Larger($size[0], $size[1]); $said; if ($said -like '*: 0') { break } }
  [T]::Turn($false); exit 0
}
if ($Do -eq 'backdrop') { [T]::Backdrop($Ms); exit 0 }
$app = @(Get-Process ghost -ErrorAction SilentlyContinue | Where-Object { [T]::Find($_.Id) -ne [IntPtr]::Zero })[0]
$window = [T]::Find($app.Id)
[void][T]::SetWindowPos($window, [IntPtr](-1), 60, 40, 1440, 900, 0x40); [void][T]::SetForegroundWindow($window); Start-Sleep -Milliseconds 500
$box = [T]::Bounds($window); $px = 0; $py = 0
if ($Press) {
  $auto = [System.Windows.Automation.AutomationElement]; $types = [System.Windows.Automation.ControlType]; $found = $null; $end = (Get-Date).AddSeconds(25)
  while (-not $found -and (Get-Date) -lt $end) {
    foreach ($kind in $types::RadioButton, $types::Button, $types::TabItem, $types::ListItem, $types::Hyperlink) {
      $like = New-Object System.Windows.Automation.PropertyCondition($auto::ControlTypeProperty, $kind)
      foreach ($part in $auto::FromHandle($window).FindAll([System.Windows.Automation.TreeScope]::Descendants, $like)) { if (-not $found -and $part.Current.Name.StartsWith($Press) -and -not $part.Current.IsOffscreen) { $found = $part } }
    }
    if (-not $found) { Start-Sleep -Milliseconds 400 }
  }
  if (-not $found) { "nothing called '$Press'"; exit 1 }
  $where = $found.Current.BoundingRectangle; $px = [int]($where.X + $where.Width / 2); $py = [int]($where.Y + $where.Height / 2)
  "'$($found.Current.Name)' at $px, $py"
}
$list = [int[]]($Points -split '[ ,]+'); $wide = [Math]::Min($Width, $box.Right - $box.Left)
[T]::Film($box.Left, $box.Top, $wide, $box.Bottom - $box.Top, $Ms, $At, $System, $px, $py, $Out, $list)
exit 0
