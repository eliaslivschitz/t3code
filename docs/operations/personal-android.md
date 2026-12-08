# Personal Android releases (fork only)

This fork ships personal T3Code+ (Plus) and T3 Lite Android builds to Elias's phone. Upstream does not have this route. Keep iOS, T3 Host, and upstream CI previews separate.

## Routing

[המסלול הבלעדי לעדכוני אנדרואיד](t3-thread://v2/db0adc8a-8db5-4f33-a9f2-4d5a8a6845e6/mcp:launch:ce0609857a22ed79f3ba196fdbaa9068879802d8da941cacb59cca69d89738ba) is the sole intake for personal Plus and Lite releases. Feature threads can develop and test locally. Queue release requests there with `t3_thread_send` and include the product and variant, source commit or exact worktree, requested changes, tests, and delivery target.

Intake runs the [paired release planner](./03_release.md#private-android-plus-updates) (`node scripts/personal-android-release.ts --source <sha> --receipts <installed.json> --ledger <ledger>`). The script diffs that commit against the installed receipts and records APK, OTA, or a Lite skip. OTA requires a separate candidate runtime and update certificate measured from that commit; an installed receipt alone records an APK. Do not decide `nativeChanged`, runtime compatibility, or Lite applicability in conversation. Only that recorded plan is queued to [Unify APK Build Workflow](t3-thread://v2/db0adc8a-8db5-4f33-a9f2-4d5a8a6845e6/fa5fc367-6910-4bfc-b4c2-4f3453c532b9), which handles version allocation, packaging, signing, and delivery. When the [main watcher](./03_release.md#main-watcher) runs, it does the same for each new local `main` commit and reports failures to the intake thread.

## APK or OTA

Use OTA only when the installed package and variant, runtime fingerprint, and update-signing certificate match, and the distribution route has been verified. The current private route uses signed `.t3update` files. Plus and Lite ship with `.invalid` Expo URLs, so do not assume network OTA is available. Changes to Kotlin, the Android manifest, native dependencies, the runtime fingerprint, or the update certificate or Expo URL embedded in the APK require a new APK.

## Build source

The release thread reconciles the requested changes into committed local `main` before packaging. Build from that exact commit in a clean Git checkout at a short Windows path, with no source overlays from manual copies. Treat `C:/t3p` and `C:/tpwa14r` as historical build snapshots, not source. `C:/t3w` is a junction to the shared checkout, not a clean build checkout.

## Records and delivery

For each release, record source SHA, app/package, Android version code, signing certificate fingerprint, runtime version and update ID for OTA, and artifact SHA-256. Do not reuse an APK version code for different content for the same package. Confirm delivered, installed, and OTA activated as separate states. Use `android_devices` then `android_push_file` with the current Fold 8 clientId when delivery to Elias is requested.

For the initial consolidation only, verify full-height WhatsApp conversations, return to the bottom dock, Gemini Live, and update support. Once Elias confirms that baseline, delete this paragraph. For later releases, verify what changed and investigate any reported regression.
