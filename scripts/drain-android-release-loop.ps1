$ErrorActionPreference = "Continue"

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
  $proc.WaitForExit()
  $text = $stdoutTask.Result
  if ($stderrTask.Result) { $text += $stderrTask.Result }
  if ($text) { Add-Content -LiteralPath $LogPath -Value $text.TrimEnd() }
}

while ($true) {
  Invoke-QuotedNode -NodePath $nodeCmd -ScriptPath $deliveryScript -LogPath $log
  Start-Sleep -Seconds 300
}
