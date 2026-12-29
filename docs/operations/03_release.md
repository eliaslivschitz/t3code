# Release Runbook

Unified release workflow: `.github/workflows/release.yml`. Beta is a product label, not a release channel—channels remain `stable` and `nightly` (plus `preview` for maintainer test builds). Changing the label strands macOS installs older than `keepMacAppName` in `DesktopUpdates.ts`: they are renamed and do not relaunch, so wait until few remain.

## Channels and triggers

- **Stable (`channel=stable` on `main`, or pushing a `vX.Y.Z` tag):** Manual dispatch promotes the commit from the **highest published nightly version** using its base version unless overridden. Pushing a `vX.Y.Z` tag ships that exact commit. Finalization commits version bumps to `main` using `RELEASE_APP_ID` / `RELEASE_APP_PRIVATE_KEY`.
- **Nightly (scheduled every 30 min when new commits exist and >=6 h elapsed, or manual `channel=nightly` on `main`):** Publishes a GitHub prerelease, `nightly` desktop updater channel, `nightly` npm dist-tag, hosted `nightly` web alias, and marketing site. Does not bump versions on `main`.
  - Pause/resume automatic nightlies: `gh variable set PAUSE_NIGHTLY -b true -R pingdotgg/t3code` / `gh variable delete PAUSE_NIGHTLY -R pingdotgg/t3code`.
- **Preview (`channel=preview`, any branch—default dispatch channel):** Exercises build, signing, notarization, and smoke tests into a **draft** GitHub release and skips npm, web, AUR, and announcements. **Never publish a preview draft or push a test tag**—there is no dry-run tag path (any non-nightly `v*` tag publishes stable), and published preview tags hide nightlies from the update feed. Rebase onto `main` before dispatching `preview`.
- **PR macOS previews:** Applying the `preview:mac` label triggers a two-workflow split (`desktop-macos-preview.yml` builds the untrusted JS bundle; `desktop-macos-preview-publish.yml` checks author trust against `main`'s `.github/VOUCHED.td`, packages/signs using `main`, and publishes to rolling `desktop-preview`). One-shot per commit; label is removed automatically.

## Critical release invariants

- **Server self-update ordering:** Connected servers update to the exact client version by downloading the GitHub Release CLI archive (or `npx t3@<version>`). Keep the release graph order strictly: `release` (CLI archives + `SHA256SUMS` + desktop installers) → `publish_cli` (`t3` npm launcher) → `deploy_web` (hosted channel alias). Never publish clients before the archives and npm launcher exist.
- **Publishing is all or nothing:** `.github/scripts/publish-release.cjs` uploads every file to a draft, then makes it public. A re-run reuses the draft a failed attempt left. A release that is already public is never changed; to replace its files, delete the release first.
- **Standalone CLI archives & Node pin:** `engines.node` in root `package.json` must stay exact (Node SEA builds reject mismatches). There is no macOS x64 CLI archive (SEA is unsupported there; x64 desktop uses Electron).
- **Smoke fixture:** `scripts/fixtures/desktop-launch` is intentionally an old SQLite snapshot to verify forward migrations on packaged builds—never regenerate it on schema changes.
- **Managed policy fixtures:** `apps/server/src/policy/fixtures/v*.json` are frozen policy snapshots from shipped releases—never edit or delete their keys on schema changes. On each stable release, copy `apps/server/src/policy/fixtures/current.json` to `vX.Y.Z.json` and freeze any new Windows Group Policy names in `apps/server/src/policy/policyTemplates.test.ts`.
- **Hosted web & marketing:** Vercel Git auto-deployments stay disabled (`apps/{web,marketing}/vercel.ts`). Releases build with `--skip-domain` and alias `app.t3.codes` / `latest.app.t3.codes` (stable) or `nightly.app.t3.codes` + marketing (nightly) only after publication.

## Update feed

The desktop updater takes the higher version from GitHub's `releases.atom` and the `update-feed` release's `nightly.json`. It can also scan the GitHub API if Atom has no nightly. **Never delete the `update-feed` release.**

- **Retrying a release.** Once a higher nightly ships, start a fresh run on `main`. Retrying an older run can use an old workflow that predates the rollback check.
- **Pointer failure.** Each nightly and unpaused scheduled run checks `nightly.json` against the highest published nightly version and verifies repairs at the public download URL. Check the download and the GitHub release assets if verification fails. The next scheduled run retries the repair.
- **Atom warning.** Older installs rely on the first nightly among GitHub's ten most recent tags. GitHub can lag just after publication. If the warning persists, inspect the tags in the job log. Only remove confirmed stray tags. Converting a release to a draft leaves its tag in place.
- **To pull a bad nightly:** delete its release and tag, run `gh release delete-asset update-feed nightly.json` (so installs fall back until the next tick rewrites it), and move npm's `nightly` dist-tag back with `npm dist-tag add t3@<last-good> nightly`.

## T3 Connect relay deployment

`.github/workflows/deploy-relay.yml` deploys Alchemy stage `prod` on every push to `main`. See [infra/relay/README.md](../../infra/relay/README.md#deployment-ci) for required variables/secrets. Keep `.env.example` in sync with `production` public identifiers so preview builds work off non-`main` branches. After editing a secret/variable, manually run **Deploy T3 Connect relay** (with `force` unchecked).

Labeling a same-repo PR `relay:preview` deploys stage `pr-<number>` (cleaned up on unlabel/close).

### Managed tunnel cleanup rollout

`RELAY_TUNNEL_CLEANUP_MODE` and `RELAY_LEGACY_TUNNEL_CLEANUP_MODE` accept `off` (default), `dry-run`, or `enabled` and take effect on the next relay deploy (without `force`). Monitor `relay.managed_endpoint_reaper.sweep` spans in Axiom. To stop cleanup during an incident, set the mode to `off` and redeploy the relay.

## Mobile releases

- **iOS TestFlight / App Store:** Merges to `main` publish compatible OTAs and build TestFlight prereleases (`testflight` profile at `3.0.0`). To cut an App Store build, dispatch **Mobile EAS Production** (`mode=build`, `profile=production`, `platform=ios`, explicit version). Before shipping `3.0.0` to the App Store, advance `build.testflight.env.T3CODE_MOBILE_VERSION` in `apps/mobile/eas.json` to the next unreleased major.
- **Android APK mirror:** `.github/workflows/mobile-android-apk.yml` polls Google Play Alpha hourly and mirrors new Play-signed universal APKs to `android-beta-<build-number>` prereleases (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`). Nightlies attach the latest internal-testing APK when available.

### Private Android Plus updates

For an approved personal Plus release, run the planner from a checkout of the candidate commit, against the installed receipts. It skips an app whose newest release in the delivery queue beside the receipts already has every change that reaches it, measures the others, and records one paired plan. An agent does not decide APK versus OTA: see [how an update reaches each device](./update-route.md).

```sh
node scripts/personal-android-release.ts --source <full-sha-on-local-main> --receipts installed.json --ledger <private-release-ledger> --measure-candidates
```

`installed.json` holds one receipt for Plus and, when one exists, Lite. Each receipt has `variant`, `package`, `sourceSha`, `runtime`, `updateCertificate`, `privateRouteVerified`, and `installed`. Set `installed` to true only after the device confirms that build is running. An installed receipt alone records an APK (`missing-compatibility-evidence`). OTA also needs `candidates.plus` or `candidates.lite`, a runtime and update certificate measured from the candidate commit, and those values must match the installed receipt or an APK that the phone can still get. The planner never copies them from the receipt. `--measure-candidates` measures them and ignores those in the file, and a measurement that fails twice fails the plan. A diff that misses one app records a skip for it. No Android files records nothing. A delivery receipt uses the same fields with `installed: false`. The planner does not diff from it and does not reuse its runtime or certificate. It records an APK with reason `install-unverified`, unless the APK that waits already has every change. Add `--dry-run` to print the plan without writing it. `--base <sha>` forces one diff, and only for a receipt with `installed: true`. `--approval approved-plus.json` still accepts a hand-written plan.

The [main watcher](#main-watcher) runs that plan. Do not hand it to a thread. It builds both variants from the plan's exact clean source and records version codes, signing identities, runtimes, artifact digests and delivery/activation evidence separately. Lite keeps its own conversation, assets and key. A Git push never starts a personal release; only the opt-in watcher does, for new commits on local `main`.

Install the signed Plus APK once. To pack a later JavaScript or asset change by hand, run `node scripts/pack-plus-update.ts --key <private-key.pem> --since <commit of the installed APK> --output release.t3update` from the release checkout. The private key must match the public certificate in the APK. Use the same native sources and build environment as the APK so Expo computes the same Android runtime fingerprint. `--since` lets the phone say what the update changes, and offer it on the pages it changes.

Call `android_push_file` with the archive's `localPath` and the paired Plus device's current `clientId`. Omit `phonePath` and `install`. Plus imports its own signed update by default. For a signed Lite release, also pass `updateTarget: "lite"`. The target verifies the release privately and [starts it by itself](./update-route.md#how-an-update-starts). Install APKs with private import support before the first transfer. Native changes and signing certificate rotation require a new APK.

#### Main watcher

`scripts/run-personal-android-release.ts` runs a release without an agent: it checks the commit out in a worktree under `--worktree-root` (a short path by default on Windows), plans with `--measure-candidates`, allocates version codes from the commit's `app.config.ts` floor, builds and signs each job, and queues each app for delivery as soon as it is ready. Receipts, ledger, version codes and the delivery queue live in `~/.t3/android-release` (`T3_ANDROID_RELEASE_STATE_DIR`). A success writes no thread message. A build failure is retried once, still with no message. If that retry fails, `--repair-thread` or `T3_ANDROID_REPAIR_THREAD_ID` receives one repair request and must not report success; it messages the intake thread only when the repair cannot finish. With no repair thread, the failure is sent once to the intake thread (`T3_ANDROID_ESCALATION_THREAD_ID`) or `T3_ANDROID_ESCALATION_WEBHOOK_URL`. `scripts/start-android-release-watcher.ps1` (`-InstallScheduledTask` registers it at logon) runs that pipeline for each new commit on local `refs/heads/main` and cancels an in-flight build for an older commit. Nothing runs unless the watcher is started. For the opt-in host worker, see [personal Android delivery and cutover](./personal-android.md#delivery-and-confirmation). The runner only enqueues artifacts. The legacy drain and manual confirmation commands are for hosts using the legacy consumer.

### Personal Plus APK handoff

`android_devices` lists live bridge connections and Plus installs enrolled in the host's update mailbox (`source: "mailbox"`, with `pendingUpdateCount`). Plus enrolls whenever it connects, unless background updates are turned off in its Android settings. When the target has no live connection, or the push fails because the phone disconnected or timed out, `android_push_file` queues an `.apk` or `.t3update` sent without `phonePath` in that mailbox and returns `queued: true` with a `jobId`. Plus downloads queued jobs in the background and resumes interrupted downloads; a job expires after 72 hours. Other transfers, and phones that are not enrolled, still fail: reopen Plus, wait until the intended client appears in `android_devices`, and retry. Doze can defer network work even on a connected phone. A force-stopped app needs to be opened again. A powered-off phone cannot receive anything until it is back online.

For a verified Plus APK, `install=true` stages the file and reports whether the update notification was posted. It does not mean Android started or completed installation. The notification has **Auto Blocker settings** and **Install update** actions. Samsung documents the manual route under **Settings > Security and privacy > Auto Blocker**. Plus opens Android's supported security settings or general Settings and never changes Auto Blocker. **Install update** opens the Android installer with the verified APK. Android still enforces installation permissions, signature checks, and user confirmation. The notification expires after 24 hours. If Android clears the app cache sooner, send the APK again.

For a Lite APK on a phone already running signed Lite and an updated Plus, use the existing Android tools in two calls. Upload with `android_push_file` to a unique `cache:/<name>.apk` path, omitting `install` and `updateTarget`. Then call `android_act` with `method: "installApk"` and `params: { "apkTarget": "lite", "path": "<same cache path>", "sha256": "<upload digest>" }`, targeting the same Plus client ID. Plus verifies the cached download, Lite's installed release signer, and the newer APK before posting its notification. The reply means staged and reports whether the notification was posted. It does not mean Android started or completed installation. No server update is needed for this two-call path. Signed `.t3update` imports still use `updateTarget: "lite"`.

## Windows payload topology and update validation

Windows packages the bundled server in `resources/server.asar`, with native modules and large web assets in `server.asar.unpacked` (updates reuse the assets when they did not change), and embeds the matching-architecture Linux CLI archive as `resources/wsl-runtime.tar.gz` + SHA-256 sidecar (passed via `--wsl-runtime`). Avoid whole-package smart unpacking (keeps unpacked file counts and NSIS differential blockmaps bounded). `scripts/build-desktop-artifact.ts` enforces all structural, native-load, and WSL archive checks at build time.

## One-time credentials setup

### npm OIDC trusted publishing

Configure `t3` on npm with GitHub Actions Trusted Publishing for `.github/workflows/release.yml` (the workflow publishes only the `t3` launcher tarball via `npm publish --provenance`). Set the publisher's environment to `production`, which `publish_cli` declares.

### Apple signing and notarization (macOS)

- **Secrets:** `CSC_LINK` (base64 `.p12`), `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (raw `.p8`), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE` (base64 profile for `com.t3tools.t3code` with Associated Domains).
- **Variables:** `APPLE_TEAM_ID`, optional `CLERK_PASSKEY_RP_DOMAINS`.
- The packager only enables passkey entitlements (`keychain-access-groups`, `com.apple.developer.web-browser.public-key-credential`) present in the provisioning profile; regenerate and re-upload `MACOS_PROVISIONING_PROFILE` after Apple approves managed capabilities. Complete Clerk AASA setup per [Connect setup](./02_connect-setup.md#desktop-passkeys).

### Azure Trusted Signing (Windows)

Set secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_ENDPOINT`, `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`, `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`, and `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME` with an Entra service principal granted Trusted Signing permissions.

## Ongoing stable release checklist

1. Verify the latest nightly (desktop launch, `npm view t3@<version> version`, remote server update + DB migration smoke test).
2. Dispatch **Release** on `main` with `channel=stable` (leave `version` blank unless overriding the nightly's base version).
3. Confirm the commit `Preflight` reports matches the verified nightly, then verify `release` → `publish_cli` → `deploy_web` all succeed.
4. Smoke-test the published artifacts.
