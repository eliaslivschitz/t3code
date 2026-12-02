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
$needsPrebuild = $Clean -or -not (Test-Path (Join-Path $androidDir "app\build.gradle"))

Push-Location $mobileDir
try {
  if ($needsPrebuild) {
    Write-Host "Running expo prebuild (--clean=$Clean)..."
    $prebuildArgs = @("pnpm", "exec", "expo", "prebuild", "--platform", "android", "--no-install")
    if ($Clean) { $prebuildArgs += "--clean" }
    & corepack @prebuildArgs
    if ($LASTEXITCODE -ne 0) {
      throw "expo prebuild failed with exit code $LASTEXITCODE"
    }
  } else {
    Write-Host "Skipping expo prebuild (incremental build; pass -Clean to regenerate android/)."
  }

  Push-Location $androidDir
  $ErrorActionPreference = "Continue"
  try {
    $gradleArgs = @(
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
  if ($latestBuildTools) {
    $aapt = Join-Path $latestBuildTools.FullName "aapt.exe"
    if (Test-Path $aapt) {
      $pdfn = & $aapt list $apkSrc | Select-String "libpdfn\.so"
      if (-not $pdfn) {
        throw "Verification failed: libpdfn.so is missing from $apkSrc"
      }
      $overlayPerm = & $aapt dump permissions $apkSrc | Select-String "SYSTEM_ALERT_WINDOW"
      if ($overlayPerm) {
        throw "Verification failed: SYSTEM_ALERT_WINDOW is still declared in $apkSrc"
      }
      Write-Host "Verified: libpdfn.so packaged, SYSTEM_ALERT_WINDOW absent."
    }
    $apksigner = Join-Path $latestBuildTools.FullName "apksigner.bat"
    if (Test-Path $apksigner) {
      & $apksigner verify --print-certs $apkSrc
      if ($LASTEXITCODE -ne 0) {
        throw "apksigner verify failed with exit code $LASTEXITCODE"
      }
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
