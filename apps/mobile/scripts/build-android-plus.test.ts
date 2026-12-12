import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "vite-plus/test";

const buildScript = NodePath.join(import.meta.dirname, "build-android-plus.ps1");

it("checks the release certificate at build time and overwrites -OutApk", () => {
  const gradle = NodeFS.readFileSync(buildScript, "utf8");
  expect(gradle).toContain("Copy-Item $apkSrc $OutApk -Force");
  expect(gradle).toContain('Write-Host "Copied signed APK to: $OutApk"');
  expect(gradle).not.toContain("T3_OUT_APK=");
  expect(gradle).not.toContain(".rebuild-");
  expect(gradle).toContain("Resolve-ApkSigner");
  expect(gradle).toContain("Test-StaleGeneratedAndroidGradle");
  expect(gradle).toContain("Assert-ApkSignerResult");
  expect(gradle).not.toContain("2>&1 | Out-String");
});

it.skipIf(HostProcess.Platform.defaultValue() !== "win32")(
  "rejects a bad signer, falls back across build-tools, and treats a missing release key as stale",
  async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-apksigner-"));
    try {
      const pin = "b".repeat(64);
      const grouped = `${pin.replaceAll(/(.{2})/g, "$1:").slice(0, -1)}`;
      const stamp = `${"c"
        .repeat(64)
        .replaceAll(/(.{2})/g, "$1:")
        .slice(0, -1)}`;
      const fake = NodePath.join(dir, "apksigner.cmd");
      const kotlin = NodePath.join(dir, "pin.kt");
      const certs = NodePath.join(dir, "certs.txt");
      const certs37 = NodePath.join(dir, "certs37.txt");
      const spacedDir = NodePath.join(dir, "tools with space");
      const tools = NodePath.join(dir, "build-tools");
      NodeFS.mkdirSync(NodePath.join(tools, "37.0.0"), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(tools, "36.0.0"), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(tools, "9.0.0"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(tools, "36.0.0", "apksigner.bat"), "@echo off\r\n");
      NodeFS.writeFileSync(NodePath.join(tools, "9.0.0", "apksigner.bat"), "@echo off\r\n");
      NodeFS.mkdirSync(spacedDir);
      const spacedSigner = NodePath.join(spacedDir, "apksigner.cmd");
      const failing = NodePath.join(dir, "failing.cmd");
      NodeFS.writeFileSync(
        fake,
        [
          "@echo off",
          "echo Picked up JAVA_TOOL_OPTIONS: -Dtest.option=1 1>&2",
          "echo Signer #1 certificate DN: CN=T3 Lite",
          `echo Signer #1 certificate SHA-256 digest: ${grouped}`,
          "exit /b 0",
        ].join("\r\n"),
      );
      NodeFS.writeFileSync(
        failing,
        ["@echo off", "echo verify failed 1>&2", "exit /b 3"].join("\r\n"),
      );
      NodeFS.writeFileSync(
        kotlin,
        `// const val CERT_SHA256 = "${"a".repeat(64)}"\r\n/* outer /* inner const val CERT_SHA256 = "${"d".repeat(64)}" */\r\nconst val CERT_SHA256 = "${pin}"\r\n*/\r\nconst val CERT_SHA256 = "${pin}"\r\n`,
      );
      NodeFS.writeFileSync(
        certs,
        [
          "Signer #1 certificate DN: CN=T3 Lite",
          `Signer #1 certificate SHA-256 digest: ${grouped}`,
          `Signer #1 certificate SHA-256 digest: ${grouped}`,
          `Source Stamp Signer certificate SHA-256 digest: ${stamp}`,
          "",
        ].join("\r\n"),
      );
      NodeFS.writeFileSync(
        certs37,
        [
          "V2 Signer: certificate DN: CN=T3 Lite",
          `V2 Signer: certificate SHA-256 digest: ${grouped}`,
          `Source Stamp Signer certificate SHA-256 digest: ${stamp}`,
          "",
        ].join("\r\n"),
      );
      NodeFS.writeFileSync(spacedSigner, ["@echo off", "echo spaced-ok", "exit /b 0"].join("\r\n"));
      const probe = NodePath.join(dir, "probe.ps1");
      NodeFS.writeFileSync(
        probe,
        [
          '$ErrorActionPreference = "Stop"',
          '$env:JAVA_TOOL_OPTIONS = "-Dtest.option=1"',
          ". $args[0]",
          '$captured = Invoke-CapturedNativeCommand -FilePath $args[1] -ArgumentList @("verify", "--print-certs", "app.apk")',
          'if ($captured.ExitCode -ne 0) { throw "exit $($captured.ExitCode) $($captured.Stderr)" }',
          'if ($captured.Stderr -notmatch "JAVA_TOOL_OPTIONS") { throw "stderr $($captured.Stderr)" }',
          'if ($captured.Stdout -notmatch "Signer #1 certificate SHA-256") { throw "stdout $($captured.Stdout)" }',
          "$pin = Get-KotlinConstHex -Source (Get-Content -Raw -LiteralPath $args[2]) -Name CERT_SHA256",
          'if ($pin -ne ("b" * 64)) { throw "pin $pin" }',
          "$certText = Get-Content -Raw -LiteralPath $args[3]",
          'Assert-ApkReleaseSigner -CertText $certText -ExpectedDigest $pin -Variant lite -SigningDir "C:\\signing\\t3code-plus"',
          "$failed = $false",
          "try {",
          '  Assert-ApkReleaseSigner -CertText $certText -ExpectedDigest ("a" * 64) -Variant lite -SigningDir "C:\\signing\\t3code-plus"',
          "} catch {",
          "$failed = $true",
          '  if ($_.Exception.Message -notmatch "CN: CN=T3 Lite") { throw $_.Exception.Message }',
          '  if ($_.Exception.Message -notmatch "T3CODE_PLUS_SIGNING_DIR") { throw $_.Exception.Message }',
          '  if ($_.Exception.Message -notmatch "wrong variant") { throw $_.Exception.Message }',
          "}",
          'if (-not $failed) { throw "mismatch was accepted" }',
          "$cert37 = Get-Content -Raw -LiteralPath $args[4]",
          'Assert-ApkReleaseSigner -CertText $cert37 -ExpectedDigest $pin -Variant lite -SigningDir "C:\\signing\\t3code-plus"',
          "$colon = ([regex]::Replace($pin, '.{2}(?!$)', '$0:'))",
          '$other = "d" * 64',
          "$otherColon = ([regex]::Replace($other, '.{2}(?!$)', '$0:'))",
          '$v3 = "V2 Signer: certificate DN: CN=T3 Lite`nV2 Signer: certificate SHA-256 digest: $colon`nV3.0 Signer: certificate SHA-256 digest: $colon`nV3.1 Signer (minSdk: 33, maxSdk: 34): certificate SHA-256 digest: $colon`nSource Stamp Signer certificate SHA-256 digest: $otherColon"',
          'Assert-ApkReleaseSigner -CertText $v3 -ExpectedDigest $pin -Variant lite -SigningDir "C:\\signing\\t3code-plus"',
          '$mixed = "V2 Signer: certificate DN: CN=T3 Lite`nV2 Signer: certificate SHA-256 digest: $colon`nV3.0 Signer: certificate DN: CN=Other`nV3.0 Signer: certificate SHA-256 digest: $otherColon"',
          "$mixedFailed = $false",
          "try {",
          '  Assert-ApkReleaseSigner -CertText $mixed -ExpectedDigest $pin -Variant lite -SigningDir "C:\\signing\\t3code-plus"',
          "} catch {",
          "$mixedFailed = $true",
          '  if ($_.Exception.Message -notmatch "does not match") { throw $_.Exception.Message }',
          '  if ($_.Exception.Message -notmatch "CN=Other") { throw $_.Exception.Message }',
          "}",
          'if (-not $mixedFailed) { throw "mixed V2 and V3 certificates were accepted" }',
          '$imageSource = "const val MIME = `"image/*`"`nprivate const val CERT_SHA256: String = `"$pin`""',
          "$imagePin = Get-KotlinConstHex -Source $imageSource -Name CERT_SHA256",
          'if ($imagePin -ne $pin) { throw "typed pin $imagePin" }',
          '$second = $imageSource + "`nconst val CERT_SHA256 = `"not-hex`""',
          "$two = $false",
          "try { Get-KotlinConstHex -Source $second -Name CERT_SHA256 } catch {",
          "$two = $true",
          '  if ($_.Exception.Message -notmatch "found 2") { throw $_.Exception.Message }',
          "}",
          'if (-not $two) { throw "a second declaration was accepted" }',
          '$spaced = Invoke-CapturedNativeCommand -FilePath $args[5] -ArgumentList @("verify", "--print-certs", "app.apk")',
          'if ($spaced.ExitCode -ne 0) { throw "spaced exit $($spaced.ExitCode) $($spaced.Stderr)" }',
          'if ($spaced.Stdout -notmatch "spaced-ok") { throw "spaced stdout $($spaced.Stdout)" }',
          '$bad = Invoke-CapturedNativeCommand -FilePath $args[6] -ArgumentList @("verify", "--print-certs", "app.apk")',
          "$rejected = $false",
          "try { Assert-ApkSignerResult -Captured $bad } catch {",
          "$rejected = $true",
          '  if ($_.Exception.Message -notmatch "exit code 3") { throw $_.Exception.Message }',
          "}",
          'if (-not $rejected) { throw "nonzero apksigner was accepted" }',
          "$resolved = Resolve-ApkSigner -BuildToolsRoot $args[7]",
          'if ($resolved -notmatch "36\\.0\\.0") { throw "fallback $resolved" }',
          '$empty = Join-Path $args[8] "no-signer"',
          'New-Item -ItemType Directory -Force -Path (Join-Path $empty "37.0.0") | Out-Null',
          "$missing = $false",
          "try { Resolve-ApkSigner -BuildToolsRoot $empty } catch {",
          "$missing = $true",
          '  if ($_.Exception.Message -notmatch "refusing to publish an unchecked APK") { throw $_.Exception.Message }',
          "}",
          'if (-not $missing) { throw "missing apksigner was accepted" }',
          "$fresh = 'applicationId \"com.t3tools.t3code\"' + \"`n\" + 'versionCode 52'",
          'if (-not (Test-StaleGeneratedAndroidGradle -Gradle $fresh -ExpectedPackage "com.t3tools.t3code" -ExpectedVersionCode "52")) { throw "unsigned gradle was fresh" }',
          '$wiring = "signingConfig signingConfigs.findByName(`"localRelease`")"',
          '$current = $fresh + "`nlocalRelease {`n    storeFile file(`"x`")`n}`nbuildTypes {`n    release {`n        $wiring`n    }`n}"',
          'if (Test-StaleGeneratedAndroidGradle -Gradle $current -ExpectedPackage "com.t3tools.t3code" -ExpectedVersionCode "52") { throw "signed gradle was stale" }',
          '$commented = $fresh + "`n// localRelease {`n// $wiring"',
          'if (-not (Test-StaleGeneratedAndroidGradle -Gradle $commented -ExpectedPackage "com.t3tools.t3code" -ExpectedVersionCode "52")) { throw "a comment counted as the release key" }',
          '$wiringOnly = $fresh + "`n" + $wiring',
          'if (-not (Test-StaleGeneratedAndroidGradle -Gradle $wiringOnly -ExpectedPackage "com.t3tools.t3code" -ExpectedVersionCode "52")) { throw "wiring without a definition counted as current" }',
          '$definedOnly = $fresh + "`nlocalRelease {`n    storeFile file(`"x`")`n}"',
          'if (-not (Test-StaleGeneratedAndroidGradle -Gradle $definedOnly -ExpectedPackage "com.t3tools.t3code" -ExpectedVersionCode "52")) { throw "a definition without release wiring counted as current" }',
          'if (-not (Test-StaleGeneratedAndroidGradle -Gradle $current -ExpectedPackage "com.t3tools.t3code.lite" -ExpectedVersionCode "52")) { throw "wrong package was fresh" }',
          'if (-not (Test-StaleGeneratedAndroidGradle -Gradle $current -ExpectedPackage "com.t3tools.t3code" -ExpectedVersionCode "99")) { throw "wrong versionCode was fresh" }',
        ].join("\r\n"),
      );
      const ran = NodeChildProcess.spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          probe,
          buildScript,
          fake,
          kotlin,
          certs,
          certs37,
          spacedSigner,
          failing,
          tools,
          dir,
        ],
        { encoding: "utf8", timeout: 30_000, windowsHide: true },
      );
      expect(ran.status, `${ran.stdout}\n${ran.stderr}`).toBe(0);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  },
);
