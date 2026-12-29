param(
  [ValidateSet("plus", "lite")]
  [string]$Variant = "plus",
  [int]$VersionCode = 0,
  [switch]$Clean,
  [switch]$Fast,
  [string]$SigningDir = "",
  [string]$CxxDir = "",
  [string]$OutApk = "",
  [string]$InstallDevice = "",
  [switch]$ReleaseCache,
  [string]$ProfileReport = ""
)

function Invoke-CapturedNativeCommand {
  param(
    [Parameter(Mandatory = $true)][string]$FilePath,
    [string[]]$ArgumentList = @()
  )
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.UseShellExecute = $false
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $start.CreateNoWindow = $true
  $quotedArgs = @($ArgumentList | ForEach-Object {
    if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ }
  })
  $extension = [System.IO.Path]::GetExtension($FilePath).ToLowerInvariant()
  if ($extension -eq ".bat" -or $extension -eq ".cmd") {
    $start.FileName = if ($env:ComSpec) { $env:ComSpec } else { "cmd.exe" }
    # cmd /s strips one outer quote pair. The extra pair keeps a path that contains spaces.
    $start.Arguments = "/d /s /c `"`"$FilePath`" " + ($quotedArgs -join " ") + "`""
  } else {
    $start.FileName = $FilePath
    $start.Arguments = $quotedArgs -join " "
  }
  $proc = [System.Diagnostics.Process]::Start($start)
  $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
  $stderrTask = $proc.StandardError.ReadToEndAsync()
  [void]$proc.WaitForExit()
  $stdout = ""
  $stderr = ""
  try { $stdout = $stdoutTask.Result } catch {}
  try { $stderr = $stderrTask.Result } catch {}
  $code = $proc.ExitCode
  $proc.Dispose()
  return @{ ExitCode = $code; Stdout = $stdout; Stderr = $stderr }
}

function Remove-KotlinComments {
  param([Parameter(Mandatory = $true)][string]$Source)
  $out = New-Object System.Text.StringBuilder
  $index = 0
  $block = 0
  $quote = ""
  while ($index -lt $Source.Length) {
    $ch = $Source[$index]
    $pair = if ($index + 1 -lt $Source.Length) { $Source.Substring($index, 2) } else { "" }
    $triple = if ($index + 2 -lt $Source.Length) { $Source.Substring($index, 3) } else { "" }
    if ($quote -ne "") {
      [void]$out.Append($ch)
      if ($quote.Length -eq 3) {
        if ($triple -eq $quote) {
          [void]$out.Append($Source.Substring($index + 1, 2))
          $index += 3
          $quote = ""
          continue
        }
        $index += 1
        continue
      }
      if ($ch -eq [char]92 -and $index + 1 -lt $Source.Length) {
        [void]$out.Append($Source[$index + 1])
        $index += 2
        continue
      }
      if ([string]$ch -eq $quote) { $quote = "" }
      $index += 1
      continue
    }
    if ($block -gt 0) {
      if ($pair -eq "/*") { $block += 1; [void]$out.Append("  "); $index += 2; continue }
      if ($pair -eq "*/") { $block -= 1; [void]$out.Append("  "); $index += 2; continue }
      if ($ch -eq [char]10 -or $ch -eq [char]13) { [void]$out.Append($ch) } else { [void]$out.Append(" ") }
      $index += 1
      continue
    }
    if ($triple -eq '"""' -or $triple -eq "'''") {
      [void]$out.Append($triple)
      $quote = $triple
      $index += 3
      continue
    }
    if ($ch -eq [char]34 -or $ch -eq [char]39) {
      [void]$out.Append($ch)
      $quote = [string]$ch
      $index += 1
      continue
    }
    if ($pair -eq "/*") { $block = 1; [void]$out.Append("  "); $index += 2; continue }
    if ($pair -eq "//") {
      while ($index -lt $Source.Length -and $Source[$index] -ne [char]10) {
        [void]$out.Append(" ")
        $index += 1
      }
      continue
    }
    [void]$out.Append($ch)
    $index += 1
  }
  return $out.ToString()
}

function Get-KotlinConstHex {
  param(
    [Parameter(Mandatory = $true)][string]$Source,
    [Parameter(Mandatory = $true)][string]$Name
  )
  $stripped = Remove-KotlinComments -Source $Source
  $name = [regex]::Escape($Name)
  $declarations = [regex]::Matches(
    $stripped,
    "(?m)^[ \t]*(?:(?:private|internal)[ \t]+)?const[ \t]+val[ \t]+$name\b"
  )
  if ($declarations.Count -ne 1) {
    throw "Expected exactly one non-comment const val $Name, found $($declarations.Count)"
  }
  $value = [regex]::Match(
    $stripped,
    "(?m)^[ \t]*(?:(?:private|internal)[ \t]+)?const[ \t]+val[ \t]+$name\b(?:[ \t]*:[ \t]*String)?[ \t]*=[ \t]*`"([0-9a-fA-F]{64})`""
  )
  if (-not $value.Success) {
    throw "const val $Name is not a 64-character hex literal"
  }
  return $value.Groups[1].Value.ToLower()
}

function Get-ApkSignerSha256Set {
  param([Parameter(Mandatory = $true)][string]$CertText)
  $found = New-Object "System.Collections.Generic.HashSet[string]"
  foreach ($line in ($CertText -split '\r?\n')) {
    $trimmed = $line.Trim()
    if ($trimmed.StartsWith("Source Stamp")) { continue }
    $match = [regex]::Match($trimmed, "certificate SHA-256 digest:\s*([0-9A-Fa-f:]+)\s*$")
    if ($match.Success) {
      [void]$found.Add(($match.Groups[1].Value.ToLower() -replace ":", ""))
    }
  }
  return @($found)
}

function Assert-ApkReleaseSigner {
  param(
    [Parameter(Mandatory = $true)][string]$CertText,
    [Parameter(Mandatory = $true)][string]$ExpectedDigest,
    [Parameter(Mandatory = $true)][string]$Variant,
    [string]$SigningDir = ""
  )
  $digests = @(Get-ApkSignerSha256Set -CertText $CertText)
  $names = @()
  foreach ($line in ($CertText -split '\r?\n')) {
    $trimmed = $line.Trim()
    if ($trimmed.StartsWith("Source Stamp")) { continue }
    $match = [regex]::Match($trimmed, "certificate DN:\s*(.+)$")
    if ($match.Success) { $names += $match.Groups[1].Value.Trim() }
  }
  $cn = if ($names.Count -eq 0) { "(unknown CN)" } else { ($names -join "; ") }
  if ($digests.Count -eq 1 -and $digests[0] -eq $ExpectedDigest.ToLower()) { return }
  $shown = if ($digests.Count -eq 0) { "(none)" } else { ($digests -join ",") }
  throw "APK signer SHA-256 $shown (CN: $cn) does not match the $Variant release certificate $($ExpectedDigest.ToLower()). T3CODE_PLUS_SIGNING_DIR may point at the wrong variant ($SigningDir). Refusing to publish."
}

function Assert-ApkSignerResult {
  param(
    [Parameter(Mandatory = $true)]$Captured
  )
  if ($Captured.ExitCode -ne 0) {
    throw "apksigner verify failed with exit code $($Captured.ExitCode): $($Captured.Stdout) $($Captured.Stderr)"
  }
}

function Get-BuildToolsVersionKey {
  param([Parameter(Mandatory = $true)][string]$Name)
  $numbers = @([regex]::Matches($Name, "\d+") | ForEach-Object { [int]$_.Value })
  while ($numbers.Count -lt 4) { $numbers += 0 }
  return "{0:D6}.{1:D6}.{2:D6}.{3:D6}" -f $numbers[0], $numbers[1], $numbers[2], $numbers[3]
}

function Resolve-ApkSigner {
  param([Parameter(Mandatory = $true)][string]$BuildToolsRoot)
  $dirs = @(Get-ChildItem $BuildToolsRoot -Directory -ErrorAction SilentlyContinue | Sort-Object { Get-BuildToolsVersionKey $_.Name } -Descending)
  foreach ($dir in $dirs) {
    foreach ($name in @("apksigner.bat", "apksigner")) {
      $candidate = Join-Path $dir.FullName $name
      if (Test-Path -LiteralPath $candidate) { return $candidate }
    }
  }
  throw "apksigner is missing under $BuildToolsRoot; refusing to publish an unchecked APK"
}

function Test-StaleGeneratedAndroidGradle {
  param(
    [Parameter(Mandatory = $true)][string]$Gradle,
    [Parameter(Mandatory = $true)][string]$ExpectedPackage,
    [string]$ExpectedVersionCode = ""
  )
  $escapedPkg = [regex]::Escape($ExpectedPackage)
  $code = Remove-KotlinComments -Source $Gradle
  $hasDefinition = $code -match '(?m)^[ \t]*localRelease[ \t]*\{'
  $hasWiring = $code -match 'signingConfig[ \t]+signingConfigs\.findByName\(\s*"localRelease"\s*\)'
  return ($Gradle -notmatch "applicationId\s+['""]$escapedPkg['""]" -or ($ExpectedVersionCode -and $Gradle -notmatch "versionCode\s+$ExpectedVersionCode\b") -or -not ($hasDefinition -and $hasWiring))
}

function Limit-AndroidGradleCache {
  param([string]$Directory)
  if (-not (Test-Path -LiteralPath $Directory -PathType Container)) { return }
  if ((Get-Item -LiteralPath $Directory -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { return }
  $remaining = 1GB
  $cutoff = [DateTime]::UtcNow.AddDays(-14)
  # Gradle owns its journal and locks. Only evict content-addressed entries while idle.
  Get-ChildItem -LiteralPath $Directory -File | Where-Object { $_.Name -cmatch '^[0-9a-f]{32}$' } |
    Sort-Object LastWriteTimeUtc -Descending | ForEach-Object {
      if ($_.LastWriteTimeUtc -lt $cutoff -or $_.Length -gt $remaining) {
        Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
      } else {
        $remaining -= $_.Length
      }
    }
}

function Enable-AndroidReleaseCache {
  param([string]$Root, [string]$Checkout)
  if ((Test-Path -LiteralPath $Root) -and ((Get-Item -LiteralPath $Root -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
  $drive = [System.IO.DriveInfo]::new([IO.Path]::GetPathRoot($Root))
  $env:T3_ANDROID_GRADLE_CACHE = Join-Path $Root "gradle"
  foreach ($dir in @($env:T3_ANDROID_GRADLE_CACHE, (Join-Path $Root "ccache"))) {
    if ((Test-Path -LiteralPath $dir) -and ((Get-Item -LiteralPath $dir -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
  }
  Limit-AndroidGradleCache $env:T3_ANDROID_GRADLE_CACHE
  if ($drive.AvailableFreeSpace -lt 30GB) {
    Write-Host "Android cache disabled: reserving space for the release."
    return $false
  }
  $ccache = Join-Path $env:USERPROFILE ".cache\t3code\tools\ccache-4.14.4.exe"
  if ((Test-Path -LiteralPath $ccache -PathType Leaf) -and
      (Get-FileHash -LiteralPath $ccache).Hash -eq "1C9404CF061C3955F79941C30C0CA0A5040F20B5E4BAB57B4BA995C6B2FE7A6E") {
    $env:CCACHE_DIR = Join-Path $Root "ccache"
    $env:CCACHE_STATSLOG = Join-Path $Checkout ".c\ccache-$Variant.log"
    $env:CCACHE_MAXSIZE = "960Mi"
    $env:CCACHE_CONFIGPATH = Join-Path $Root "ccache.conf"
    $env:CCACHE_BASEDIR = $Checkout
    $env:CCACHE_COMPILERCHECK = "content"
    $env:CCACHE_REMOTE_STORAGE = $null
    $env:CMAKE_C_COMPILER_LAUNCHER = $ccache.Replace("\", "/")
    $env:CMAKE_CXX_COMPILER_LAUNCHER = $env:CMAKE_C_COMPILER_LAUNCHER
  }
  return $true
}

if ($MyInvocation.InvocationName -eq '.') { return }

$mobileDir = Split-Path -Parent $PSScriptRoot
$repoRoot = Split-Path -Parent (Split-Path -Parent $mobileDir)

# On a PC where heavy jobs take turns, the build starts itself again when it is its turn.
if (-not $env:T3_HEAVY_TURN) {
  $ErrorActionPreference = "Continue"
  $again = @(foreach ($given in $PSBoundParameters.GetEnumerator()) {
    if ($given.Value -is [switch]) { if ($given.Value) { "-$($given.Key)" } }
    elseif ("$($given.Value)") { "-$($given.Key)"; "$($given.Value)" }
  })
  & node "$repoRoot\scripts\heavy-queue.ts" android -- powershell -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath @again
  exit $LASTEXITCODE
}

$ErrorActionPreference = "Stop"

if (-not $env:JAVA_HOME) {
  $jbr = "C:\Program Files\Android\Android Studio\jbr"
  if (Test-Path $jbr) { $env:JAVA_HOME = $jbr }
}
if (-not $env:ANDROID_HOME) {
  $sdk = Join-Path $env:LOCALAPPDATA "Android\Sdk"
  if (Test-Path $sdk) { $env:ANDROID_HOME = $sdk }
}
if ($env:JAVA_HOME) {
  $env:Path = (Join-Path $env:JAVA_HOME "bin") + ";" + $env:Path
}
if ($env:ANDROID_HOME) {
  $env:Path = (Join-Path $env:ANDROID_HOME "platform-tools") + ";" + $env:Path
}

$isLite = $Variant -eq "lite"
$expectedPackage = if ($isLite) { "local.t3.lite" } else { "com.t3tools.t3code" }
$signingSubdir = if ($isLite) { "t3code-lite" } else { "t3code-plus" }

if ($SigningDir) {
  $env:T3CODE_PLUS_SIGNING_DIR = $SigningDir
} elseif (-not $env:T3CODE_PLUS_SIGNING_DIR) {
  $defaultSigning = Join-Path $env:USERPROFILE ".t3\signing\$signingSubdir"
  if (Test-Path (Join-Path $defaultSigning "keystore.properties")) {
    $env:T3CODE_PLUS_SIGNING_DIR = $defaultSigning
  } else {
    throw "No $Variant signing key: set T3CODE_PLUS_SIGNING_DIR or pass -SigningDir"
  }
}

$ninjaHome = Join-Path $env:USERPROFILE ".cache\t3code\tools\ninja.exe"
$ninjaRelease = Join-Path $env:USERPROFILE ".t3\android-release\tools\ninja.exe"
$ninjaCache = if (Test-Path $ninjaHome) { $ninjaHome } elseif (Test-Path $ninjaRelease) { $ninjaRelease } else { $ninjaHome }
if (-not (Test-Path $ninjaCache)) {
  New-Item -ItemType Directory -Force -Path (Split-Path $ninjaCache) | Out-Null
  $ninjaZip = Join-Path (Split-Path $ninjaCache) "ninja-win.zip"
  Invoke-WebRequest -Uri "https://github.com/ninja-build/ninja/releases/download/v1.12.1/ninja-win.zip" -OutFile $ninjaZip -UseBasicParsing
  Expand-Archive -Path $ninjaZip -DestinationPath (Split-Path $ninjaCache) -Force
  Remove-Item $ninjaZip -Force -ErrorAction SilentlyContinue
}
if (-not (Test-Path $ninjaCache)) {
  throw "Failed to provision ninja.exe at $ninjaCache"
}

if ($CxxDir) {
  $env:T3CODE_PLUS_CXX_DIR = $CxxDir
} elseif (-not $env:T3CODE_PLUS_CXX_DIR) {
  $env:T3CODE_PLUS_CXX_DIR = Join-Path $env:TEMP "tpc5"
}
if (-not $env:T3CODE_PLUS_NINJA_EXE) {
  $env:T3CODE_PLUS_NINJA_EXE = $ninjaCache
}

$env:APP_VARIANT = $Variant
if ($VersionCode -gt 0) {
  $env:T3CODE_ANDROID_VERSION_CODE = "$VersionCode"
}
$env:CI = "true"
$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = "0"

Write-Host "Repo:    $repoRoot"
Write-Host "Variant: $Variant ($expectedPackage)"
Write-Host "Signing: $env:T3CODE_PLUS_SIGNING_DIR"
Write-Host "CXX dir: $env:T3CODE_PLUS_CXX_DIR"
Write-Host "Ninja:   $env:T3CODE_PLUS_NINJA_EXE"

$androidDir = Join-Path $mobileDir "android"
$appGradlePath = Join-Path $androidDir "app\build.gradle"
$appConfigRaw = Get-Content (Join-Path $mobileDir "app.config.ts") -Raw
$vcPattern = if ($isLite) { 'APP_VARIANT === "lite"\s*\?\s*\{\s*versionCode:\s*(?:resolvePersonalAndroidVersionCode\()?(\d+)' } else { 'isPlusVariant\s*\?\s*\{\s*versionCode:\s*(?:resolvePersonalAndroidVersionCode\()?(\d+)' }
$expectedVcMatch = [regex]::Match($appConfigRaw, $vcPattern)
$expectedVc = if ($env:T3CODE_ANDROID_VERSION_CODE) { $env:T3CODE_ANDROID_VERSION_CODE } elseif ($expectedVcMatch.Success) { $expectedVcMatch.Groups[1].Value } else { "" }
$staleGeneratedGradle = $false
if (Test-Path $appGradlePath) {
  $gradleRaw = Get-Content $appGradlePath -Raw
  if (Test-StaleGeneratedAndroidGradle -Gradle $gradleRaw -ExpectedPackage $expectedPackage -ExpectedVersionCode $expectedVc) {
    Write-Host "Detected stale android/app/build.gradle metadata; forcing expo prebuild..."
    $staleGeneratedGradle = $true
  }
}
$manifestPath = Join-Path $androidDir "app/src/main/AndroidManifest.xml"
function Test-PersonalUpdatesConfig {
  $appPkgPath = $expectedPackage.Replace(".", "/")
  $application = Join-Path $androidDir "app/src/main/java/$appPkgPath/MainApplication.kt"
  if (-not (Test-Path $manifestPath) -or -not (Test-Path $application)) { return $false }
  $expectedHost = if ($isLite) { "updates.t3lite.invalid" } else { "updates.t3plus.invalid" }
  $expectedChannel = if ($isLite) { "lite" } else { "plus" }
  $certRel = if ($isLite) { "native/update-archive/lite-certificate.pem" } else { "native/t3plus-android-control/update-certificate.pem" }
  $startup = Get-Content $application -Raw
  if (-not $startup.Contains("UpdateArchiveImporter.install(this, `"$expectedHost`")")) { return $false }
  if (-not $startup.Contains("Tailnet.install(this, `"t3$expectedChannel-android`")")) { return $false }
  [xml]$manifest = Get-Content $manifestPath -Raw
  $metadata = @{}
  foreach ($entry in $manifest.manifest.application.'meta-data') {
    $metadata[$entry.name] = $entry.value
  }
  $pinnedCert = (Get-Content (Join-Path $mobileDir $certRel) -Raw) -replace "\s", ""
  return ($metadata["expo.modules.updates.EXPO_UPDATE_URL"] -ceq "https://$expectedHost/manifest" -and
    $metadata["expo.modules.updates.EXPO_UPDATES_CHECK_ON_LAUNCH"] -eq "NEVER" -and
    (($metadata["expo.modules.updates.CODE_SIGNING_CERTIFICATE"] -replace "\s", "") -ceq $pinnedCert) -and
    $metadata["expo.modules.updates.ENABLED"] -eq "true" -and
    $metadata["expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY"] -and
    ($metadata["expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY"] | ConvertFrom-Json).'expo-channel-name' -ceq $expectedChannel)
}
$needsPrebuild = (-not (Test-PersonalUpdatesConfig)) -or $Clean -or $staleGeneratedGradle -or -not (Test-Path $appGradlePath)

Push-Location $mobileDir
try {
  $timer = [Diagnostics.Stopwatch]::StartNew()
  if ($needsPrebuild) {
    Write-Host "Running expo prebuild (--clean=$Clean)..."
    $prebuildArgs = @("pnpm", "exec", "expo", "prebuild", "--platform", "android", "--no-install")
    if ($Clean) { $prebuildArgs += "--clean" }
    $ErrorActionPreference = "Continue"
    try {
      & corepack @prebuildArgs
    } finally {
      $ErrorActionPreference = "Stop"
    }
    if ($LASTEXITCODE -ne 0) {
      throw "expo prebuild failed with exit code $LASTEXITCODE"
    }
  } else {
    Write-Host "Skipping expo prebuild (incremental build; pass -Clean to regenerate android/)."
  }

  $releaseRoot = Split-Path (Split-Path $mobileDir -Parent) -Parent
  Push-Location $releaseRoot
  $ErrorActionPreference = "Continue"
  try {
    & node --experimental-strip-types (Join-Path $releaseRoot "scripts\assert-android-worktree-deps.ts")
  } finally {
    $ErrorActionPreference = "Stop"
    Pop-Location
  }
  if ($LASTEXITCODE -ne 0) {
    throw "Native dependencies resolve outside the release worktree."
  }

  if (-not (Test-PersonalUpdatesConfig)) { throw "Expo prebuild did not configure the requested $Variant update feed." }
  Write-Host "Android timing: preparation $($timer.ElapsedMilliseconds) ms"

  $cacheRoot = Join-Path $env:USERPROFILE ".cache\t3code\android-release-v1"
  $useCache = $false
  if ($ReleaseCache -and !$Clean) {
    try { $useCache = Enable-AndroidReleaseCache -Root $cacheRoot -Checkout $repoRoot }
    catch { Write-Warning "Android cache unavailable. Building without it: $_" }
  }
  Push-Location $androidDir
  $ErrorActionPreference = "Continue"
  try {
    $gradleArgs = @(
      "app:createReleaseUpdatesResources", "--rerun",
      "app:assembleRelease",
      "-PreactNativeArchitectures=arm64-v8a",
      "--max-workers=4",
      "--console=plain",
      "-x", "lintVitalAnalyzeRelease",
      "-x", "lintVitalRelease",
      "--no-daemon",
      "-Pkotlin.compiler.execution.strategy=in-process"
    )
    if ($useCache) {
      $gradleArgs += @("--build-cache", "--init-script", (Join-Path $PSScriptRoot "android-release-cache.gradle"), "-Pkotlin.incremental=true")
    } else {
      $gradleArgs += @("--no-build-cache", "-Pkotlin.incremental=false")
    }
    if ($ProfileReport) { $gradleArgs += "--profile" }
    # In-process Kotlin compiles on this Gradle JVM. 4 GB covers it without a Kotlin daemon.
    if (-not $env:GRADLE_OPTS -or $env:GRADLE_OPTS -notmatch "Xmx") {
      $env:GRADLE_OPTS = "-Xmx4g -XX:MaxMetaspaceSize=1g $($env:GRADLE_OPTS)".Trim()
    }
    if ($Fast) {
      $gradleArgs += "-Pandroid.enableMinifyInReleaseBuilds=false"
    }
    $timer.Restart()
    & .\gradlew.bat @gradleArgs
    $gradleExit = $LASTEXITCODE
    Write-Host "Android timing: Gradle $($timer.ElapsedMilliseconds) ms"
    if ($useCache) {
      Limit-AndroidGradleCache $env:T3_ANDROID_GRADLE_CACHE
      if ($env:CCACHE_STATSLOG -and (Test-Path -LiteralPath $env:CCACHE_STATSLOG)) {
        & "$env:USERPROFILE\.cache\t3code\tools\ccache-4.14.4.exe" --show-log-stats
      }
    }
    if ($ProfileReport -and $gradleExit -eq 0) {
      $profile = Get-ChildItem -LiteralPath "build\reports\profile" -File -Filter "profile-*.html" |
        Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
      if ($profile) { Copy-Item -LiteralPath $profile.FullName -Destination $ProfileReport }
    }
    $timer.Restart()
  } finally {
    Pop-Location
    $ErrorActionPreference = "Stop"
  }
  if ($gradleExit -ne 0) {
    throw "gradlew app:assembleRelease failed with exit code $gradleExit"
  }

  $apkSrc = Join-Path $androidDir "app\build\outputs\apk\release\app-release.apk"
  if (-not (Test-Path $apkSrc)) {
    throw "Release APK not found at $apkSrc"
  }

  $buildToolsRoot = Join-Path $env:ANDROID_HOME "build-tools"
  $latestBuildTools = Get-ChildItem $buildToolsRoot -Directory | Sort-Object { Get-BuildToolsVersionKey $_.Name } -Descending | Select-Object -First 1
  if (-not $latestBuildTools) {
    throw "Verification failed: no Android SDK build-tools directory found under $buildToolsRoot"
  }
  $aapt = Join-Path $latestBuildTools.FullName "aapt.exe"
  if (-not (Test-Path $aapt)) {
    throw "Verification failed: aapt.exe not found at $aapt"
  }
  if (-not $expectedVc) {
    throw "Verification failed: could not resolve $Variant versionCode"
  }
  $expectedVersionCode = $expectedVc
  $badging = (& $aapt dump badging $apkSrc) -join "`n"
  $escapedPkg = [regex]::Escape($expectedPackage)
  if ($badging -notmatch "package:\s+name='$escapedPkg'") {
    throw "Verification failed: APK package name is not $expectedPackage"
  }
  if ($badging -notmatch "versionCode='$expectedVersionCode'") {
    throw "Verification failed: APK versionCode does not match expected ($expectedVersionCode)"
  }
  $apkEntries = & $aapt list $apkSrc
  if ($apkEntries -notcontains "assets/app.manifest" -or $apkEntries -notcontains "assets/fingerprint") {
    throw "Verification failed: Expo embedded update manifest or runtime fingerprint is missing from $apkSrc"
  }
  if ($apkEntries -notcontains "lib/arm64-v8a/libt3tailnet.so") {
    throw "Verification failed: Tailscale (libt3tailnet.so) is missing from $apkSrc"
  }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $apkZip = [System.IO.Compression.ZipFile]::OpenRead($apkSrc)
  try {
    $reader = [System.IO.StreamReader]::new($apkZip.GetEntry("assets/fingerprint").Open())
    try { $packedRuntime = $reader.ReadToEnd().Trim() } finally { $reader.Dispose() }
  } finally { $apkZip.Dispose() }
  $runtimeJson = & node node_modules/expo-updates/bin/cli.js runtimeversion:resolve --platform android
  if ($LASTEXITCODE -ne 0 -or !$packedRuntime -or ($runtimeJson | ConvertFrom-Json).runtimeVersion -cne $packedRuntime) {
    throw "Verification failed: APK and Expo publisher have different Android runtime fingerprints."
  }
  if (-not $isLite) {
    if (-not ($apkEntries | Select-String "libpdfn\.so")) {
      throw "Verification failed: libpdfn.so is missing from $apkSrc"
    }
    if (-not ($apkEntries | Select-String "libNitroPdfJsi\.so")) {
      throw "Verification failed: libNitroPdfJsi.so is missing from $apkSrc"
    }
    $apkPerms = & $aapt dump permissions $apkSrc
    if (-not ($apkPerms | Select-String "android\.permission\.RECORD_AUDIO")) {
      throw "Verification failed: android.permission.RECORD_AUDIO is missing from $apkSrc"
    }
    if ($apkPerms | Select-String "SYSTEM_ALERT_WINDOW") {
      throw "Verification failed: SYSTEM_ALERT_WINDOW is still declared in $apkSrc"
    }
    Write-Host "Verified: $expectedPackage versionCode=$expectedVersionCode, libpdfn.so + libNitroPdfJsi.so packaged, RECORD_AUDIO present, SYSTEM_ALERT_WINDOW absent."
  } else {
    Write-Host "Verified: $expectedPackage versionCode=$expectedVersionCode, runtime=$packedRuntime."
  }
  $apksigner = Resolve-ApkSigner -BuildToolsRoot $buildToolsRoot
  $captured = Invoke-CapturedNativeCommand -FilePath $apksigner -ArgumentList @("verify", "--print-certs", $apkSrc)
  Assert-ApkSignerResult -Captured $captured
  $signerConst = if ($isLite) { "CERT_SHA256" } else { "PLUS_SIGNER" }
  $signerFile = if ($isLite) {
    Join-Path $mobileDir "native\t3plus-android-control\src\main\kotlin\com\t3tools\t3code\plus\control\LitePairGate.kt"
  } else {
    Join-Path $mobileDir "native\update-archive\UpdatePeer.kt"
  }
  $signerSource = Get-Content -LiteralPath $signerFile -Raw
  $expectedDigest = Get-KotlinConstHex -Source $signerSource -Name $signerConst
  Assert-ApkReleaseSigner -CertText $captured.Stdout -ExpectedDigest $expectedDigest -Variant $Variant -SigningDir $env:T3CODE_PLUS_SIGNING_DIR
  Write-Host "Verified: $Variant release certificate $expectedDigest"
  Write-Host "Android timing: verification $($timer.ElapsedMilliseconds) ms"

  if ($OutApk) {
    $outParent = Split-Path -Parent $OutApk
    if ($outParent) { New-Item -ItemType Directory -Force -Path $outParent | Out-Null }
    Copy-Item $apkSrc $OutApk -Force
    Write-Host "Copied signed APK to: $OutApk"
  }

  if ($InstallDevice) {
    Write-Host "Installing on ADB device $InstallDevice..."
    & adb -s $InstallDevice install -r $apkSrc
    if ($LASTEXITCODE -ne 0) { throw "adb install failed" }
  }
} finally {
  Pop-Location
}
