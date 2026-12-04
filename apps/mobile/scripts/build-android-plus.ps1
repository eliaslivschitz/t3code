param(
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

if ($SigningDir) {
  $env:T3CODE_PLUS_SIGNING_DIR = $SigningDir
} elseif (-not $env:T3CODE_PLUS_SIGNING_DIR) {
  $defaultSigning = Join-Path $env:USERPROFILE ".t3\signing\t3code-plus"
  if (Test-Path (Join-Path $defaultSigning "keystore.properties")) {
    $env:T3CODE_PLUS_SIGNING_DIR = $defaultSigning
  } else {
    throw "No T3Code+ signing key: set T3CODE_PLUS_SIGNING_DIR or pass -SigningDir"
  }
}

$toolsDir = Join-Path $mobileDir ".tools"
$ninjaExe = Join-Path $toolsDir "ninja.exe"
if (-not (Test-Path $ninjaExe)) {
  $bbNinja = Join-Path $env:USERPROFILE "Documents\Development\AI Development\bb-mobile-plus\apps\mobile\.tools\ninja.exe"
  New-Item -ItemType Directory -Force -Path $toolsDir | Out-Null
  if (Test-Path $bbNinja) {
    Copy-Item $bbNinja $ninjaExe -Force
  } else {
    $ninjaZip = Join-Path $toolsDir "ninja-win.zip"
    Invoke-WebRequest -Uri "https://github.com/ninja-build/ninja/releases/download/v1.12.1/ninja-win.zip" -OutFile $ninjaZip -UseBasicParsing
    Expand-Archive -Path $ninjaZip -DestinationPath $toolsDir -Force
    Remove-Item $ninjaZip -Force -ErrorAction SilentlyContinue
  }
}
if (-not (Test-Path $ninjaExe)) {
  throw "Failed to provision ninja.exe at $ninjaExe"
}

if ($CxxDir) {
  $env:T3CODE_PLUS_CXX_DIR = $CxxDir
} elseif (-not $env:T3CODE_PLUS_CXX_DIR) {
  $env:T3CODE_PLUS_CXX_DIR = Join-Path $env:TEMP "tpc5"
}
if (-not $env:T3CODE_PLUS_NINJA_EXE) {
  $env:T3CODE_PLUS_NINJA_EXE = $ninjaExe
}

$env:APP_VARIANT = "plus"
$env:CI = "true"
$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = "0"

Write-Host "Repo:    $repoRoot"
Write-Host "Signing: $env:T3CODE_PLUS_SIGNING_DIR"
Write-Host "CXX dir: $env:T3CODE_PLUS_CXX_DIR"
Write-Host "Ninja:   $env:T3CODE_PLUS_NINJA_EXE"

$androidDir = Join-Path $mobileDir "android"
$appGradlePath = Join-Path $androidDir "app\build.gradle"
$appConfigRaw = Get-Content (Join-Path $mobileDir "app.config.ts") -Raw
$expectedVcMatch = [regex]::Match($appConfigRaw, 'isPlusVariant\s*\?\s*\{\s*versionCode:\s*(\d+)\s*\}')
$expectedVc = if ($expectedVcMatch.Success) { $expectedVcMatch.Groups[1].Value } else { "" }
$staleGeneratedGradle = $false
if (Test-Path $appGradlePath) {
  $gradleRaw = Get-Content $appGradlePath -Raw
  if ($gradleRaw -notmatch "applicationId\s+['""]com\.t3tools\.t3code['""]" -or ($expectedVc -and $gradleRaw -notmatch "versionCode\s+$expectedVc\b")) {
    Write-Host "Detected stale android/app/build.gradle metadata; forcing expo prebuild..."
    $staleGeneratedGradle = $true
  }
}
$manifestPath = Join-Path $androidDir "app/src/main/AndroidManifest.xml"
function Test-PlusUpdatesConfig {
  $application = Join-Path $androidDir "app/src/main/java/com/t3tools/t3code/MainApplication.kt"
  if (-not (Test-Path $manifestPath) -or -not (Test-Path $application)) { return $false }
  if ((Get-Content $application -Raw) -notmatch 'UpdateArchiveImporter\.install\(this, "updates\.t3plus\.invalid"\)') { return $false }
  [xml]$manifest = Get-Content $manifestPath -Raw
  $metadata = @{}
  foreach ($entry in $manifest.manifest.application.'meta-data') {
    $metadata[$entry.name] = $entry.value
  }
  $pinnedCert = (Get-Content (Join-Path $mobileDir "native/t3plus-android-control/update-certificate.pem") -Raw) -replace "\s", ""
  return ($metadata["expo.modules.updates.EXPO_UPDATE_URL"] -ceq "https://updates.t3plus.invalid/manifest" -and
    $metadata["expo.modules.updates.EXPO_UPDATES_CHECK_ON_LAUNCH"] -eq "NEVER" -and
    (($metadata["expo.modules.updates.CODE_SIGNING_CERTIFICATE"] -replace "\s", "") -ceq $pinnedCert) -and
    $metadata["expo.modules.updates.ENABLED"] -eq "true" -and
    $metadata["expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY"] -and
    ($metadata["expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY"] | ConvertFrom-Json).'expo-channel-name' -ceq "plus")
}
$needsPrebuild = (-not (Test-PlusUpdatesConfig)) -or $Clean -or $staleGeneratedGradle -or -not (Test-Path $appGradlePath)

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

  if (-not (Test-PlusUpdatesConfig)) { throw "Expo prebuild did not configure the requested Plus update feed." }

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
      "-x", "lintVitalRelease"
    )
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
  $appConfigText = Get-Content (Join-Path $mobileDir "app.config.ts") -Raw
  $vcMatch = [regex]::Match($appConfigText, 'isPlusVariant\s*\?\s*\{\s*versionCode:\s*(\d+)\s*\}')
  if (-not $vcMatch.Success) {
    throw "Verification failed: could not read plus versionCode from app.config.ts"
  }
  $expectedVersionCode = $vcMatch.Groups[1].Value
  $badging = (& $aapt dump badging $apkSrc) -join "`n"
  if ($badging -notmatch "package:\s+name='com\.t3tools\.t3code'") {
    throw "Verification failed: APK package name is not com.t3tools.t3code"
  }
  if ($badging -notmatch "versionCode='$expectedVersionCode'") {
    throw "Verification failed: APK versionCode does not match app.config.ts ($expectedVersionCode)"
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
  Write-Host "Verified: com.t3tools.t3code versionCode=$expectedVersionCode, libpdfn.so + libNitroPdfJsi.so packaged, RECORD_AUDIO present, SYSTEM_ALERT_WINDOW absent."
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
