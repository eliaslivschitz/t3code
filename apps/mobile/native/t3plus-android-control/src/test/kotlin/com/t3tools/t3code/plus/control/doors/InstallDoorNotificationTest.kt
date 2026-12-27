package com.t3tools.t3code.plus.control.doors

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import android.widget.Button
import android.widget.TextView
import androidx.core.view.allViews
import com.t3tools.t3code.plus.control.LitePairGate
import com.t3tools.t3code.plus.control.R
import com.t3tools.t3code.plus.control.UpdatesActivity
import com.t3tools.t3code.plus.control.UpdateReview
import com.t3tools.t3code.plus.control.mailbox.BuildMonitorAvailability
import com.t3tools.t3code.plus.control.mailbox.BuildMonitorSnapshot
import com.t3tools.t3code.plus.control.mailbox.MailboxEnrollmentStore
import com.t3tools.t3code.plus.control.mailbox.RemoteAndroidBuild
import com.t3tools.t3code.plus.control.mailbox.RemoteBuildError
import com.t3tools.t3code.plus.control.mailbox.RemoteBuildJob
import com.t3tools.t3code.plus.control.mailbox.RemoteHeavyQueueJob
import com.t3tools.t3code.plus.control.mailbox.RemoteHeavyQueueStatus
import com.t3tools.t3code.plus.control.mailbox.UpdateNews
import com.t3tools.updates.UpdateStart
import java.io.File
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33])
class InstallDoorNotificationTest {
    private val app: Application get() = RuntimeEnvironment.getApplication()
    private val manager: NotificationManager get() = app.getSystemService(NotificationManager::class.java)

    private fun offer(lite: Boolean = false, build: String = "abc123") =
        UpdateNews.apk(app, lite, "2.6.2+$build", 37, File(app.filesDir, "$build.apk"), "$lite-$build")

    @Test
    fun bothApksAndServerSummariesShareOneReviewDestination() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        shadowOf(manager).setNotificationsEnabled(true)
        assertTrue(offer())
        assertTrue(offer(lite = true))
        for (target in listOf("plus", "lite")) {
            NotifyDoor(app).handle("post", JSONObject().put("id", "release-apk-$target")
                .put("title", "APK vc37 ready to install").put("text", "New camera\nWhy an APK: Native changes"))
            assertEquals("New camera", UpdateNews.latest(app, target)!!.getJSONArray("changes").getString(0))
        }
        UpdateNews.details(app, "plus", JSONObject().put("title", "APK vc36 ready to install").put("text", "Old release"))
        assertEquals("New camera", UpdateNews.latest(app, "plus")!!.getJSONArray("changes").getString(0))
        val notice = manager.activeNotifications.single().notification
        assertTrue(notice.actions.isNullOrEmpty())
        assertEquals(UpdatesActivity::class.java.name, shadowOf(notice.contentIntent).savedIntent.component?.className)
        val staged = File(app.filesDir, InstallDoor.MAILBOX_STAGED_DIR).apply { mkdirs() }
        File(staged, "abc123.apk").writeText("fixture")
        assertEquals(listOf("T3Code+ #37", "T3 Lite #37"), waiting())
        val screen = Robolectric.buildActivity(UpdatesActivity::class.java).setup().get()
        assertTrue(manager.activeNotifications.isEmpty())
        assertEquals(null, shadowOf(screen).nextStartedActivity)
        val install = screen.window.decorView.allViews.filterIsInstance<Button>()
            .single { it.text == screen.getString(R.string.plus_update_install, "T3Code+") }
        assertTrue(install.isEnabled)
        assertEquals(2, waiting().size)
        assertTrue(offer())
        assertTrue(manager.activeNotifications.isEmpty())
    }

    private fun waiting() = UpdateReview.read(app).filter { it.available }.map { it.summary }

    @Test
    fun settingsOnlyOffersExistingFilesNewerThanTheInstalledBuild() {
        shadowOf(manager).setNotificationsEnabled(false)
        offer()
        assertTrue(waiting().isEmpty())
        val file = File(app.filesDir, InstallDoor.MAILBOX_STAGED_DIR + "/abc123.apk")
        file.parentFile!!.mkdirs()
        file.writeText("fixture")
        assertEquals(listOf("T3Code+ #37"), waiting())
        val installed = app.packageManager.getPackageInfo(app.packageName, 0)
        installed.longVersionCode = 37
        shadowOf(app.packageManager).installPackage(installed)
        assertTrue(waiting().isEmpty())
        assertTrue(UpdateReview.read(app).single().applied)
        assertTrue(manager.activeNotifications.isEmpty())
    }

    @Test
    fun onlyTheMatchingLiteLaunchClearsItsDownloadedUpdate() {
        val lite = android.content.pm.PackageInfo().apply {
            packageName = LitePairGate.PACKAGE
            applicationInfo = android.content.pm.ApplicationInfo().apply { packageName = LitePairGate.PACKAGE }
        }
        shadowOf(app.packageManager).installPackage(lite)
        val item = JSONObject().put("updateId", "new").put("received", System.currentTimeMillis())
        UpdateNews.preferences(app).edit().putString("latest-lite", item.toString()).apply()
        UpdateNews.liteStarted(app, "previous")
        assertEquals(listOf("T3 Lite OTA"), waiting())
        UpdateNews.liteStarted(app, "new")
        assertTrue(waiting().isEmpty())
        assertTrue(UpdateReview.read(app).single().applied)
    }

    @Test
    fun foregroundOfferOpensTheSameReviewWithoutAnAndroidNotification() {
        val activity = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
        val lifecycle = UpdateStart({ null })
        lifecycle.onActivityResumed(activity)
        try {
            shadowOf(manager).setNotificationsEnabled(false)
            assertTrue(offer())
            assertTrue(offer(lite = true))
            assertTrue(manager.activeNotifications.isEmpty())
            val content = activity.findViewById<android.view.ViewGroup>(android.R.id.content)
            assertTrue(content.findViewWithTag<android.view.View>("t3-update-notice").performClick())
            assertEquals(UpdatesActivity::class.java.name, shadowOf(activity).nextStartedActivity.component?.className)
            assertEquals(null, content.findViewWithTag<android.view.View>("t3-update-notice"))
        } finally {
            lifecycle.onActivityPaused(activity)
        }
    }

    @Test
    fun rejectsCrossVariantWrongSignerAndStaleLiteApks() {
        val lite = LitePairGate.PACKAGE
        val signer = setOf(LitePairGate.CERT_SHA256)
        verifyLiteApk(lite, signer, version = 14, installedVersion = 13)
        assertThrows(FilesDoor.Failure::class.java) { verifyLiteApk("com.t3tools.t3code.plus", signer, 14, 13) }
        assertThrows(FilesDoor.Failure::class.java) { verifyLiteApk(lite, setOf("wrong"), 14, 13) }
        assertThrows(FilesDoor.Failure::class.java) { verifyLiteApk(lite, emptySet(), 14, 13) }
        assertThrows(FilesDoor.Failure::class.java) { verifyLiteApk(lite, signer, 13, 13) }
        assertThrows(FilesDoor.Failure::class.java) { verifyLiteApk(lite, signer, 12, 13) }
    }

    @Test
    fun requiresPrivateApkPathDigestAndAnInstalledLiteBeforeStaging() {
        val door = InstallDoor(app)
        val offer = JSONObject().put("apkTarget", "lite").put("path", "cache:/incoming-lite.apk")
        assertThrows(IllegalArgumentException::class.java) {
            runBlocking { door.handle(offer, null) }
        }
        offer.put("sha256", "a".repeat(64))
        val failure = assertThrows(FilesDoor.Failure::class.java) {
            runBlocking { door.handle(offer, null) }
        }
        assertTrue(failure.message.orEmpty().contains("before requesting an update"))
        for (badSource in listOf(
            JSONObject().put("url", "https://fixture.invalid/lite.apk"),
            JSONObject().put("path", "/sdcard/Download/Lite.apk"),
            JSONObject().put("path", "cache:/lite.t3update"),
        )) {
            badSource.put("apkTarget", "lite").put("sha256", "a".repeat(64))
            assertThrows(IllegalArgumentException::class.java) {
                runBlocking { door.handle(badSource, null) }
            }
        }
    }

    @Test
    fun reportsDisabledNotificationsWithoutPosting() {
        shadowOf(manager).setNotificationsEnabled(false)
        assertFalse(offer())
        assertTrue(manager.activeNotifications.isEmpty())
    }

    @Test
    fun updatesActivityRendersLiveBuildMonitorHeavyQueueAndExpandableLog() {
        val screen = Robolectric.buildActivity(UpdatesActivity::class.java).setup().get()
        fun texts() = screen.window.decorView.allViews.filterIsInstance<TextView>().map { it.text.toString() }

        assertTrue(texts().contains(screen.getString(R.string.update_empty)))

        val now = System.currentTimeMillis()
        val runningBuild = RemoteAndroidBuild(
            state = "building",
            sourceSha = "1234567890abcdef1234567890abcdef12345678",
            shortSha = "1234567890",
            commitSubject = "feat(mobile): live build monitor",
            attempt = 2,
            stage = "building",
            stageStartedAt = now - 60_000L,
            startedAt = now - 125_000L,
            updatedAt = now - 2_000L,
            activeVariant = "plus",
            currentTask = ":app:compileReleaseKotlin",
            heavyQueue = RemoteHeavyQueueStatus(
                state = "waiting",
                label = "release plus",
                since = now - 90_000L,
                waitingForMemory = false,
                aheadCount = 1,
                running = listOf(RemoteHeavyQueueJob("check", "check:changed", 4)),
            ),
            jobs = listOf(
                RemoteBuildJob(
                    variant = "plus",
                    action = "apk",
                    status = "waiting-turn",
                    versionCode = 74,
                    reason = "Native changes: UpdatesActivity.kt",
                    summary = null,
                    startedAt = null,
                    finishedAt = null,
                    deliveryState = null,
                ),
                RemoteBuildJob(
                    variant = "lite",
                    action = "skip",
                    status = "skipped",
                    versionCode = null,
                    reason = "No Lite changes",
                    summary = null,
                    startedAt = null,
                    finishedAt = null,
                    deliveryState = null,
                ),
            ),
            logUpdatedAt = now - 2_000L,
            logTail = listOf("> Task :app:bundleReleaseJsAndAssets", "> Task :app:compileReleaseKotlin"),
            error = null,
        )
        screen.applyBuildSnapshot(
            BuildMonitorSnapshot(
                environmentId = "env-pc",
                configured = true,
                watcherRunning = true,
                build = runningBuild,
                hasPendingMailboxJobs = false,
                fetchedAtMs = now,
            ),
        )

        val visible = texts()
        assertFalse(visible.contains(screen.getString(R.string.update_empty)))
        assertTrue(visible.any { it.contains(screen.getString(R.string.build_status_queued)) && it.contains(screen.getString(R.string.build_attempt, 2)) })
        assertTrue(visible.any { it.contains("1234567890") && it.contains("live build monitor") })
        assertTrue(visible.any { it.contains("T3Code+") && it.contains("APK #74") })
        assertTrue(visible.any { it.contains("T3 Lite") })
        assertTrue(visible.contains(":app:compileReleaseKotlin"))
        assertTrue(visible.contains(screen.getString(R.string.build_queue_title)))
        // Log is collapsed by default and expands on tap.
        assertFalse(visible.any { it.contains("> Task :app:bundleReleaseJsAndAssets") })

        val showLog = screen.window.decorView.allViews.filterIsInstance<Button>()
            .single { it.text == screen.getString(R.string.build_log_show) }
        showLog.performClick()
        assertTrue(texts().any { it.contains("> Task :app:bundleReleaseJsAndAssets") })

        // Failed build shows error stage and redacted message.
        screen.applyBuildSnapshot(
            BuildMonitorSnapshot(
                environmentId = "env-pc",
                configured = true,
                watcherRunning = true,
                build = runningBuild.copy(
                    state = "failed",
                    heavyQueue = null,
                    logTail = emptyList(),
                    currentTask = null,
                    error = RemoteBuildError("build-apk:plus", "Gradle assembleRelease exited 1"),
                ),
                hasPendingMailboxJobs = false,
                fetchedAtMs = now,
            ),
        )
        val failedTexts = texts()
        assertTrue(failedTexts.any { it.contains(screen.getString(R.string.build_status_failed)) })
        assertTrue(failedTexts.contains(screen.getString(R.string.build_error_stage, "build-apk:plus")))
        assertTrue(failedTexts.contains("Gradle assembleRelease exited 1"))
    }

    @Test
    fun updatesActivityHandlesLegacy404AndUnreachableMonitorStates() {
        MailboxEnrollmentStore.setEnabled(app, false)
        val screen = Robolectric.buildActivity(UpdatesActivity::class.java).setup().get()
        fun texts() = screen.window.decorView.allViews.filterIsInstance<TextView>().map { it.text.toString() }
        val now = System.currentTimeMillis()

        // Legacy 404 server with pending mailbox updates must NOT show "No updates waiting".
        screen.applyBuildSnapshot(
            BuildMonitorSnapshot(
                environmentId = null,
                configured = false,
                watcherRunning = false,
                build = null,
                hasPendingMailboxJobs = true,
                fetchedAtMs = now,
                availability = BuildMonitorAvailability.UNSUPPORTED,
            ),
        )
        val legacyPending = texts()
        assertFalse(legacyPending.contains(screen.getString(R.string.update_empty)))
        assertTrue(legacyPending.contains(screen.getString(R.string.build_pending_updates)))
        assertTrue(legacyPending.contains(screen.getString(R.string.build_monitor_unsupported)))

        // Legacy 404 server with no pending updates still explains live monitoring needs a newer server.
        screen.applyBuildSnapshot(
            BuildMonitorSnapshot(
                environmentId = null,
                configured = false,
                watcherRunning = false,
                build = null,
                hasPendingMailboxJobs = false,
                fetchedAtMs = now + 1,
                availability = BuildMonitorAvailability.UNSUPPORTED,
            ),
        )
        val legacyIdle = texts()
        assertTrue(legacyIdle.contains(screen.getString(R.string.update_empty)))
        assertTrue(legacyIdle.contains(screen.getString(R.string.build_monitor_unsupported)))

        // Unreachable PC shows unknown/unreachable state rather than falsely claiming no updates.
        screen.applyBuildSnapshot(
            BuildMonitorSnapshot(
                environmentId = null,
                configured = false,
                watcherRunning = false,
                build = null,
                hasPendingMailboxJobs = false,
                fetchedAtMs = now + 2,
                availability = BuildMonitorAvailability.UNREACHABLE,
            ),
        )
        val unreachable = texts()
        assertFalse(unreachable.contains(screen.getString(R.string.update_empty)))
        assertTrue(unreachable.contains(screen.getString(R.string.build_monitor_unreachable)))
    }
}
