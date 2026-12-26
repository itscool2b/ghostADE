# What the window of Ghost holds, as a screen reader is told it, and a press on one of its buttons.
#   uia.ps1 -Do words|buttons|press [-Name "Use the new look"] [-Wait 20]
param([string]$Do, [string]$Name = "", [int]$Wait = 20)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class H { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); }'
[void][H]::SetProcessDPIAware()
$scope = [System.Windows.Automation.TreeScope]
$auto = [System.Windows.Automation.AutomationElement]
$types = [System.Windows.Automation.ControlType]
function Find-Parts($type) {
  $ids = @(Get-Process ghost -ErrorAction SilentlyContinue | ForEach-Object Id)
  $all = @()
  foreach ($window in $auto::RootElement.FindAll($scope::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
    if ($ids -notcontains $window.Current.ProcessId) { continue }
    foreach ($kind in $type) {
      $like = New-Object System.Windows.Automation.PropertyCondition($auto::ControlTypeProperty, $kind)
      foreach ($part in $window.FindAll($scope::Descendants, $like)) { $all += $part }
    }
  }
  return $all
}
$end = (Get-Date).AddSeconds($Wait)
if ($Do -eq "press") {
  while ((Get-Date) -lt $end) {
    foreach ($part in (Find-Parts @($types::Button, $types::RadioButton, $types::Hyperlink))) {
      if (-not $part.Current.Name.StartsWith($Name) -or $part.Current.IsOffscreen) { continue }
      $box = $part.Current.BoundingRectangle
      $invoke = $null
      if ($part.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) { $invoke.Invoke(); $how = "invoked" }
      else { [void][H]::SetCursorPos([int]($box.X + $box.Width / 2), [int]($box.Y + $box.Height / 2)); [H]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [H]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero); $how = "clicked" }
      "$how '$($part.Current.Name)' at $([int]$box.X), $([int]$box.Y), $([int]$box.Width) by $([int]$box.Height)"
      exit 0
    }
    Start-Sleep -Milliseconds 400
  }
  "nothing called '$Name'"
  exit 1
}
$wanted = if ($Do -eq "buttons") { @($types::Button) } else { @($types::Text) }
while ((Get-Date) -lt $end) {
  $names = @(Find-Parts $wanted | Where-Object { -not $_.Current.IsOffscreen } | ForEach-Object { $_.Current.Name } | Where-Object { $_ } | Select-Object -Unique)
  if ($names.Count -gt 3) { ($names -join " | "); exit 0 }
  Start-Sleep -Milliseconds 500
}
"no words"
exit 1
