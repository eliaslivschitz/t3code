package com.t3tools.t3code.plus.control.mailbox

import android.app.ActivityManager
import android.content.Context
import android.os.Process
import com.t3tools.t3code.plus.control.BbBridgeCoordinator
import com.t3tools.t3code.plus.control.BbLog
import com.t3tools.t3code.plus.control.PlusUpdateArchive
import com.t3tools.t3code.plus.control.doors.AlreadyInstalledUpdateException
import com.t3tools.t3code.plus.control.doors.FilesDoor
import com.t3tools.t3code.plus.control.doors.InstallDoor
import com.t3tools.t3code.plus.control.doors.UpdateInstallBusyException
import com.t3tools.updates.UpdateArchiveImporter
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException

enum class DrainOutcome {
    SUCCESS,
    RETRY,
}

data class DrainSummary(
    val outcome: DrainOutcome,
    val checkedEnvironments: Int,
    val processedJobs: Int,
    val deferredLiteOtaJobs: Int,
    val authRevokedEnvironments: Int,
    val transientErrors: Int,
)

internal interface MailboxArtifactApplier {
    fun stageApk(context: Context, file: File, sha256: String, lite: Boolean): JSONObject
    fun importPlusOta(context: Context, file: File, sha256: String): String
    fun importLiteOta(context: Context, url: String, sha256: String, sizeBytes: Long): String
    fun postOtaReadyNotification(context: Context, lite: Boolean): Boolean
    fun postLiteOtaOpenPlusNotification(context: Context): Boolean
    fun repostStagedApkNotification(context: Context, stagedFileName: String, lite: Boolean): Boolean
    fun installedStagedVersion(context: Context, packageName: String, versionCode: Long): Long?
    fun stagedApkExists(context: Context, stagedFileName: String): Boolean
    fun deleteStagedApkFile(context: Context, stagedFileName: String)
}

internal object DefaultMailboxArtifactApplier : MailboxArtifactApplier {
    override fun stageApk(context: Context, file: File, sha256: String, lite: Boolean): JSONObject =
        InstallDoor(context).stageVerifiedMailboxApk(file, sha256, lite)

    override fun importPlusOta(context: Context, file: File, sha256: String): String =
        UpdateArchiveImporter.importRelease(context, file, sha256)

    override fun importLiteOta(context: Context, url: String, sha256: String, sizeBytes: Long): String =
        PlusUpdateArchive.importRelease(context, "lite", url, sha256, sizeBytes)

    override fun postOtaReadyNotification(context: Context, lite: Boolean): Boolean =
        InstallDoor(context).postOtaReadyNotification(lite)

    override fun postLiteOtaOpenPlusNotification(context: Context): Boolean =
        InstallDoor(context).postLiteOtaOpenPlusNotification()

    override fun repostStagedApkNotification(context: Context, stagedFileName: String, lite: Boolean): Boolean =
        InstallDoor(context).repostStagedApkNotification(stagedFileName, lite)

    override fun installedStagedVersion(context: Context, packageName: String, versionCode: Long): Long? =
        InstallDoor(context).installedStagedVersion(packageName, versionCode)

    override fun stagedApkExists(context: Context, stagedFileName: String): Boolean =
        InstallDoor(context).stagedApkFile(stagedFileName) != null

    override fun deleteStagedApkFile(context: Context, stagedFileName: String) {
        InstallDoor(context).deleteStagedApkFile(stagedFileName)
    }
}

object UpdateMailboxExecutor {
    private const val TAG = "UpdateMailboxExecutor"
    private const val RUN_BUDGET_MS = 7 * 60 * 1000L
    private const val MAX_JOBS_PER_RUN = 16

    private val drainMutex = Mutex()

    @Volatile
    internal var clientFactory: () -> MailboxClient = { MailboxClient() }

    @Volatile
    internal var applier: MailboxArtifactApplier = DefaultMailboxArtifactApplier

    @Volatile
    internal var foregroundProvider: (Context) -> Boolean = { ctx -> isProcessInForeground(ctx) }

    internal fun isProcessInForeground(context: Context): Boolean {
        if (BbBridgeCoordinator.foreground) return true
        val am = context.getSystemService(ActivityManager::class.java) ?: return false
        val pid = Process.myPid()
        val proc = runCatching { am.runningAppProcesses?.firstOrNull { it.pid == pid } }.getOrNull()
        return proc?.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
    }

    /** Keep installation evidence across a restart before removing the staged record. */
    fun reconcileStagedApks(context: Context) {
        val appCtx = context.applicationContext
        val stagedList = MailboxEnrollmentStore.listStagedApks(appCtx)
        for (staged in stagedList) {
            val installed = applier.installedStagedVersion(appCtx, staged.packageName, staged.versionCode)
            if (installed != null) {
                if (staged.environmentId.isNotEmpty() && staged.jobId.isNotEmpty()) {
                    val receiptId = MailboxEnrollmentStore.getOrCreateReceiptId(appCtx, staged.jobId, "imported-local")
                    val detail = JSONObject()
                        .put("target", staged.target)
                        .put("packageName", staged.packageName)
                        .put("versionCode", installed)
                        .put("observedVersionCode", installed)
                        .put("installedLocally", true)
                    MailboxEnrollmentStore.savePendingReceipt(
                        appCtx,
                        PendingMailboxReceipt(
                            environmentId = staged.environmentId,
                            jobId = staged.jobId,
                            receiptId = receiptId,
                            status = "imported",
                            retryable = null,
                            detailJson = detail.toString(),
                        ),
                    )
                }
                applier.deleteStagedApkFile(appCtx, staged.stagedFileName)
                MailboxEnrollmentStore.clearStagedApk(appCtx, staged.target, expectedFileName = staged.stagedFileName)
            } else if (!applier.stagedApkExists(appCtx, staged.stagedFileName)) {
                MailboxEnrollmentStore.clearStagedApk(appCtx, staged.target, expectedFileName = staged.stagedFileName)
            }
        }
    }

    /** A Plus OTA applies once this process is replaced; Lite cannot be observed, so it only ages out. */
    fun reconcilePendingOtas(context: Context, currentPid: Int = Process.myPid(), nowMs: Long = System.currentTimeMillis()) {
        val appCtx = context.applicationContext
        for (entry in MailboxEnrollmentStore.listPendingOtas(appCtx)) {
            val age = nowMs - entry.importedAtMs
            val done = when (entry.target) {
                "plus" -> (entry.importedPid != 0 && entry.importedPid != currentPid) || age > 48L * 60 * 60 * 1000L
                "lite" -> age > 24L * 60 * 60 * 1000L
                else -> false
            }
            if (done) MailboxEnrollmentStore.clearPendingOta(appCtx, entry.target)
        }
    }

    private fun recordPendingOta(context: Context, target: String, job: RemoteMailboxJob, importStatus: String, pid: Int) {
        if (importStatus == "already-imported") return
        MailboxEnrollmentStore.savePendingOta(
            context,
            PendingOtaUpdate(target, job.jobId, job.sha256, System.currentTimeMillis(), pid),
        )
    }

    suspend fun drainAll(
        context: Context,
        foreground: Boolean = foregroundProvider(context.applicationContext),
        budgetMs: Long = RUN_BUDGET_MS,
    ): DrainSummary = withContext(Dispatchers.IO) {
        val appCtx = context.applicationContext
        if (!MailboxEnrollmentStore.isEnabled(appCtx)) {
            return@withContext DrainSummary(DrainOutcome.SUCCESS, 0, 0, 0, 0, 0)
        }
        drainMutex.withLock {
            reconcileStagedApks(appCtx)
            val startedAt = System.currentTimeMillis()
            val deadline = startedAt + budgetMs
            val initialEnrollments = MailboxEnrollmentStore.listEnrollments(appCtx).filterNot { it.authRevoked }
            if (initialEnrollments.isEmpty()) {
                return@withLock DrainSummary(DrainOutcome.SUCCESS, 0, 0, 0, 0, 0)
            }

            val client = clientFactory()
            var processedJobs = 0
            var deferredLiteOta = 0
            var authRevoked = 0
            var transientErrors = 0
            var shouldRetry = false
            val seenPendingJobIds = mutableSetOf<String>()
            var allListsSucceeded = true

            MailboxEnrollmentStore.updateTelemetry(appCtx) { it.copy(lastAttemptAtMs = startedAt) }

            for (initialEnrollment in initialEnrollments) {
                if (System.currentTimeMillis() >= deadline || processedJobs >= MAX_JOBS_PER_RUN) {
                    allListsSucceeded = false
                    shouldRetry = true
                    break
                }
                var enrollment = MailboxEnrollmentStore.getEnrollment(appCtx, initialEnrollment.environmentId)
                    ?.takeIf { !it.authRevoked } ?: continue

                // Flush any persisted terminal receipts before listing/downloading jobs so lost receipts
                // never trigger duplicate downloads or notifications.
                when (val flush = flushPendingReceipts(appCtx, client, enrollment)) {
                    is FlushResult.Ok -> enrollment = flush.enrollment
                    is FlushResult.AuthRevoked -> {
                        allListsSucceeded = false
                        authRevoked++
                        continue
                    }
                    is FlushResult.Retry -> {
                        allListsSucceeded = false
                        transientErrors++
                        shouldRetry = true
                        continue
                    }
                }

                val handledInEnv = mutableSetOf<String>()
                // Loop until empty for this environment (bounded by run budget and max jobs).
                while (System.currentTimeMillis() < deadline && processedJobs < MAX_JOBS_PER_RUN) {
                    val (updatedEnrollment, listed) = executeWithTokenReload(appCtx, enrollment) { e ->
                        client.listPendingJobs(e)
                    }
                    enrollment = updatedEnrollment
                    when (listed) {
                        is MailboxHttpResult.AuthRevoked -> {
                            allListsSucceeded = false
                            if (MailboxEnrollmentStore.markAuthRevoked(appCtx, enrollment.environmentId, enrollment.mailboxToken)) {
                                authRevoked++
                            }
                            MailboxEnrollmentStore.updateTelemetry(appCtx) {
                                it.copy(
                                    lastHttpStatus = listed.httpStatus,
                                    lastError = "auth_revoked:${listed.reason}",
                                    lastOutcome = "auth_revoked",
                                )
                            }
                            break
                        }
                        is MailboxHttpResult.NotFound -> {
                            allListsSucceeded = false
                            MailboxEnrollmentStore.updateTelemetry(appCtx) {
                                it.copy(lastHttpStatus = listed.httpStatus, lastError = "mailbox_not_found")
                            }
                            break
                        }
                        is MailboxHttpResult.TransientFailure -> {
                            allListsSucceeded = false
                            transientErrors++
                            shouldRetry = true
                            MailboxEnrollmentStore.updateTelemetry(appCtx) {
                                it.copy(
                                    lastHttpStatus = listed.httpStatus,
                                    lastError = listed.message,
                                    lastOutcome = "transient_error",
                                )
                            }
                            break
                        }
                        is MailboxHttpResult.Ok -> {
                            MailboxEnrollmentStore.updateTelemetry(appCtx) {
                                it.copy(
                                    lastSuccessAtMs = System.currentTimeMillis(),
                                    lastHttpStatus = listed.httpStatus,
                                    lastError = null,
                                )
                            }
                            val pendingJobs = listed.value
                            pendingJobs.forEach { seenPendingJobIds.add(it.jobId) }
                            val nextJob = pendingJobs.firstOrNull { it.jobId !in handledInEnv }
                            if (nextJob == null) break

                            // If a pending terminal receipt already exists for this job, do not re-download it.
                            if (MailboxEnrollmentStore.hasPendingReceipt(appCtx, nextJob.jobId)) {
                                handledInEnv.add(nextJob.jobId)
                                shouldRetry = true
                                continue
                            }

                            // If notifications were previously disabled and we already staged this exact APK locally,
                            // avoid re-downloading and re-check whether notifications were enabled since then.
                            if (nextJob.state == "notifications_disabled" && nextJob.artifactKind == "apk") {
                                val existingStaged = MailboxEnrollmentStore.getStagedApk(appCtx, nextJob.updateTarget)
                                if (existingStaged != null && existingStaged.jobId == nextJob.jobId) {
                                    handledInEnv.add(nextJob.jobId)
                                    val reposted = applier.repostStagedApkNotification(
                                        appCtx,
                                        existingStaged.stagedFileName,
                                        existingStaged.target == "lite",
                                    )
                                    if (reposted) {
                                        MailboxEnrollmentStore.saveStagedApk(
                                            appCtx,
                                            existingStaged.copy(notificationsDisabled = false),
                                        )
                                        val receiptOutcome = sendTerminalReceipt(
                                            appCtx,
                                            client,
                                            enrollment,
                                            nextJob.jobId,
                                            stage = "staged_notified",
                                            status = "staged_notified",
                                            detail = JSONObject()
                                                .put("target", existingStaged.target)
                                                .put("notificationPosted", true)
                                                .put("packageName", existingStaged.packageName)
                                                .put("versionCode", existingStaged.versionCode),
                                        )
                                        if (receiptOutcome == JobProcessResult.RETRY) {
                                            transientErrors++
                                            shouldRetry = true
                                            break
                                        }
                                        processedJobs++
                                        seenPendingJobIds.remove(nextJob.jobId)
                                    }
                                    continue
                                }
                            }

                            handledInEnv.add(nextJob.jobId)
                            val jobOutcome = processJob(appCtx, client, enrollment, nextJob, foreground)
                            when (jobOutcome) {
                                JobProcessResult.DONE -> {
                                    processedJobs++
                                    seenPendingJobIds.remove(nextJob.jobId)
                                }
                                JobProcessResult.DEFERRED_LITE_OTA -> {
                                    deferredLiteOta++
                                }
                                JobProcessResult.AUTH_REVOKED -> {
                                    authRevoked++
                                    break
                                }
                                JobProcessResult.RETRY -> {
                                    transientErrors++
                                    shouldRetry = true
                                    break
                                }
                            }
                        }
                    }
                }
            }

            if (allListsSucceeded) {
                pruneStalePartFiles(appCtx, seenPendingJobIds)
            }

            DrainSummary(
                outcome = if (shouldRetry) DrainOutcome.RETRY else DrainOutcome.SUCCESS,
                checkedEnvironments = initialEnrollments.size,
                processedJobs = processedJobs,
                deferredLiteOtaJobs = deferredLiteOta,
                authRevokedEnvironments = authRevoked,
                transientErrors = transientErrors,
            )
        }
    }

    private sealed interface FlushResult {
        data class Ok(val enrollment: MailboxEnrollment) : FlushResult
        data object AuthRevoked : FlushResult
        data object Retry : FlushResult
    }

    private suspend fun flushPendingReceipts(
        context: Context,
        client: MailboxClient,
        initialEnrollment: MailboxEnrollment,
    ): FlushResult {
        var enrollment = initialEnrollment
        val pending = MailboxEnrollmentStore.listPendingReceipts(context, enrollment.environmentId)
        for (receipt in pending) {
            val detailObj = receipt.detailJson?.let { runCatching { JSONObject(it) }.getOrNull() }
            val (nextEnrollment, result) = executeWithTokenReload(context, enrollment) { e ->
                client.sendReceipt(
                    enrollment = e,
                    jobId = receipt.jobId,
                    receiptId = receipt.receiptId,
                    status = receipt.status,
                    retryable = receipt.retryable,
                    detail = detailObj,
                )
            }
            enrollment = nextEnrollment
            when (result) {
                is MailboxHttpResult.Ok, is MailboxHttpResult.NotFound -> {
                    MailboxEnrollmentStore.removePendingReceipt(context, receipt.jobId)
                }
                is MailboxHttpResult.AuthRevoked -> {
                    MailboxEnrollmentStore.markAuthRevoked(context, enrollment.environmentId, enrollment.mailboxToken)
                    return FlushResult.AuthRevoked
                }
                is MailboxHttpResult.TransientFailure -> {
                    if (result.httpStatus == 400 || result.httpStatus == 422) {
                        MailboxEnrollmentStore.removePendingReceipt(context, receipt.jobId)
                    } else {
                        return FlushResult.Retry
                    }
                }
            }
        }
        return FlushResult.Ok(enrollment)
    }

    /**
     * If a request returns `401 unknown_token` because a concurrent WS reconnect rotated the token
     * in [MailboxEnrollmentStore], reload the updated enrollment once and retry instead of revoking.
     */
    private suspend fun <T> executeWithTokenReload(
        context: Context,
        enrollment: MailboxEnrollment,
        call: suspend (MailboxEnrollment) -> MailboxHttpResult<T>,
    ): Pair<MailboxEnrollment, MailboxHttpResult<T>> {
        val first = call(enrollment)
        if (first is MailboxHttpResult.AuthRevoked && first.reason == "unknown_token") {
            val fresh = MailboxEnrollmentStore.getEnrollment(context, enrollment.environmentId)
            if (fresh != null && !fresh.authRevoked && fresh.mailboxToken != enrollment.mailboxToken) {
                return fresh to call(fresh)
            }
        }
        return enrollment to first
    }

    private suspend fun downloadWithTokenReload(
        context: Context,
        client: MailboxClient,
        enrollment: MailboxEnrollment,
        job: RemoteMailboxJob,
        partFile: File,
    ): Pair<MailboxEnrollment, MailboxClient.DownloadOutcome> {
        val first = client.downloadResumable(enrollment, job, partFile)
        if (first is MailboxClient.DownloadOutcome.AuthRevoked && first.reason == "unknown_token") {
            val fresh = MailboxEnrollmentStore.getEnrollment(context, enrollment.environmentId)
            if (fresh != null && !fresh.authRevoked && fresh.mailboxToken != enrollment.mailboxToken) {
                return fresh to client.downloadResumable(fresh, job, partFile)
            }
        }
        return enrollment to first
    }

    private enum class JobProcessResult {
        DONE,
        DEFERRED_LITE_OTA,
        AUTH_REVOKED,
        RETRY,
    }

    private suspend fun processJob(
        context: Context,
        client: MailboxClient,
        initialEnrollment: MailboxEnrollment,
        job: RemoteMailboxJob,
        foreground: Boolean,
    ): JobProcessResult {
        var enrollment = initialEnrollment
        // Lite .t3update downloads run inside Lite's ContentProvider process; under Doze/background
        // Lite may not hold network access, so prompt the user once to open Plus and apply on foreground drain.
        if (job.artifactKind == "t3update" && job.updateTarget == "lite") {
            if (foreground) return processLiteOtaForeground(context, client, enrollment, job)
            if (!MailboxEnrollmentStore.hasNotifiedLiteJob(context, job.jobId) &&
                applier.postLiteOtaOpenPlusNotification(context)
            ) {
                MailboxEnrollmentStore.markNotifiedLiteJob(context, job.jobId)
            }
            MailboxEnrollmentStore.updateTelemetry(context) {
                it.copy(lastJobId = job.jobId, lastOutcome = "lite_ota_waiting_for_foreground")
            }
            return JobProcessResult.DEFERRED_LITE_OTA
        }

        val partFile = File(MailboxEnrollmentStore.downloadsDir(context), "${job.jobId}.part")
        val (afterDownloadEnrollment, download) = downloadWithTokenReload(context, client, enrollment, job, partFile)
        enrollment = afterDownloadEnrollment
        when (download) {
            is MailboxClient.DownloadOutcome.AuthRevoked -> {
                MailboxEnrollmentStore.markAuthRevoked(context, enrollment.environmentId, enrollment.mailboxToken)
                MailboxEnrollmentStore.updateTelemetry(context) {
                    it.copy(
                        lastHttpStatus = download.httpStatus,
                        lastError = "auth_revoked:${download.reason}",
                        lastJobId = job.jobId,
                        lastOutcome = "auth_revoked",
                    )
                }
                return JobProcessResult.AUTH_REVOKED
            }
            is MailboxClient.DownloadOutcome.Gone -> {
                partFile.delete()
                return JobProcessResult.DONE
            }
            is MailboxClient.DownloadOutcome.TransientError -> {
                MailboxEnrollmentStore.updateTelemetry(context) {
                    it.copy(lastError = download.message, lastJobId = job.jobId, lastOutcome = "download_interrupted")
                }
                return JobProcessResult.RETRY
            }
            is MailboxClient.DownloadOutcome.HashMismatch -> {
                partFile.delete()
                MailboxEnrollmentStore.updateTelemetry(context) {
                    it.copy(lastError = "sha256_mismatch", lastJobId = job.jobId, lastOutcome = "failed")
                }
                return sendTerminalReceipt(
                    context,
                    client,
                    enrollment,
                    job.jobId,
                    stage = "failed-hash",
                    status = "failed",
                    retryable = false,
                    detail = JSONObject()
                        .put("reason", "sha256_mismatch")
                        .put("expected", download.expected)
                        .put("actual", download.actual),
                )
            }
            is MailboxClient.DownloadOutcome.Verified -> {
                sendBestEffortProgressReceipt(
                    context,
                    client,
                    enrollment,
                    job.jobId,
                    stage = "downloaded",
                    status = "downloaded",
                    detail = JSONObject()
                        .put("sha256", download.sha256)
                        .put("sizeBytes", job.sizeBytes)
                        .put("resumedFromBytes", download.resumedFromBytes),
                )
            }
        }

        return try {
            if (job.artifactKind == "apk") {
                val lite = job.updateTarget == "lite"
                val staged = applier.stageApk(context, partFile, job.sha256, lite)
                val status = staged.optString("status", "staged_notified")
                val resolvedTarget = staged.optString("target", job.updateTarget)
                val stagedFileName = staged.optString("stagedFileName")
                if (stagedFileName.isNotEmpty()) {
                    MailboxEnrollmentStore.saveStagedApk(
                        context,
                        StagedPendingApk(
                            environmentId = enrollment.environmentId,
                            jobId = job.jobId,
                            target = resolvedTarget,
                            stagedFileName = stagedFileName,
                            packageName = staged.optString("packageName"),
                            versionName = staged.optString("versionName").ifEmpty { null },
                            versionCode = staged.optLong("versionCode", 0L),
                            sha256 = job.sha256,
                            notificationsDisabled = status == "notifications_disabled",
                        ),
                    )
                }
                partFile.delete()
                MailboxEnrollmentStore.updateTelemetry(context) {
                    it.copy(lastError = null, lastJobId = job.jobId, lastOutcome = status)
                }
                sendTerminalReceipt(
                    context,
                    client,
                    enrollment,
                    job.jobId,
                    stage = status,
                    status = status,
                    detail = staged,
                )
            } else {
                // Plus signed .t3update archive (verified RSA signature, runtime fingerprint, and asset hashes).
                val rawImportStatus = applier.importPlusOta(context, partFile, job.sha256)
                recordPendingOta(context, "plus", job, rawImportStatus, Process.myPid())
                val normalizedStatus = if (rawImportStatus == "already-imported") "already_imported" else "imported"
                val notified = applier.postOtaReadyNotification(context, lite = false)
                partFile.delete()
                MailboxEnrollmentStore.updateTelemetry(context) {
                    it.copy(lastError = null, lastJobId = job.jobId, lastOutcome = normalizedStatus)
                }
                sendTerminalReceipt(
                    context,
                    client,
                    enrollment,
                    job.jobId,
                    stage = normalizedStatus,
                    status = normalizedStatus,
                    detail = JSONObject()
                        .put("target", "plus")
                        .put("importStatus", rawImportStatus)
                        .put("notificationPosted", notified)
                        .put("activatesOnNextColdStart", true),
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: UpdateInstallBusyException) {
            // Another install is running right now; keep partial file and retry cleanly without failing the job.
            MailboxEnrollmentStore.updateTelemetry(context) {
                it.copy(lastError = e.message ?: "install_busy", lastJobId = job.jobId, lastOutcome = "install_busy")
            }
            JobProcessResult.RETRY
        } catch (e: AlreadyInstalledUpdateException) {
            partFile.delete()
            MailboxEnrollmentStore.updateTelemetry(context) {
                it.copy(lastError = null, lastJobId = job.jobId, lastOutcome = "already_imported")
            }
            sendTerminalReceipt(
                context,
                client,
                enrollment,
                job.jobId,
                stage = "already_imported",
                status = "already_imported",
                detail = JSONObject()
                    .put("target", job.updateTarget)
                    .put("reason", e.message ?: "already_installed"),
            )
        } catch (e: Throwable) {
            val permanent = isPermanentValidationError(e)
            if (permanent) partFile.delete()
            val errorMsg = e.message ?: e.javaClass.simpleName
            BbLog.w(TAG, "Mailbox job ${job.jobId} failed (permanent=$permanent)", e)
            MailboxEnrollmentStore.updateTelemetry(context) {
                it.copy(lastError = errorMsg, lastJobId = job.jobId, lastOutcome = "failed")
            }
            val receiptResult = if (permanent) {
                sendTerminalReceipt(
                    context,
                    client,
                    enrollment,
                    job.jobId,
                    stage = "failed-permanent",
                    status = "failed",
                    retryable = false,
                    detail = JSONObject().put("error", errorMsg).put("permanent", true),
                )
            } else {
                sendBestEffortProgressReceipt(
                    context,
                    client,
                    enrollment,
                    job.jobId,
                    stage = "failed-retry-${System.currentTimeMillis()}",
                    status = "failed",
                    retryable = true,
                    detail = JSONObject().put("error", errorMsg).put("permanent", false),
                )
                JobProcessResult.RETRY
            }
            if (permanent) receiptResult else JobProcessResult.RETRY
        }
    }

    private suspend fun processLiteOtaForeground(
        context: Context,
        client: MailboxClient,
        initialEnrollment: MailboxEnrollment,
        job: RemoteMailboxJob,
    ): JobProcessResult {
        val (enrollment, offerResult) = executeWithTokenReload(context, initialEnrollment) { e ->
            client.mintLiteTransferUrl(e, job.jobId)
        }
        val offer = when (offerResult) {
            is MailboxHttpResult.Ok -> offerResult.value
            is MailboxHttpResult.AuthRevoked -> {
                MailboxEnrollmentStore.markAuthRevoked(context, enrollment.environmentId, enrollment.mailboxToken)
                return JobProcessResult.AUTH_REVOKED
            }
            is MailboxHttpResult.NotFound -> return JobProcessResult.DONE
            is MailboxHttpResult.TransientFailure -> return JobProcessResult.RETRY
        }
        return try {
            val rawImportStatus = applier.importLiteOta(context, offer.url, offer.sha256, offer.sizeBytes)
            recordPendingOta(context, "lite", job, rawImportStatus, 0)
            val normalizedStatus = if (rawImportStatus == "already-imported") "already_imported" else "imported"
            val notified = applier.postOtaReadyNotification(context, lite = true)
            MailboxEnrollmentStore.updateTelemetry(context) {
                it.copy(lastError = null, lastJobId = job.jobId, lastOutcome = normalizedStatus)
            }
            sendTerminalReceipt(
                context,
                client,
                enrollment,
                job.jobId,
                stage = normalizedStatus,
                status = normalizedStatus,
                detail = JSONObject()
                    .put("target", "lite")
                    .put("importStatus", rawImportStatus)
                    .put("notificationPosted", notified)
                    .put("activatesOnNextColdStart", true),
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            val retryable = isRetryableLiteError(e)
            val errorMsg = e.message ?: e.javaClass.simpleName
            MailboxEnrollmentStore.updateTelemetry(context) {
                it.copy(lastError = errorMsg, lastJobId = job.jobId, lastOutcome = "failed")
            }
            if (retryable) {
                sendBestEffortProgressReceipt(
                    context,
                    client,
                    enrollment,
                    job.jobId,
                    stage = "failed-lite-retry-${System.currentTimeMillis()}",
                    status = "failed",
                    retryable = true,
                    detail = JSONObject().put("error", errorMsg).put("target", "lite"),
                )
                JobProcessResult.RETRY
            } else {
                sendTerminalReceipt(
                    context,
                    client,
                    enrollment,
                    job.jobId,
                    stage = "failed-lite-permanent",
                    status = "failed",
                    retryable = false,
                    detail = JSONObject().put("error", errorMsg).put("target", "lite"),
                )
            }
        }
    }

    private suspend fun sendBestEffortProgressReceipt(
        context: Context,
        client: MailboxClient,
        enrollment: MailboxEnrollment,
        jobId: String,
        stage: String,
        status: String,
        retryable: Boolean? = null,
        detail: JSONObject? = null,
    ) {
        val receiptId = MailboxEnrollmentStore.getOrCreateReceiptId(context, jobId, stage)
        runCatching {
            executeWithTokenReload(context, enrollment) { e ->
                client.sendReceipt(e, jobId, receiptId, status, retryable, detail)
            }
        }
    }

    /**
     * Posts a terminal/significant receipt and persists it in the local pending-receipt outbox
     * if delivery fails so the next drain flushes it instead of re-downloading the artifact.
     */
    private suspend fun sendTerminalReceipt(
        context: Context,
        client: MailboxClient,
        enrollment: MailboxEnrollment,
        jobId: String,
        stage: String,
        status: String,
        retryable: Boolean? = null,
        detail: JSONObject? = null,
    ): JobProcessResult {
        val receiptId = MailboxEnrollmentStore.getOrCreateReceiptId(context, jobId, stage)
        val (usedEnrollment, result) = executeWithTokenReload(context, enrollment) { e ->
            client.sendReceipt(e, jobId, receiptId, status, retryable, detail)
        }
        return when (result) {
            is MailboxHttpResult.Ok, is MailboxHttpResult.NotFound -> {
                MailboxEnrollmentStore.removePendingReceipt(context, jobId)
                JobProcessResult.DONE
            }
            is MailboxHttpResult.AuthRevoked -> {
                MailboxEnrollmentStore.savePendingReceipt(
                    context,
                    PendingMailboxReceipt(
                        environmentId = usedEnrollment.environmentId,
                        jobId = jobId,
                        receiptId = receiptId,
                        status = status,
                        retryable = retryable,
                        detailJson = detail?.toString(),
                    ),
                )
                MailboxEnrollmentStore.markAuthRevoked(context, usedEnrollment.environmentId, usedEnrollment.mailboxToken)
                JobProcessResult.AUTH_REVOKED
            }
            is MailboxHttpResult.TransientFailure -> {
                MailboxEnrollmentStore.savePendingReceipt(
                    context,
                    PendingMailboxReceipt(
                        environmentId = usedEnrollment.environmentId,
                        jobId = jobId,
                        receiptId = receiptId,
                        status = status,
                        retryable = retryable,
                        detailJson = detail?.toString(),
                    ),
                )
                JobProcessResult.RETRY
            }
        }
    }

    private fun isPermanentValidationError(error: Throwable): Boolean =
        error is FilesDoor.Failure ||
            error is IllegalArgumentException ||
            error is SecurityException ||
            error is IllegalStateException

    private fun isRetryableLiteError(error: Throwable): Boolean {
        if (error is IOException || error is SocketTimeoutException || error is SocketException || error is UnknownHostException) {
            return true
        }
        val msg = error.message.orEmpty()
        return msg.contains("timeout", ignoreCase = true) ||
            msg.contains("timed out", ignoreCase = true) ||
            msg.contains("network", ignoreCase = true) ||
            msg.contains("connect", ignoreCase = true) ||
            msg.contains("http 5", ignoreCase = true) ||
            msg.contains("download", ignoreCase = true)
    }

    private fun pruneStalePartFiles(context: Context, activeJobIds: Set<String>) {
        MailboxEnrollmentStore.downloadsDir(context).listFiles()?.forEach { file ->
            if (!file.isFile || !file.name.endsWith(".part")) return@forEach
            val jobId = file.name.removeSuffix(".part")
            if (jobId !in activeJobIds) {
                file.delete()
            }
        }
    }
}
