package com.t3tools.t3code.plus.control.mailbox

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import android.content.pm.PackageManager
import androidx.work.ListenableWorker
import androidx.work.WorkManager
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.testing.WorkManagerTestInitHelper
import com.t3tools.t3code.plus.control.doors.AlreadyInstalledUpdateException
import com.t3tools.t3code.plus.control.doors.FilesDoor
import com.t3tools.t3code.plus.control.doors.UpdateInstallBusyException
import com.t3tools.t3code.plus.control.doors.verifyPlusApk
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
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
import java.io.File
import java.net.InetAddress
import java.security.MessageDigest
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Base64
import java.util.concurrent.atomic.AtomicInteger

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
        UpdateMailboxExecutor.foregroundProvider = { false }
        server = MockWebServer()
        server.start(InetAddress.getByName("127.0.0.1"), 0)
    }

    @After
    fun tearDown() {
        server.shutdown()
        UpdateMailboxExecutor.applier = DefaultMailboxArtifactApplier
        UpdateMailboxExecutor.clientFactory = { MailboxClient() }
        UpdateMailboxExecutor.foregroundProvider = { ctx -> UpdateMailboxExecutor.isProcessInForeground(ctx) }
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
    fun backgroundWorkerDefersLiteOtaAndForegroundDrainAppliesIt() = runBlocking {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        shadowOf(manager).setNotificationsEnabled(true)
        enroll()
        val jobId = "job-lite-ota"
        val receipts = mutableListOf<JSONObject>()
        var liteImportedUrl: String? = null

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/api/android-updates/mailbox/jobs" -> {
                    val list = if (receipts.any { it.optString("status") == "imported" }) {
                        JSONArray()
                    } else {
                        JSONArray().put(
                            JSONObject()
                                .put("jobId", jobId)
                                .put("enrollmentId", "enr-1")
                                .put("clientId", "t3plus-fold")
                                .put("artifactKind", "t3update")
                                .put("updateTarget", "lite")
                                .put("fileName", "lite-22.t3update")
                                .put("sizeBytes", 1024)
                                .put("sha256", "a".repeat(64))
                                .put("state", "queued")
                                .put("attemptCount", 0)
                                .put("maxAttempts", 5)
                                .put("expiresAt", "2027-01-01T00:00:00.000Z"),
                        )
                    }
                    MockResponse().setResponseCode(200).setBody(JSONObject().put("jobs", list).toString())
                }
                "/api/android-updates/mailbox/jobs/$jobId/lite-transfer-url" -> {
                    MockResponse().setResponseCode(200).setBody(
                        JSONObject()
                            .put("ok", true)
                            .put("url", "https://host.invalid/api/android-bridge/file?t=oneshot")
                            .put("sha256", "a".repeat(64))
                            .put("sizeBytes", 1024)
                            .toString(),
                    )
                }
                "/api/android-updates/mailbox/jobs/$jobId/receipt" -> {
                    val body = JSONObject(request.body.readUtf8())
                    receipts.add(body)
                    MockResponse().setResponseCode(200).setBody(JSONObject().put("ok", true).put("state", body.getString("status")).toString())
                }
                else -> MockResponse().setResponseCode(404)
            }
        }

        UpdateMailboxExecutor.applier = object : MailboxArtifactApplier by DefaultMailboxArtifactApplier {
            override fun importLiteOta(context: android.content.Context, url: String, sha256: String, sizeBytes: Long): String {
                liteImportedUrl = url
                return "imported"
            }
        }

        // Background run defers Lite OTA and notifies user to open Plus.
        val bgSummary = UpdateMailboxExecutor.drainAll(app, foreground = false)
        assertEquals(DrainOutcome.SUCCESS, bgSummary.outcome)
        assertEquals(1, bgSummary.deferredLiteOtaJobs)
        assertEquals(null, liteImportedUrl)
        assertTrue(manager.activeNotifications.any { it.tag == "lite-ota-open-plus" })

        // Foreground reconnect run completes Lite OTA via single-use transfer URL.
        val fgSummary = UpdateMailboxExecutor.drainAll(app, foreground = true)
        assertEquals(DrainOutcome.SUCCESS, fgSummary.outcome)
        assertEquals(1, fgSummary.processedJobs)
        assertEquals("https://host.invalid/api/android-bridge/file?t=oneshot", liteImportedUrl)
        assertEquals(listOf("imported"), receipts.map { it.getString("status") })
    }

    @Test
    fun plusOtaImportStaysPendingUntilTheProcessIsReplaced() = runBlocking {
        // Robolectric reports pid 0, which the store reserves for "no process to outlive".
        org.robolectric.shadows.ShadowProcess.setPid(4242)
        enroll()
        val artifact = ByteArray(1024) { 3 }
        val sha = hex(artifact)
        val jobId = "job-plus-ota"
        val receipts = mutableListOf<JSONObject>()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/api/android-updates/mailbox/jobs" -> {
                    val list = if (receipts.any { it.optString("status") == "imported" }) {
                        JSONArray()
                    } else {
                        JSONArray().put(
                            JSONObject()
                                .put("jobId", jobId)
                                .put("enrollmentId", "enr-1")
                                .put("clientId", "t3plus-fold")
                                .put("artifactKind", "t3update")
                                .put("updateTarget", "plus")
                                .put("fileName", "plus.t3update")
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
                "/api/android-updates/mailbox/jobs/$jobId/artifact" ->
                    MockResponse().setResponseCode(200).setBody(Buffer().write(artifact))
                "/api/android-updates/mailbox/jobs/$jobId/receipt" -> {
                    receipts.add(JSONObject(request.body.readUtf8()))
                    MockResponse().setResponseCode(200).setBody("""{"ok":true}""")
                }
                else -> MockResponse().setResponseCode(404)
            }
        }
        UpdateMailboxExecutor.applier = object : MailboxArtifactApplier by DefaultMailboxArtifactApplier {
            override fun importPlusOta(context: android.content.Context, file: File, sha256: String): String = "imported"
        }

        UpdateMailboxExecutor.drainAll(app, foreground = false)

        val pending = UpdateMailboxSelfTest.buildStatusJson(app).getJSONArray("pendingOtas")
        assertEquals(1, pending.length())
        assertEquals("plus", pending.getJSONObject(0).getString("target"))
        assertEquals(jobId, pending.getJSONObject(0).getString("jobId"))

        UpdateMailboxExecutor.reconcilePendingOtas(app, currentPid = android.os.Process.myPid() + 1)
        assertEquals(0, UpdateMailboxSelfTest.buildStatusJson(app).getJSONArray("pendingOtas").length())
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
        val summary = UpdateMailboxExecutor.drainAll(app, foreground = false)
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

        val summary = UpdateMailboxExecutor.drainAll(app, foreground = false)
        assertEquals(DrainOutcome.RETRY, summary.outcome)
        assertEquals(0, summary.authRevokedEnvironments)
        assertFalse(MailboxEnrollmentStore.getEnrollment(app, enrollment.environmentId)!!.authRevoked)
    }

    @Test
    fun lostTerminalReceiptPersistsToOutboxAndFlushesWithoutRedownload() = runBlocking {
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
                        MockResponse().setResponseCode(503).setBody("""{"ok":false,"error":"temporary_unavailable"}""")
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

        // First run downloads once, stages, and fails final receipt -> returns RETRY and saves outbox.
        val run1 = UpdateMailboxExecutor.drainAll(app, foreground = false)
        assertEquals(DrainOutcome.RETRY, run1.outcome)
        assertEquals(1, artifactDownloads.get())
        assertTrue(MailboxEnrollmentStore.hasPendingReceipt(app, jobId))

        // Second run flushes the pending receipt and completes WITHOUT downloading the artifact again!
        val run2 = UpdateMailboxExecutor.drainAll(app, foreground = false)
        assertEquals(DrainOutcome.SUCCESS, run2.outcome)
        assertEquals(1, artifactDownloads.get())
        assertFalse(MailboxEnrollmentStore.hasPendingReceipt(app, jobId))
        assertTrue(acceptedReceipts.any { it.getString("status") == "staged_notified" })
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

        val busyRun = UpdateMailboxExecutor.drainAll(app, foreground = false)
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
}
