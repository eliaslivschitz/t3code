package com.t3tools.t3code.plus.control.mailbox

import android.Manifest
import android.app.Activity
import android.app.Application
import android.app.NotificationManager
import android.content.pm.PackageManager
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.work.ListenableWorker
import androidx.work.WorkManager
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.testing.WorkManagerTestInitHelper
import com.facebook.react.bridge.BridgeReactContext
import com.t3tools.t3code.plus.control.BbAndroidControlModule
import com.t3tools.t3code.plus.control.BbBridgeCoordinator
import com.t3tools.t3code.plus.control.doors.AlreadyInstalledUpdateException
import com.t3tools.t3code.plus.control.doors.FilesDoor
import com.t3tools.t3code.plus.control.doors.UpdateInstallBusyException
import com.t3tools.t3code.plus.control.doors.verifyPlusApk
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.InetAddress
import java.security.MessageDigest
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Base64
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33])
class UpdateMailboxTest {
    private val app: Application get() = RuntimeEnvironment.getApplication()
    private val manager: NotificationManager get() = app.getSystemService(NotificationManager::class.java)
    private lateinit var server: MockWebServer
    private lateinit var keyBackend: InMemoryMailboxKeyBackend

    @Before
    fun setUp() {
        WorkManagerTestInitHelper.initializeTestWorkManager(app)
        keyBackend = InMemoryMailboxKeyBackend()
        MailboxKeyStore.backend = keyBackend
        MailboxEnrollmentStore.clearAllEnrollments(app)
        MailboxEnrollmentStore.setEnabled(app, true)
        UpdateMailboxExecutor.clientFactory = { MailboxClient() }
        UpdateMailboxExecutor.applier = DefaultMailboxArtifactApplier
        server = MockWebServer()
        server.start(InetAddress.getByName("127.0.0.1"), 0)
    }

    @After
    fun tearDown() {
        server.shutdown()
        UpdateMailboxExecutor.applier = DefaultMailboxArtifactApplier
        UpdateMailboxExecutor.clientFactory = { MailboxClient() }
        BuildMonitor.clientFactory = { UpdateMailboxExecutor.clientFactory() }
        BuildMonitor.resetPreferredEnvironment()
        MailboxEnrollmentStore.clearAllEnrollments(app)
    }

    private fun hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun enroll(envId: String = "env-1", token: String = "tok-secret-123"): MailboxEnrollment {
        val baseUrl = "http://127.0.0.1:${server.port}"
        val enrollment = MailboxEnrollment(
            environmentId = envId,
            baseUrl = baseUrl,
            clientId = "t3plus-fold",
            enrollmentId = "enr-1",
            mailboxToken = token,
            expiresAt = "2027-01-01T00:00:00.000Z",
        )
        MailboxEnrollmentStore.saveEnrollment(app, enrollment)
        return enrollment
    }

    @Test
    fun dpopProofIncludesRequiredClaimsAndRetriesOnceOnClockSkew() = runBlocking {
        val enrollment = enroll()
        val seenProofs = mutableListOf<String>()
        val attempts = AtomicInteger(0)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                assertEquals("DPoP ${enrollment.mailboxToken}", request.getHeader("Authorization"))
                val proof = requireNotNull(request.getHeader("DPoP"))
                seenProofs.add(proof)
                val parts = proof.split(".")
                assertEquals(3, parts.size)
                val hdr = JSONObject(String(Base64.getUrlDecoder().decode(parts[0])))
                val pay = JSONObject(String(Base64.getUrlDecoder().decode(parts[1])))
                assertEquals("dpop+jwt", hdr.getString("typ"))
                assertEquals("ES256", hdr.getString("alg"))
                assertEquals("POST", pay.getString("htm"))
                assertEquals(
                    MailboxKeyStore.normalizeHtu("${enrollment.baseUrl}/api/android-updates/mailbox/ping"),
                    pay.getString("htu"),
                )
                val expectedAth = MailboxKeyStore.base64Url(
                    MessageDigest.getInstance("SHA-256").digest(enrollment.mailboxToken.toByteArray()),
                )
                assertEquals(expectedAth, pay.getString("ath"))

                return if (attempts.getAndIncrement() == 0) {
                    val serverDate = DateTimeFormatter.RFC_1123_DATE_TIME.format(
                        ZonedDateTime.now(ZoneOffset.UTC).plusMinutes(10),
                    )
                    MockResponse()
                        .setResponseCode(401)
                        .addHeader("Date", serverDate)
                        .setBody("""{"ok":false,"error":"invalid_dpop_proof","dpopFailureReason":"time_window"}""")
                } else {
                    MockResponse()
                        .setResponseCode(200)
                        .setBody("""{"ok":true,"enrollmentId":"enr-1","clientId":"t3plus-fold","environmentId":"env-1","pendingCount":0}""")
                }
            }
        }

        val res = MailboxClient().ping(enrollment)
        assertTrue(res is MailboxHttpResult.Ok)
        assertEquals(2, seenProofs.size)
        val iat1 = JSONObject(String(Base64.getUrlDecoder().decode(seenProofs[0].split(".")[1]))).getLong("iat")
        val iat2 = JSONObject(String(Base64.getUrlDecoder().decode(seenProofs[1].split(".")[1]))).getLong("iat")
        assertTrue("Second proof should shift iat by server Date skew", iat2 - iat1 >= 500)
    }

    @Test
    fun batterySaverChecksOnOpenOnlyInForegroundAndCoalescesReconnects() = runBlocking {
        val power = shadowOf(app.getSystemService(PowerManager::class.java))
        power.setIsPowerSaveMode(true)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) = MockResponse().setBody("""{"jobs":[]}""")
        }
        suspend fun opened() = UpdateMailboxExecutor.drainAll(app, onOpen = true).checkedEnvironments
        try {
            BbBridgeCoordinator.foreground = true
            assertEquals(0, opened())
            enroll()
            BbBridgeCoordinator.foreground = false
            assertEquals(0, opened())
            BbBridgeCoordinator.foreground = true
            MailboxEnrollmentStore.setEnabled(app, false)
            assertEquals(0, opened())
            MailboxEnrollmentStore.setEnabled(app, true)
            power.setIsPowerSaveMode(false)
            assertEquals(0, opened())
            assertEquals(0, server.requestCount)
            power.setIsPowerSaveMode(true)
            val resume = async { opened() }
            val reconnect = async { opened() }
            assertEquals(1, resume.await() + reconnect.await())
            assertEquals(0, opened())
            assertEquals(1, server.requestCount)
            MailboxEnrollmentStore.updateTelemetry(app) { it.copy(lastAttemptAtMs = System.currentTimeMillis() - 61_000) }
            assertEquals(1, opened())
            assertEquals(2, server.requestCount)

            // Installing T3Code+ restarts it inside the interval. That open still reports the install, once,
            // also when the reconnect read the status first and the install is already a waiting receipt.
            val reported = mutableListOf<JSONObject>()
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.path.orEmpty().endsWith("/receipt")) reported.add(JSONObject(request.body.readUtf8()))
                    return MockResponse().setBody("""{"jobs":[]}""")
                }
            }
            UpdateMailboxExecutor.applier = object : MailboxArtifactApplier by DefaultMailboxArtifactApplier {
                override fun installedStagedVersion(context: android.content.Context, packageName: String, versionCode: Long): Long? = versionCode
                override fun deleteStagedApkFile(context: android.content.Context, stagedFileName: String) = Unit
            }
            fun installed(jobId: String) = MailboxEnrollmentStore.saveStagedApk(
                app,
                StagedPendingApk(
                    environmentId = "env-1",
                    jobId = jobId,
                    target = "plus",
                    stagedFileName = "plus-installed.apk",
                    packageName = app.packageName,
                    versionName = "2.6.3",
                    versionCode = 180L,
                    sha256 = "0".repeat(64),
                    notificationsDisabled = false,
                ),
            )
            installed("job-resumed")
            assertEquals(1, opened())
            assertEquals(0, opened())
            installed("job-reconnected")
            UpdateMailboxExecutor.reconcileStagedApks(app)
            assertEquals(1, opened())
            assertEquals(0, opened())
            assertEquals(listOf("imported", "imported"), reported.map { it.getString("status") })
            assertEquals(180L, reported.last().getJSONObject("detail").getLong("observedVersionCode"))

            // A computer that does not take the receipt is asked once in the interval, not on every open.
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest) = MockResponse().setResponseCode(503)
            }
            installed("job-unreachable")
            val asked = server.requestCount
            opened()
            opened()
            assertEquals(asked + 1, server.requestCount)
        } finally {
            BbBridgeCoordinator.foreground = false
            power.setIsPowerSaveMode(false)
        }
    }

    @Test
    fun pausingDuringStalledResponseReleasesMailboxForManualCheck() = runBlocking {
        enroll()
        val reading = CompletableDeferred<Unit>()
        val http = MailboxClient.defaultOkHttpClient().newBuilder()
            .readTimeout(10, TimeUnit.SECONDS)
            .eventListener(object : EventListener() {
                override fun responseBodyStart(call: Call) {
                    if (call.request().url.encodedPath.endsWith("/artifact")) reading.complete(Unit)
                }
            }).build()
        UpdateMailboxExecutor.clientFactory = { MailboxClient(http) }
        server.enqueue(MockResponse().setBody("""
            {"jobs":[{"jobId":"stalled","enrollmentId":"enr-1","clientId":"t3plus-fold",
            "artifactKind":"apk","updateTarget":"plus","fileName":"update.apk","sizeBytes":100,
            "sha256":"${hex(ByteArray(100))}","state":"queued","expiresAt":"2027-01-01T00:00:00.000Z"}]}
        """.trimIndent()))
        server.enqueue(MockResponse().setBody("x").setHeader("Content-Length", "100"))
        server.enqueue(MockResponse().setBody("""{"jobs":[]}"""))
        val power = shadowOf(app.getSystemService(PowerManager::class.java))
        power.setIsPowerSaveMode(true)
        val react = BridgeReactContext(app)
        val activity = Activity()
        react.onHostResume(activity)
        val module = BbAndroidControlModule(react)
        try {
            module.onHostResume()
            withTimeout(5_000) { reading.await() }
            module.onHostPause()
            withTimeout(3_000) {
                assertEquals(DrainOutcome.SUCCESS, UpdateMailboxExecutor.drainAll(app).outcome)
            }
            assertEquals(3, server.requestCount)
        } finally {
            module.onHostDestroy()
            power.setIsPowerSaveMode(false)
        }
    }

    @Test
    fun workManagerResumesInterruptedDownloadViaHttpRangeAndStagesApk() = runBlocking {
        enroll()
        val artifact = ByteArray(128 * 1024) { (it % 251).toByte() }
        val sha = hex(artifact)
        val jobId = "job-apk-resume"
        // Pre-seed a partial download as if an earlier run stopped offline after 40 KiB.
        val partFile = File(MailboxEnrollmentStore.downloadsDir(app), "$jobId.part")
        partFile.writeBytes(artifact.copyOfRange(0, 40 * 1024))

        val receipts = mutableListOf<JSONObject>()
        var observedRange: String? = null
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when (request.path) {
                    "/api/android-updates/mailbox/jobs" -> {
                        val list = if (receipts.any { it.optString("status") == "staged_notified" }) {
                            JSONArray()
                        } else {
                            JSONArray().put(
                                JSONObject()
                                    .put("jobId", jobId)
                                    .put("enrollmentId", "enr-1")
                                    .put("clientId", "t3plus-fold")
                                    .put("artifactKind", "apk")
                                    .put("updateTarget", "plus")
                                    .put("fileName", "T3Plus-40.apk")
                                    .put("sizeBytes", artifact.size)
                                    .put("sha256", sha)
                                    .put("state", "queued")
                                    .put("attemptCount", 0)
                                    .put("maxAttempts", 5)
                                    .put("expiresAt", "2027-01-01T00:00:00.000Z"),
                            )
                        }
                        MockResponse().setResponseCode(200).setBody(JSONObject().put("jobs", list).toString())
                    }
                    "/api/android-updates/mailbox/jobs/$jobId/artifact" -> {
                        observedRange = request.getHeader("Range")
                        val start = observedRange!!.removePrefix("bytes=").removeSuffix("-").toInt()
                        val remaining = artifact.copyOfRange(start, artifact.size)
                        MockResponse()
                            .setResponseCode(206)
                            .addHeader("Content-Range", "bytes $start-${artifact.size - 1}/${artifact.size}")
                            .setBody(Buffer().write(remaining))
                    }
                    "/api/android-updates/mailbox/jobs/$jobId/receipt" -> {
                        val body = JSONObject(request.body.readUtf8())
                        receipts.add(body)
                        MockResponse().setResponseCode(200).setBody(JSONObject().put("ok", true).put("state", body.getString("status")).toString())
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        var stagedFileLength = 0L
        UpdateMailboxExecutor.applier = object : MailboxArtifactApplier by DefaultMailboxArtifactApplier {
            override fun stageApk(context: android.content.Context, file: File, sha256: String, lite: Boolean): JSONObject {
                stagedFileLength = file.length()
                assertEquals(sha, sha256)
                assertFalse(lite)
                return JSONObject()
                    .put("status", "staged_notified")
                    .put("notificationPosted", true)
                    .put("packageName", app.packageName)
                    .put("versionName", "2.4.1")
                    .put("versionCode", 40L)
                    .put("stagedFileName", "plus-test.apk")
            }
        }

        val power = shadowOf(app.getSystemService(PowerManager::class.java))
        power.setIsPowerSaveMode(true)
        val paused = TestListenableWorkerBuilder<UpdateMailboxWorker>(app).build()
        assertTrue(paused.doWork() is ListenableWorker.Result.Success)
        assertEquals(0, server.requestCount)
        assertTrue(partFile.exists())

        power.setIsPowerSaveMode(false)
        val worker = TestListenableWorkerBuilder<UpdateMailboxWorker>(app).build()
        val result = worker.doWork()
        assertTrue(result is ListenableWorker.Result.Success)
        assertEquals("bytes=${40 * 1024}-", observedRange)
        assertEquals(artifact.size.toLong(), stagedFileLength)
        assertFalse("Partial download file should be cleaned after staging", partFile.exists())
        assertEquals(listOf("downloaded", "staged_notified"), receipts.map { it.getString("status") })
        assertEquals(40 * 1024L, receipts[0].getJSONObject("detail").getLong("resumedFromBytes"))
    }

    @Test
    fun oneReleaseReachesBothAppsAndIsToldOnce() = runBlocking {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        shadowOf(manager).setNotificationsEnabled(true)
        enroll()
        val jobs = LinkedHashMap<String, Pair<String, ByteArray>>()
        val receipts = mutableListOf<String>()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = requireNotNull(request.path)
                if (path == "/api/android-updates/mailbox/jobs") {
                    val list = JSONArray()
                    for ((id, job) in jobs) {
                        list.put(
                            JSONObject()
                                .put("jobId", id)
                                .put("enrollmentId", "enr-1")
                                .put("clientId", "t3plus-fold")
                                .put("artifactKind", "t3update")
                                .put("updateTarget", job.first)
                                .put("fileName", "$id.t3update")
                                .put("sizeBytes", job.second.size)
                                .put("sha256", hex(job.second))
                                .put("state", "queued"),
                        )
                    }
                    return MockResponse().setBody(JSONObject().put("jobs", list).toString())
                }
                val id = path.removePrefix("/api/android-updates/mailbox/jobs/").substringBefore("/")
                if (path.endsWith("/artifact")) return MockResponse().setBody(Buffer().write(jobs.getValue(id).second))
                val status = JSONObject(request.body.readUtf8()).getString("status")
                receipts += "$id $status"
                if (status.endsWith("imported")) jobs.remove(id)
                return MockResponse().setBody("""{"ok":true}""")
            }
        }
        var plusStatus = "imported"
        UpdateMailboxExecutor.applier = object : MailboxArtifactApplier by DefaultMailboxArtifactApplier {
            override fun importPlusOta(context: android.content.Context, file: File, sha256: String): String =
                plusStatus.also { assertEquals(sha256, hex(file.readBytes())) }
            override fun importLiteOta(context: android.content.Context, file: File, sha256: String): String =
                "imported".also { assertEquals(sha256, hex(file.readBytes())) }
        }
        fun notes(target: String): List<String> {
            val notice = manager.activeNotifications.single().notification
            assertFalse(notice.extras.containsKey(NotificationCompat.EXTRA_BIG_TEXT))
            val list = UpdateNews.latest(app, target)!!.getJSONArray("changes")
            return (0 until list.length()).map(list::getString)
        }

        jobs["plus-1"] = "plus" to updateArchive("b" to "second", "a" to "first")
        jobs["lite-1"] = "lite" to updateArchive("b" to "second", "a" to "first")
        assertEquals(2, UpdateMailboxExecutor.drainAll(app).processedJobs)
        assertEquals(listOf("plus-1 downloaded", "plus-1 imported", "lite-1 downloaded", "lite-1 imported"), receipts)
        assertEquals(listOf("second", "first"), notes("plus"))
        assertEquals(listOf("second", "first"), notes("lite"))

        manager.cancelAll()
        jobs["lite-retry"] = "lite" to updateArchive("b" to "second", "a" to "first", "older" to null)
        UpdateMailboxExecutor.drainAll(app)
        assertTrue(manager.activeNotifications.isEmpty())

        jobs["plus-2"] = "plus" to updateArchive("d" to null, "c" to "third", "b" to "second", "a" to "first")
        UpdateMailboxExecutor.drainAll(app)
        assertEquals(listOf("third", "second", "first"), notes("plus"))

        manager.cancelAll()
        jobs["lite-3"] = "lite" to updateArchive("d" to "only in Lite", "c" to "third")
        UpdateMailboxExecutor.drainAll(app)
        assertEquals(listOf("only in Lite", "third"), notes("lite"))

        // The app was killed between the import and the notice.
        manager.cancelAll()
        plusStatus = "already-imported"
        jobs["plus-4"] = "plus" to updateArchive("e" to "told late", "c" to "third")
        UpdateMailboxExecutor.drainAll(app)
        assertEquals(listOf("told late", "third"), notes("plus"))

        manager.cancelAll()
        jobs["plus-5"] = "plus" to updateArchive("e" to "told late", "c" to "third")
        UpdateMailboxExecutor.drainAll(app)
        assertTrue(manager.activeNotifications.isEmpty())
    }

    private fun updateArchive(vararg changes: Pair<String, String?>): ByteArray {
        val list = JSONArray()
        for ((commit, subject) in changes) list.put(JSONObject().put("c", commit).put("s", subject))
        val manifest = JSONObject().put("extra", JSONObject().put("t3Changes", list))
        return ByteArrayOutputStream().also { bytes ->
            ZipOutputStream(bytes).use {
                it.putNextEntry(ZipEntry("manifest.json"))
                it.write(manifest.toString().toByteArray())
            }
        }.toByteArray()
    }

    @Test
    fun selfTestProvesNativePingReportsDiagnosticsAndNeverLeaksSecrets() = runBlocking {
        val enrollment = enroll(token = "super-secret-mailbox-token")
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/api/android-updates/mailbox/ping" -> MockResponse()
                    .setResponseCode(200)
                    .setBody("""{"ok":true,"enrollmentId":"enr-1","clientId":"t3plus-fold","environmentId":"env-1","pendingCount":0}""")
                "/api/android-updates/mailbox/jobs" -> MockResponse()
                    .setResponseCode(200)
                    .setBody("""{"ok":true,"jobs":[]}""")
                else -> MockResponse().setResponseCode(404)
            }
        }

        val report = UpdateMailboxSelfTest.run(app)
        val raw = report.toString()
        assertTrue(report.getBoolean("selfTestOk"))
        assertTrue(report.getBoolean("nativePingOk"))
        assertTrue(report.getBoolean("drainEnqueued"))
        assertTrue(report.has("backgroundRestricted"))
        assertTrue(report.has("appStandbyBucketLabel"))
        assertTrue(report.has("ignoringBatteryOptimizations"))
        assertTrue(report.has("canRequestPackageInstalls"))
        assertTrue(report.has("notificationsEnabled"))
        assertFalse("Self-test output must never contain the mailbox token", raw.contains(enrollment.mailboxToken))
        assertNotNull(WorkManager.getInstance(app))
    }

    @Test
    fun plusApkVerificationRejectsDowngradeAndWrongSigner() {
        val pkg = "com.t3tools.t3code"
        val signer = setOf("abc123")
        verifyPlusApk(pkg, pkg, signer, signer, version = 40, installedVersion = 39, requireNewerVersion = true)
        assertThrows(AlreadyInstalledUpdateException::class.java) {
            verifyPlusApk(pkg, pkg, signer, signer, version = 39, installedVersion = 39, requireNewerVersion = true)
        }
        assertThrows(FilesDoor.Failure::class.java) {
            verifyPlusApk(pkg, pkg, signer, signer, version = 38, installedVersion = 39, requireNewerVersion = true)
        }
        assertThrows(FilesDoor.Failure::class.java) {
            verifyPlusApk(pkg, pkg, setOf("other"), signer, version = 40, installedVersion = 39, requireNewerVersion = true)
        }
        assertThrows(FilesDoor.Failure::class.java) {
            verifyPlusApk("evil.pkg", pkg, signer, signer, version = 40, installedVersion = 39, requireNewerVersion = true)
        }
    }

    @Test
    fun casRevocationDoesNotRevokeRotatedTokenAndRetriesUnknownTokenOnce() = runBlocking {
        val oldEnrollment = enroll(token = "tok-old")
        // Simulate a concurrent WS reconnect saving a newer token while an older worker call fails with 401 unknown_token.
        val newToken = "tok-rotated-new"
        var rotatedOnce = false
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val auth = request.getHeader("Authorization")
                if (auth == "DPoP ${oldEnrollment.mailboxToken}") {
                    if (!rotatedOnce) {
                        rotatedOnce = true
                        MailboxEnrollmentStore.saveOrExtendEnrollment(
                            context = app,
                            environmentId = oldEnrollment.environmentId,
                            baseUrl = oldEnrollment.baseUrl,
                            clientId = oldEnrollment.clientId,
                            enrollmentId = oldEnrollment.enrollmentId,
                            mailboxToken = newToken,
                            expiresAt = "2027-02-01T00:00:00.000Z",
                        )
                    }
                    return MockResponse()
                        .setResponseCode(401)
                        .setBody("""{"ok":false,"error":"unknown_token"}""")
                }
                if (auth == "DPoP $newToken") {
                    return MockResponse().setResponseCode(200).setBody("""{"ok":true,"jobs":[]}""")
                }
                return MockResponse().setResponseCode(401).setBody("""{"ok":false,"error":"unknown_token"}""")
            }
        }

        // CAS markAuthRevoked with a stale token must return false and preserve the newer enrollment.
        val summary = UpdateMailboxExecutor.drainAll(app)
        assertEquals(DrainOutcome.SUCCESS, summary.outcome)
        assertEquals(0, summary.authRevokedEnvironments)
        val stored = MailboxEnrollmentStore.getEnrollment(app, oldEnrollment.environmentId)
        assertNotNull(stored)
        assertEquals(newToken, stored!!.mailboxToken)
        assertFalse(stored.authRevoked)
        assertFalse(MailboxEnrollmentStore.markAuthRevoked(app, oldEnrollment.environmentId, oldEnrollment.mailboxToken))
        assertFalse(MailboxEnrollmentStore.getEnrollment(app, oldEnrollment.environmentId)!!.authRevoked)
    }

    @Test
    fun transient401ReplayDoesNotRevokeEnrollment() = runBlocking {
        val enrollment = enroll(token = "tok-replay-check")
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                MockResponse()
                    .setResponseCode(401)
                    .setBody("""{"ok":false,"error":"invalid_dpop_proof","dpopFailureReason":"replay"}""")
        }

        val summary = UpdateMailboxExecutor.drainAll(app)
        assertEquals(DrainOutcome.RETRY, summary.outcome)
        assertEquals(0, summary.authRevokedEnvironments)
        assertFalse(MailboxEnrollmentStore.getEnrollment(app, enrollment.environmentId)!!.authRevoked)
    }

    @Test
    fun lostTerminalReceiptPersistsToOutboxAndFlushesWithoutRedownload() = verifyReceiptReplay(cancel = false)

    @Test
    fun cancellingTerminalPostReplaysSameReceiptWithoutRedownload() = verifyReceiptReplay(cancel = true)

    private fun verifyReceiptReplay(cancel: Boolean) = runBlocking {
        val firstReceipt = CompletableDeferred<String>()
        enroll()
        val artifact = ByteArray(16 * 1024) { (it % 199).toByte() }
        val sha = hex(artifact)
        val jobId = "job-receipt-outbox"
        val artifactDownloads = AtomicInteger(0)
        val receiptAttempts = AtomicInteger(0)
        val acceptedReceipts = mutableListOf<JSONObject>()

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/api/android-updates/mailbox/jobs" -> {
                    val list = if (acceptedReceipts.any { it.optString("status") == "staged_notified" }) {
                        JSONArray()
                    } else {
                        JSONArray().put(
                            JSONObject()
                                .put("jobId", jobId)
                                .put("enrollmentId", "enr-1")
                                .put("clientId", "t3plus-fold")
                                .put("artifactKind", "apk")
                                .put("updateTarget", "plus")
                                .put("fileName", "T3Plus-41.apk")
                                .put("sizeBytes", artifact.size)
                                .put("sha256", sha)
                                .put("state", "queued")
                                .put("attemptCount", 0)
                                .put("maxAttempts", 5)
                                .put("expiresAt", "2027-01-01T00:00:00.000Z"),
                        )
                    }
                    MockResponse().setResponseCode(200).setBody(JSONObject().put("jobs", list).toString())
                }
                "/api/android-updates/mailbox/jobs/$jobId/artifact" -> {
                    artifactDownloads.incrementAndGet()
                    MockResponse().setResponseCode(200).setBody(Buffer().write(artifact))
                }
                "/api/android-updates/mailbox/jobs/$jobId/receipt" -> {
                    val body = JSONObject(request.body.readUtf8())
                    if (body.getString("status") == "staged_notified" && receiptAttempts.getAndIncrement() == 0) {
                        firstReceipt.complete(body.getString("receiptId"))
                        if (cancel) MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)
                        else MockResponse().setResponseCode(503).setBody("""{"ok":false,"error":"temporary_unavailable"}""")
                    } else {
                        acceptedReceipts.add(body)
                        MockResponse().setResponseCode(200).setBody("""{"ok":true,"state":"${body.getString("status")}"}""")
                    }
                }
                else -> MockResponse().setResponseCode(404)
            }
        }

        UpdateMailboxExecutor.applier = object : MailboxArtifactApplier by DefaultMailboxArtifactApplier {
            override fun stageApk(context: android.content.Context, file: File, sha256: String, lite: Boolean): JSONObject =
                JSONObject()
                    .put("status", "staged_notified")
                    .put("target", "plus")
                    .put("notificationPosted", true)
                    .put("packageName", app.packageName)
                    .put("versionName", "2.4.2")
                    .put("versionCode", 41L)
                    .put("stagedFileName", "plus-41.apk")
            override fun stagedApkExists(context: android.content.Context, stagedFileName: String): Boolean = true
            override fun installedStagedVersion(context: android.content.Context, packageName: String, versionCode: Long): Long? = null
        }

        val run1 = async { UpdateMailboxExecutor.drainAll(app) }
        val receiptId = withTimeout(5_000) { firstReceipt.await() }
        if (cancel) run1.cancelAndJoin() else assertEquals(DrainOutcome.RETRY, run1.await().outcome)
        assertEquals(1, artifactDownloads.get())
        assertTrue(MailboxEnrollmentStore.hasPendingReceipt(app, jobId))

        // Second run flushes the pending receipt and completes WITHOUT downloading the artifact again!
        val run2 = UpdateMailboxExecutor.drainAll(app)
        assertEquals(DrainOutcome.SUCCESS, run2.outcome)
        assertEquals(1, artifactDownloads.get())
        assertFalse(MailboxEnrollmentStore.hasPendingReceipt(app, jobId))
        val replay = acceptedReceipts.single { it.getString("status") == "staged_notified" }
        assertEquals(receiptId, replay.getString("receiptId"))
    }

    @Test
    fun busyInstallRetriesWithoutPermanentFailureAndReconcilesInstalledStagedApk() = runBlocking {
        val enrollment = enroll()
        val artifact = ByteArray(8 * 1024) { 7 }
        val sha = hex(artifact)
        val jobId = "job-busy-install"
        val receipts = mutableListOf<JSONObject>()

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/api/android-updates/mailbox/jobs" -> {
                    val list = JSONArray().put(
                        JSONObject()
                            .put("jobId", jobId)
                            .put("enrollmentId", "enr-1")
                            .put("clientId", "t3plus-fold")
                            .put("artifactKind", "apk")
                            .put("updateTarget", "plus")
                            .put("fileName", "T3Plus-42.apk")
                            .put("sizeBytes", artifact.size)
                            .put("sha256", sha)
                            .put("state", "queued")
                            .put("attemptCount", 0)
                            .put("maxAttempts", 5)
                            .put("expiresAt", "2027-01-01T00:00:00.000Z"),
                    )
                    MockResponse().setResponseCode(200).setBody(JSONObject().put("jobs", list).toString())
                }
                "/api/android-updates/mailbox/jobs/$jobId/artifact" ->
                    MockResponse().setResponseCode(200).setBody(Buffer().write(artifact))
                "/api/android-updates/mailbox/jobs/$jobId/receipt" -> {
                    receipts.add(JSONObject(request.body.readUtf8()))
                    MockResponse().setResponseCode(200).setBody("""{"ok":true}""")
                }
                else -> MockResponse().setResponseCode(404)
            }
        }

        var installed = false
        UpdateMailboxExecutor.applier = object : MailboxArtifactApplier by DefaultMailboxArtifactApplier {
            override fun stageApk(context: android.content.Context, file: File, sha256: String, lite: Boolean): JSONObject {
                throw UpdateInstallBusyException("Another T3Code+ update is being installed")
            }
            override fun installedStagedVersion(context: android.content.Context, packageName: String, versionCode: Long): Long? = if (installed) versionCode + 1 else null
            override fun stagedApkExists(context: android.content.Context, stagedFileName: String): Boolean = true
            override fun deleteStagedApkFile(context: android.content.Context, stagedFileName: String) = Unit
        }

        val busyRun = UpdateMailboxExecutor.drainAll(app)
        assertEquals(DrainOutcome.RETRY, busyRun.outcome)
        assertFalse("Busy install must NOT post terminal failed receipt", receipts.any { it.optString("status") == "failed" })

        // Verify reconcileStagedApks clears a staged APK once installed and queues terminal imported receipt.
        MailboxEnrollmentStore.saveStagedApk(
            app,
            StagedPendingApk(
                environmentId = enrollment.environmentId,
                jobId = "job-notif-off",
                target = "plus",
                stagedFileName = "plus-installed.apk",
                packageName = app.packageName,
                versionName = "2.4.3",
                versionCode = 43L,
                sha256 = sha,
                notificationsDisabled = false,
            ),
        )
        installed = true
        UpdateMailboxExecutor.reconcileStagedApks(app)
        assertEquals(null, MailboxEnrollmentStore.getStagedApk(app, "plus"))
        val proof = MailboxEnrollmentStore.listPendingReceipts(app, enrollment.environmentId).single { it.jobId == "job-notif-off" }
        assertEquals(44L, JSONObject(proof.detailJson!!).getLong("observedVersionCode"))
    }

    @Test
    fun buildMonitorPollsConfiguredHostHandlesOlder404AndSurfacesPendingMailboxJobs() = runBlocking {
        BuildMonitor.resetPreferredEnvironment()
        enroll(envId = "env-old", token = "tok-old-host")
        enroll(envId = "env-vps", token = "tok-vps-host")
        enroll(envId = "env-pc", token = "tok-pc-host")

        val requestedTokens = mutableListOf<String>()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val auth = request.getHeader("Authorization").orEmpty()
                if (request.path == "/api/android-updates/mailbox/ping" && auth == "DPoP tok-old-host") {
                    return MockResponse().setResponseCode(200).setBody(
                        """{"ok":true,"enrollmentId":"enr-1","clientId":"t3plus-fold","environmentId":"env-old","pendingCount":0}""",
                    )
                }
                assertEquals("/api/android-updates/mailbox/build-status", request.path)
                requestedTokens.add(auth)
                return when (auth) {
                    "DPoP tok-old-host" -> MockResponse().setResponseCode(404).setBody("""{"ok":false}""")
                    "DPoP tok-vps-host" -> MockResponse().setResponseCode(200).setBody(
                        """{"ok":true,"environmentId":"env-vps","pendingCount":0,"configured":false,"watcherRunning":false,"build":null}""",
                    )
                    "DPoP tok-pc-host" -> MockResponse().setResponseCode(200).setBody(
                        """
                        {
                          "ok": true,
                          "environmentId": "env-pc",
                          "pendingCount": 1,
                          "configured": true,
                          "watcherRunning": true,
                          "lastCompletedShortSha": "5105744e1",
                          "build": {
                            "state": "building",
                            "sourceSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                            "shortSha": "aaaaaaaaaa",
                            "commitSubject": "feat(mobile): live build monitor",
                            "attempt": 2,
                            "stage": "building",
                            "stageStartedAt": 1700000010000,
                            "startedAt": 1700000000000,
                            "updatedAt": 1700000045000,
                            "activeVariant": "plus",
                            "currentTask": ":app:compileReleaseKotlin",
                            "heavyQueue": {
                              "state": "waiting",
                              "label": "release plus",
                              "since": 1700000010000,
                              "waitingForMemory": false,
                              "aheadCount": 1,
                              "running": [{"kind": "check", "label": "check:changed", "minutes": 3}]
                            },
                            "jobs": [
                              {"variant": "plus", "action": "apk", "status": "waiting-turn", "versionCode": 74, "reason": "UpdatesActivity.kt"},
                              {"variant": "lite", "action": "skip", "status": "skipped", "reason": "No Lite changes"}
                            ],
                            "logUpdatedAt": 1700000044000,
                            "logTail": ["> Task :app:compileReleaseKotlin"],
                            "error": null
                          }
                        }
                        """.trimIndent(),
                    )
                    else -> MockResponse().setResponseCode(401)
                }
            }
        }

        val first = BuildMonitor.poll(app, scanAll = true)
        assertTrue(first.configured)
        assertEquals(BuildMonitorAvailability.AVAILABLE, first.availability)
        assertEquals("env-pc", first.environmentId)
        assertTrue(first.watcherRunning)
        assertTrue(first.hasPendingMailboxJobs)
        val build = requireNotNull(first.build)
        assertEquals("building", build.state)
        assertEquals(2, build.attempt)
        assertEquals(":app:compileReleaseKotlin", build.currentTask)
        assertEquals("waiting", build.heavyQueue?.state)
        assertEquals(74, build.jobs.first().versionCode)
        // Older 404 host must not be marked revoked.
        assertFalse(MailboxEnrollmentStore.getEnrollment(app, "env-old")!!.authRevoked)

        // Subsequent poll hits the remembered builder host directly instead of fanning out.
        requestedTokens.clear()
        val second = BuildMonitor.poll(app, scanAll = false)
        assertEquals("env-pc", second.environmentId)
        assertEquals(listOf("DPoP tok-pc-host"), requestedTokens)
    }

    @Test
    fun older404HostFallsBackToPingForPendingUpdatesWithoutRevoking() = runBlocking {
        BuildMonitor.resetPreferredEnvironment()
        enroll(envId = "env-legacy-pc", token = "tok-legacy")

        val paths = mutableListOf<String>()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                paths.add(request.path.orEmpty())
                return when (request.path) {
                    "/api/android-updates/mailbox/build-status" -> MockResponse()
                        .setResponseCode(404)
                        .setBody("""{"ok":false}""")
                    "/api/android-updates/mailbox/ping" -> MockResponse()
                        .setResponseCode(200)
                        .setBody("""{"ok":true,"enrollmentId":"enr-1","clientId":"t3plus-fold","environmentId":"env-legacy-pc","pendingCount":2}""")
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val snapshot = BuildMonitor.poll(app, scanAll = true)
        assertFalse(snapshot.configured)
        assertEquals(BuildMonitorAvailability.UNSUPPORTED, snapshot.availability)
        assertTrue(snapshot.hasPendingMailboxJobs)
        assertFalse(MailboxEnrollmentStore.getEnrollment(app, "env-legacy-pc")!!.authRevoked)
        assertEquals(
            listOf("/api/android-updates/mailbox/build-status", "/api/android-updates/mailbox/ping"),
            paths,
        )

        // Transient 503 reports UNREACHABLE without revoking the enrollment.
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse =
                MockResponse().setResponseCode(503).setBody("""{"ok":false,"error":"unavailable"}""")
        }
        val unreachable = BuildMonitor.poll(app, scanAll = true)
        assertFalse(unreachable.configured)
        assertEquals(BuildMonitorAvailability.UNREACHABLE, unreachable.availability)
        assertFalse(unreachable.hasPendingMailboxJobs)
        assertFalse(MailboxEnrollmentStore.getEnrollment(app, "env-legacy-pc")!!.authRevoked)
    }

    @Test
    fun older404HostWithFailedPingReportsUnreachableInsteadOfZeroPending() = runBlocking {
        BuildMonitor.resetPreferredEnvironment()
        enroll(envId = "env-legacy-flaky", token = "tok-legacy-flaky")

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/api/android-updates/mailbox/build-status" -> MockResponse()
                    .setResponseCode(404)
                    .setBody("""{"ok":false}""")
                "/api/android-updates/mailbox/ping" -> MockResponse()
                    .setResponseCode(503)
                    .setBody("""{"ok":false,"error":"temporarily_unavailable"}""")
                else -> MockResponse().setResponseCode(404)
            }
        }

        val flaky = BuildMonitor.poll(app, scanAll = true)
        assertFalse(flaky.configured)
        assertEquals(BuildMonitorAvailability.UNREACHABLE, flaky.availability)
        assertFalse(flaky.hasPendingMailboxJobs)
        assertFalse(MailboxEnrollmentStore.getEnrollment(app, "env-legacy-flaky")!!.authRevoked)

        // Even if another older host answers ping with 0 pending, the unreachable host must keep
        // availability UNREACHABLE so the screen does not claim "No updates waiting".
        enroll(envId = "env-legacy-ok", token = "tok-legacy-ok")
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val auth = request.getHeader("Authorization").orEmpty()
                return when (request.path) {
                    "/api/android-updates/mailbox/build-status" -> MockResponse()
                        .setResponseCode(404)
                        .setBody("""{"ok":false}""")
                    "/api/android-updates/mailbox/ping" -> if (auth == "DPoP tok-legacy-ok") {
                        MockResponse().setResponseCode(200).setBody(
                            """{"ok":true,"enrollmentId":"enr-2","clientId":"t3plus-fold","environmentId":"env-legacy-ok","pendingCount":0}""",
                        )
                    } else {
                        MockResponse().setResponseCode(503).setBody("""{"ok":false}""")
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        val mixed = BuildMonitor.poll(app, scanAll = true)
        assertFalse(mixed.configured)
        assertEquals(BuildMonitorAvailability.UNREACHABLE, mixed.availability)
        assertFalse(mixed.hasPendingMailboxJobs)
    }
}
