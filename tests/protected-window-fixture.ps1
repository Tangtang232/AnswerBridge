param([Parameter(Mandatory=$true)][string]$StatePath,[Parameter(Mandatory=$true)][string]$StopPath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public class CaptureFixture : Form {
  [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
  [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);
  protected override bool ShowWithoutActivation { get { return true; } }
  public CaptureFixture() {
    Text = "AnswerBridge protected capture fixture";
    StartPosition = FormStartPosition.Manual;
    Bounds = new Rectangle(-20000, -20000, 400, 300);
    FormBorderStyle = FormBorderStyle.None;
    ShowInTaskbar = false;
    BackColor = Color.FromArgb(20, 180, 80);
  }
  protected override void OnPaint(PaintEventArgs e) {
    base.OnPaint(e);
    using (var brush = new SolidBrush(Color.FromArgb(220, 40, 20))) e.Graphics.FillRectangle(brush, 20, 20, 100, 80);
  }
}
'@
$form = New-Object CaptureFixture
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 100
$timer.add_Tick({
  if (Test-Path -LiteralPath ($StatePath+'.unprotect')) {
    [CaptureFixture]::SetWindowDisplayAffinity($form.Handle,0) | Out-Null
    Remove-Item -LiteralPath ($StatePath+'.unprotect')
  }
  if (Test-Path -LiteralPath ($StatePath+'.protect')) {
    [CaptureFixture]::SetWindowDisplayAffinity($form.Handle,17) | Out-Null
    Remove-Item -LiteralPath ($StatePath+'.protect')
  }
  if (Test-Path -LiteralPath $StopPath) { [CaptureFixture]::SetWindowDisplayAffinity($form.Handle,17) | Out-Null; $form.Close() }
})
$form.add_Shown({
  $ok = [CaptureFixture]::SetWindowDisplayAffinity($form.Handle,0)
  [uint32]$affinityValue = 0
  [CaptureFixture]::GetWindowDisplayAffinity($form.Handle,[ref]$affinityValue) | Out-Null
  $rect = $form.Bounds
  $state = @{ hwnd=('0x{0:x}' -f $form.Handle.ToInt64()); pid=$PID; executablePath=(Get-Process -Id $PID).Path; affinity=$affinityValue; setSucceeded=$ok; x=$rect.X; y=$rect.Y; width=$rect.Width; height=$rect.Height }
  [System.IO.File]::WriteAllText($StatePath,($state | ConvertTo-Json -Compress),[System.Text.UTF8Encoding]::new($false))
  $timer.Start()
})
try { [System.Windows.Forms.Application]::Run($form) } finally { $timer.Dispose(); $form.Dispose() }
