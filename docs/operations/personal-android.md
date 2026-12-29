# Personal Android releases (fork only)

This fork ships personal T3Code+ (Plus) and T3 Lite Android builds to Elias's phone. Upstream does not have this route. Keep iOS, T3 Host, and upstream CI previews separate.

## Routing

[המסלול הבלעדי לעדכוני אנדרואיד](t3-thread://v2/db0adc8a-8db5-4f33-a9f2-4d5a8a6845e6/mcp:launch:ce0609857a22ed79f3ba196fdbaa9068879802d8da941cacb59cca69d89738ba) is where a personal Plus or Lite release failure is reported. Feature threads can develop and test locally. They do not queue a release with `t3_thread_send`.

The [main watcher](./03_release.md#main-watcher) is the release process. It runs the [paired release planner](./03_release.md#private-android-plus-updates) for each new local `main` commit, then allocates, packages, signs, and queues artifacts for delivery. Where [heavy jobs take turns](./00_development.md#heavy-jobs-one-at-a-time), each app waits for its own turn before its time limit starts, and `build.log` says so. The planner compares that commit with the newest release of each app and with the installed receipts, and records APK, OTA, or a skip for each app, by the [routes that every feature shares](./update-route.md). Do not decide APK or OTA, runtime compatibility, or Lite applicability in conversation. Do not send build progress, allocation requests, or success receipts to this intake thread or to [Unify APK Build Workflow](t3-thread://v2/db0adc8a-8db5-4f33-a9f2-4d5a8a6845e6/fa5fc367-6910-4bfc-b4c2-4f3453c532b9). A success, including a silent retry that then succeeds, produces no thread message. One failed build attempt is retried once with no message. If it is still failing and `T3_ANDROID_REPAIR_THREAD_ID` is set, that repair thread is asked to fix it and must not message anyone when the fix works. It messages this intake thread only when it cannot fix the failure. With no repair thread, the watcher messages this intake thread once.

## APK or OTA

Use OTA only when the installed package and variant, runtime fingerprint, and update-signing certificate match, and the distribution route has been verified. The current private route uses signed `.t3update` files. Plus and Lite ship with `.invalid` Expo URLs, so do not assume network OTA is available. Changes to Kotlin, the Android manifest, native dependencies, the runtime fingerprint, or the update certificate or Expo URL embedded in the APK require a new APK.

## Try a studio page without a release

To try another version of the sound studio, build it with `node packages/sound-studio/build.mjs <file>` and push it to `app:/pages/sound-studio/index.html`. Close the studio on the phone and open it again: it shows the copy in the same screen as always. A copy opens only while its build time is later than that of the page that came with the APK or with the running update, and a page without a build time never opens, so a copy that stays behind cannot hide a later release. `listPages` shows in `built` which of the two opens. To go back to an older page, build it again from its source.

## Build source

The release thread reconciles the requested changes into committed local `main` before packaging. Build from that exact commit in a clean Git checkout at a short Windows path, with no source overlays from manual copies. Treat `C:/t3p` and `C:/tpwa14r` as historical build snapshots, not source. `C:/t3w` is a junction to the shared checkout, not a clean build checkout.

## Windows build cache

The first attempt uses a fresh checkout at a stable short path under the release lock. On repositories with per-worktree Git configuration it omits the vendored `.repos` references. A successful run without Gradle can lend the next frozen install its pnpm virtual store. An APK build consumes it and never saves it back. Gradle writes generated files into those dependencies. The normal retry starts with a fresh install and the release caches disabled.

The release cache lives under `~/.cache/t3code/android-release-v1`. Gradle reuses library outputs. The app still generates its bundle, packages and verifies its own release. For native compilation the optional [Windows x64 ccache 4.14.4](https://github.com/ccache/ccache/releases/tag/v4.14.4) executable goes at `~/.cache/t3code/tools/ccache-4.14.4.exe`. The build checks its digest before using it. No system installation or remote cache is required.

The runner keeps one pnpm store of up to 3 GiB beside the checkout. Gradle entries are trimmed to 1 GiB between builds and ccache targets 960 MiB. The runner skips saving dependencies and enabling build caches below 30 GiB free. It rejects a store after 14 days or a dependency input change. Gradle entries older than 14 days expire at the next build. These limits apply to retained cache files. Active builds need additional space.

To investigate a slow build, open the matching Gradle profile under the release state's `logs/` folder. Task times overlap. Compare the total with the APK log's preparation, Gradle and verification times, and compare cache hits only between runs of the same variant. A manual build with `-Clean` bypasses these caches.

## Delivery and confirmation

The pipeline queues the verified artifact locally. To enable server delivery, set the host environment variable `T3_ANDROID_RELEASE_DELIVERY_CONFIG` to an owner-only JSON file with absolute `releaseDir`, `java` and `apksignerJar` paths, the Fold's `clientId` and `connectProofKeyThumbprint`, the `ownerThread`, optional `repairThread`, and a positive `alertHours`. Restrict write access to these paths and server state to the host operator. Set the watcher's `T3_ANDROID_RELEASE_OBSERVATIONS` to the absolute path of `android-release-delivery/observations.json` under server state. The runner merges installation receipts under the build lock. Build failures use the server outbox while its worker reports the configured target. An unavailable worker or a target mismatch also triggers the configured fallback route and logs the local failure record. After two minutes without acknowledgment the watcher retries the same episode. A configured webhook must deduplicate its Idempotency-Key.

The server polls every 45 seconds and delivers Plus and Lite releases through the Plus enrollment. The planner decides per variant, with or without T3_ANDROID_RELEASE_OBSERVATIONS. When a file that can reach the app changed since its newest release, it measures the runtime fingerprint and update certificate of the new commit. The same values as the observed installed build, or as an APK that the phone can still get, are a signed `.t3update`, and other values are an APK. The worker lists those APKs in `alert-consumer.json` beside the observations; without the list only the installed build counts. Observed installs supply the installed receipt. Every APK job, release record and alert carries the reason shown on the Updates screen, such as the first changed native files with a count, the changed dependency file, the runtime or certificate that differs, or that the previous APK was never observed installed.

The worker offers the newest `.t3update` through the same mailbox path as `android_push_file` and records `imported` when the phone reports it staged. The phone [starts it by itself](./update-route.md#how-an-update-starts) and reports nothing later, so the worker cannot tell when it is running. The phone's version on the Projects page does. The delivery queue's order is the release order: the newest release per variant wins whatever its kind, and nothing older is published even while the newest is unverified. Receipts for every outstanding offer are reconciled before anything is retired. A newer `.t3update` retires APK offers the phone has not staged, but waits for a staged APK with another native part, because that offer cannot be revoked and installing it changes the base runtime. A `.t3update` is offered only if its runtime and certificate equal the newest installed build the worker knows for the variant (installed receipt or its own observation). If they equal an APK that the owner can still install instead, the worker delivers that APK first, as if the `.t3update` were not in the queue yet. Otherwise it is held with a delay alert until an APK or a fresh `.t3update` replaces it. Known limits: a `.t3update` for the installed build that cannot be verified blocks older APKs until something newer replaces it (the delay alert fires after four hours); a staged APK is not offered again while the newest release is a `.t3update` that does not need it; a manual `--source` repack of an older commit reorders the queue and so changes which release is newest. T3Code+ owns the single update notice for both apps. The worker sends APK release notes and the reason through the bridge `notify` method. Plus adds them to the matching build on the Updates screen without posting another notification. Delivery of those details is best effort and stops after about 15 minutes without a connected phone.

Lite APK updates require a pinned Lite installation. An APK stays unconfirmed until the phone reports an observed installation or the same signed version already installed. An expired offer can be offered again; an externally revoked offer is held. A threshold alert names the unresolved release and reason.

For cutover, stop the external drain loop, disable the scheduled drain, and confirm `delivery-drain.lock` is absent. Set `T3_ANDROID_RELEASE_OBSERVATIONS` for the logon launcher and restart the watcher. Recheck that the Fold's `pendingUpdateCount` is 0 after legacy delivery stops. A non-terminal legacy APK with a different digest holds a new offer until it expires. Write the owner-only config JSON, set `T3_ANDROID_RELEASE_DELIVERY_CONFIG`, then enable the server worker with one separately approved server restart. On startup the worker revokes outstanding legacy OTA offers, meaning `.t3update` jobs it did not create itself. On rollback disable the worker, revoke and reconcile its outstanding mailbox offers, then restore a single legacy consumer. A live file transfer or already-staged installer can proceed independently.

Verify what each release changed and investigate any reported regression.

Consolidation baseline checklist (2026-12-04, pending owner confirmation): full-height WhatsApp conversations, return to the bottom dock, Gemini Live, and update support.

## Watcher rollout

Stop, then merge, then start. The merge commit is the next build, so do not restart the watcher in the same step as the merge.

Stop only while it is idle. `watcher-state.json` has no `activeBuildPid`, no `run-personal-android-release` process is running, and `run.lock` is absent. Read the pid from `watcher.lock`, confirm its command line is `watch-personal-android-release`, then kill that pid.

On Windows, run the watcher through the Scheduled Task `T3Code-Android-Main-Release-Watcher` (register once with `scripts/start-android-release-watcher.ps1 -InstallScheduledTask -BuildOnStart`, then start with `Start-ScheduledTask -TaskName 'T3Code-Android-Main-Release-Watcher'`). Never launch the watcher from an agent shell via `wscript`, `Start-Process`, the Startup-folder `T3Code-Android-Release-Watcher.vbs`, or `scripts/start-android-release-watcher.ps1`. T3 Code puts each Windows agent session's process tree in a Job Object (`windowsKillJob`) and terminates it when the agent process exits (Claude when the CLI exits; Codex when the app-server session closes), not when an individual shell command finishes. The job is not kill-on-close, so children survive if T3 itself crashes, but normal agent exit still reaps them.

The delivery drain loop is a separate process. It can keep running across a watcher restart in legacy mode only. Stop it before enabling server delivery.

Merge into local `main`:

```powershell
git merge --no-edit <branch tip>
```

`-BuildOnStart` does not override a parked SHA. Clear the parked state first (`lastAttemptedSha`, and `lastCompletedSha` when it was parked there by mistake), then start.

A protocol-2 dry-run record (`skipped`, `exitCode: 1`) is written only when the runner runs with `--dry-run`. A `lock-busy` outcome has no `exitCode`. Recover a parked SHA while the watcher is stopped: clear that SHA from `lastAttemptedSha`, and from `lastCompletedSha` when it was parked there by mistake, then start. Do not delete `C:\t3rel` worktrees by hand.

`git worktree add`, `remove`, and `prune` hold `run.lock` until git exits. If one is still running after 300s, the stage log and one advisory alert say `git worktree <op> still running after Ns, pid X; holding run.lock`. Leave that process alone. The checkout continues when git exits. The path is reused only after git has exited, the directory is gone, and git no longer lists it.

`Release worktree <path> is still in use` means the directory is still there after git has exited. The watcher retries that SHA after 1 minute, then 5, then 15, and then every 15 minutes until the path is free or main moves. The third refusal alerts once. The alert names the path, and the holder pid when the refusal names one. Do not delete `C:\t3rel` worktrees by hand.

Optional preflight, before starting the watcher. It runs a full checkout and install under `run.lock`, which takes minutes:

```powershell
node scripts/run-personal-android-release.ts --dry-run --no-escalate
```
