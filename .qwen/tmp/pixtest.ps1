$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class Win3 {
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
}
"@
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

$tmp = 'C:\_prog\PrtScPl\.qwen\tmp'

function Shot([string]$path) {
  $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $bmp = New-Object System.Drawing.Bitmap $vs.Width, $vs.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($vs.X, $vs.Y, 0, 0, $bmp.Size)
  $g.Dispose()
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

Shot "$tmp\before.png"

$env:PRTSCPL_TEST_TRAY = '1'
$p = Start-Process -FilePath 'C:\_prog\PrtScPl\src-tauri\target\release\prtscpl.exe' -PassThru
Start-Sleep -Seconds 5

$script:menu = [IntPtr]::Zero
$script:targetPid = $p.Id
$cb = [Win3+EnumProc]{
  param($h, $l)
  $procId = 0
  [Win3]::GetWindowThreadProcessId($h, [ref]$procId) | Out-Null
  if ($procId -eq $script:targetPid) {
    $c = New-Object System.Text.StringBuilder 256
    [Win3]::GetClassName($h, $c, 256) | Out-Null
    if ($c.ToString() -eq 'Tauri Window') { $script:menu = $h }
  }
  return $true
}
[Win3]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null

if ($script:menu -eq [IntPtr]::Zero) {
  Write-Host 'MENU WINDOW NOT FOUND'
  Stop-Process -Id $p.Id -Force
  exit 1
}

$r = New-Object Win3+RECT
[Win3]::GetWindowRect($script:menu, [ref]$r) | Out-Null
$ex = [Win3]::GetWindowLong($script:menu, -20)
Write-Host ("menu hwnd={0} rect=({1},{2})-({3},{4}) exstyle=0x{5:X8} visible={6}" -f $script:menu, $r.L, $r.T, $r.R, $r.B, $ex, [Win3]::IsWindowVisible($script:menu))

$ccb = [Win3+EnumProc]{
  param($h, $l)
  $c = New-Object System.Text.StringBuilder 256
  [Win3]::GetClassName($h, $c, 256) | Out-Null
  $cex = [Win3]::GetWindowLong($h, -20)
  $cr = New-Object Win3+RECT
  [Win3]::GetWindowRect($h, [ref]$cr) | Out-Null
  Write-Host ("  child hwnd={0} class={1} exstyle=0x{2:X8} rect=({3},{4})-({5},{6})" -f $h, $c, $cex, $cr.L, $cr.T, $cr.R, $cr.B)
  return $true
}
[Win3]::EnumChildWindows($script:menu, $ccb, [IntPtr]::Zero) | Out-Null

Shot "$tmp\after.png"

$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmpB = [System.Drawing.Bitmap]::FromFile("$tmp\before.png")
$bmpA = [System.Drawing.Bitmap]::FromFile("$tmp\after.png")

function Px($bmp, [int]$x, [int]$y) {
  $c = $bmp.GetPixel($x - $vs.X, $y - $vs.Y)
  return ('{0},{1},{2}' -f $c.R, $c.G, $c.B)
}

$names = @('TL+1', 'TR-1', 'BL+1', 'BR-1', 'TL+6', 'center')
$xs = @(($r.L + 1), ($r.R - 2), ($r.L + 1), ($r.R - 2), ($r.L + 6), (($r.L + $r.R) / 2))
$ys = @(($r.T + 1), ($r.T + 1), ($r.B - 2), ($r.B - 2), ($r.T + 6), (($r.T + $r.B) / 2))
for ($i = 0; $i -lt $names.Count; $i++) {
  Write-Host ("{0}: before=({1}) after=({2})" -f $names[$i], (Px $bmpB $xs[$i] $ys[$i]), (Px $bmpA $xs[$i] $ys[$i]))
}

$m = 30
$cx = [Math]::Max(0, $r.L - $m); $cy = [Math]::Max(0, $r.T - $m)
$cw = [Math]::Min($bmpA.Width - $cx, ($r.R - $r.L) + 2 * $m)
$ch = [Math]::Min($bmpA.Height - $cy, ($r.B - $r.T) + 2 * $m)
$rect = New-Object System.Drawing.Rectangle $cx, $cy, $cw, $ch
$cropA = $bmpA.Clone($rect, $bmpA.PixelFormat)
$cropA.Save("$tmp\crop-after.png", [System.Drawing.Imaging.ImageFormat]::Png)
$cropB = $bmpB.Clone($rect, $bmpB.PixelFormat)
$cropB.Save("$tmp\crop-before.png", [System.Drawing.Imaging.ImageFormat]::Png)
$cropA.Dispose(); $cropB.Dispose()
$bmpA.Dispose(); $bmpB.Dispose()

Stop-Process -Id $p.Id -Force
Remove-Item Env:\PRTSCPL_TEST_TRAY
Write-Host 'DONE'
