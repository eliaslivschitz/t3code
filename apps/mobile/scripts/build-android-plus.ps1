param(
  [ValidateSet("plus", "lite")]
  [string]$Variant = "plus",
  [int]$VersionCode = 0,
  [switch]$Clean,
  [switch]$Fast,
  [string]$SigningDir = "",
  [string]$CxxDir = "",
  [string]$OutApk = "",
  [string]$InstallDevice = ""
)

$ErrorActionPreference = "Stop"

$mobileDir = Split-Path -Parent $PSScriptRoot
$repoRoot = Split-Path -Parent (Split-Path -Parent $mobileDir)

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
  $bbNinja = Join-Path $env:USERPROFILE "Documents\Development\AI Development\bb-mobile-plus\apps\mobile\.tools\ninja.exe"
  New-Item -ItemType Directory -Force -Path (Split-Path $ninjaCache) | Out-Null
  if (Test-Path $bbNinja) {
    Copy-Item $bbNinja $ninjaCache -Force
  } else {
    $ninjaZip = Join-Path (Split-Path $ninjaCache) "ninja-win.zip"
    Invoke-WebRequest -Uri "https://github.com/ninja-build/ninja/releases/download/v1.12.1/ninja-win.zip" -OutFile $ninjaZip -UseBasicParsing
    Expand-Archive -Path $ninjaZip -DestinationPath (Split-Path $ninjaCache) -Force
    Remove-Item $ninjaZip -Force -ErrorAction SilentlyContinue
  }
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
  $escapedPkg = [regex]::Escape($expectedPackage)
  if ($gradleRaw -notmatch "applicationId\s+['""]$escapedPkg['""]" -or ($expectedVc -and $gradleRaw -notmatch "versionCode\s+$expectedVc\b")) {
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
  if ((Get-Content $application -Raw) -notmatch ([regex]::Escape("UpdateArchiveImporter.install(this, `"$expectedHost`")"))) { return $false }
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

  Push-Location $androidDir
  $ErrorActionPreference = "Continue"
  try {
    $gradleArgs = @(
      "app:createReleaseUpdatesResources", "--rerun",
      "app:assembleRelease",
      "-PreactNativeArchitectures=arm64-v8a",
      "-Pkotlin.incremental=false",
      "--max-workers=4",
      "--console=plain",
      "-x", "lintVitalAnalyzeRelease",
      "-x", "lintVitalRelease",
      "--no-daemon",
      "-Pkotlin.compiler.execution.strategy=in-process"
    )
    # In-process Kotlin compiles on this Gradle JVM. 4 GB covers it without a Kotlin daemon.
    if (-not $env:GRADLE_OPTS -or $env:GRADLE_OPTS -notmatch "Xmx") {
      $env:GRADLE_OPTS = "-Xmx4g -XX:MaxMetaspaceSize=1g $($env:GRADLE_OPTS)".Trim()
    }
    if ($Fast) {
      $gradleArgs += "-Pandroid.enableMinifyInReleaseBuilds=false"
    }
    & .\gradlew.bat @gradleArgs
    $gradleExit = $LASTEXITCODE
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
  $latestBuildTools = Get-ChildItem $buildToolsRoot -Directory | Sort-Object Name -Descending | Select-Object -First 1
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
  $apksigner = Join-Path $latestBuildTools.FullName "apksigner.bat"
  if (Test-Path $apksigner) {
    & $apksigner verify --print-certs $apkSrc
    if ($LASTEXITCODE -ne 0) {
      throw "apksigner verify failed with exit code $LASTEXITCODE"
    }
  }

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
