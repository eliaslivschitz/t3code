param(
  [switch]$Detached
)

$ErrorActionPreference = "Continue"

# A child of the watcher start inherits that process's open files. watcher.err.log
# was one of them, and the next start could not open it. ShellExecute starts a
# process with a new handle table.
if (-not $Detached) {
  # One argument string so a path with spaces stays quoted on Windows PowerShell 5.1.
  $relaunch = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Detached"
  Start-Process -FilePath "powershell.exe" -WindowStyle Hidden -ArgumentList $relaunch | Out-Null
  exit 0
}

# initiallyOwned throws AbandonedMutexException when the previous drain died
# holding the mutex, and that owner is the one that should keep running.
$drainMutex = New-Object System.Threading.Mutex($false, "Local\T3Code-Android-Delivery-Drain")
$owned = $false
try {
  $owned = $drainMutex.WaitOne(0)
} catch [System.Threading.AbandonedMutexException] {
  $owned = $true
}
if (-not $owned) {
  $drainMutex.Dispose()
  exit 0
}

$nodeCmd = (Get-Command node -ErrorAction Stop).Source
$deliveryScript = Join-Path $PSScriptRoot "personal-android-delivery.ts"
$logDir = Join-Path $env:USERPROFILE ".t3\android-release"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir "delivery-drain.log"

if (-not $env:T3_ACP_MCP_CALL -or $env:T3_ACP_MCP_CALL.Trim().Length -eq 0) {
  $t3 = Join-Path $env:USERPROFILE ".t3\bin\t3.cmd"
  if (Test-Path -LiteralPath $t3) { $env:T3_ACP_MCP_CALL = $t3 }
}

function Invoke-QuotedNode {
  param([string]$NodePath, [string]$ScriptPath, [string]$LogPath)
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = $NodePath
  $start.Arguments = '"' + $ScriptPath.Replace('"', '\"') + '" --drain'
  $start.UseShellExecute = $false
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $start.CreateNoWindow = $true
  $proc = [System.Diagnostics.Process]::Start($start)
  $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
  $stderrTask = $proc.StandardError.ReadToEndAsync()
  # Each android_push_file is allowed 13 minutes. Six queued items stay under this cap.
  $exited = $proc.WaitForExit(90 * 60 * 1000)
  if (-not $exited) {
    # Kill() stops only node. cmd.exe and t3.cmd keep the pipes, and .Result then blocks on the mutex.
    & taskkill.exe /PID $proc.Id /T /F 2>$null | Out-Null
    [void]$stdoutTask.Wait(5000)
    [void]$stderrTask.Wait(5000)
    try { $proc.Dispose() } catch {}
    Add-Content -LiteralPath $LogPath -Value "drain child killed after 90 minutes"
    return
  }
  $text = ""
  if ($stdoutTask.Wait(5000)) { try { $text = $stdoutTask.Result } catch {} }
  if ($stderrTask.Wait(5000)) { try { if ($stderrTask.Result) { $text += $stderrTask.Result } } catch {} }
  if ($text) { Add-Content -LiteralPath $LogPath -Value $text.TrimEnd() }
  try { $proc.Dispose() } catch {}
}

while ($true) {
  Invoke-QuotedNode -NodePath $nodeCmd -ScriptPath $deliveryScript -LogPath $log
  Start-Sleep -Seconds 300
}
