package com.t3tools.t3code.plus.control.mailbox

import android.content.Context
import com.t3tools.t3code.plus.control.BbBridgeCoordinator
import com.t3tools.t3code.plus.control.BbLog
import com.t3tools.t3code.plus.control.PlusUpdateArchive
import com.t3tools.t3code.plus.control.batterySaverOn
import com.t3tools.t3code.plus.control.doors.AlreadyInstalledUpdateException
import com.t3tools.t3code.plus.control.doors.FilesDoor
import com.t3tools.t3code.plus.control.doors.InstallDoor
import com.t3tools.t3code.plus.control.doors.UpdateInstallBusyException
import com.t3tools.updates.UpdateArchiveImporter
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import kotlin.coroutines.coroutineContext

enum class DrainOutcome {
    SUCCESS,
    RETRY,
}

data class DrainSummary(
    val outcome: DrainOutcome,
    val checkedEnvironments: Int,
    val processedJobs: Int,
    val authRevokedEnvironments: Int,
    val transientErrors: Int,
)

internal interface MailboxArtifactApplier {
    fun stageApk(context: Context, file: File, sha256: String, lite: Boolean): JSONObject
    fun importPlusOta(context: Context, file: File, sha256: String): String
    fun importLiteOta(context: Context, file: File, sha256: String): String
    fun repostStagedApkNotification(context: Context, staged: StagedPendingApk): Boolean
    fun installedStagedVersion(context: Context, packageName: String, versionCode: Long): Long?
    fun stagedApkExists(context: Context, stagedFileName: String): Boolean
    fun deleteStagedApkFile(context: Context, stagedFileName: String)
}

internal object DefaultMailboxArtifactApplier : MailboxArtifactApplier {
    override fun stageApk(context: Context, file: File, sha256: String, lite: Boolean): JSONObject =
        InstallDoor(context).stageVerifiedMailboxApk(file, sha256, lite)

    override fun importPlusOta(context: Context, file: File, sha256: String): String =
        UpdateArchiveImporter.importRelease(context, file, sha256)

    override fun importLiteOta(context: Context, file: File, sha256: String): String =
        PlusUpdateArchive.importLite(context, file, sha256)

    override fun repostStagedApkNotification(context: Context, staged: StagedPendingApk): Boolean =
        InstallDoor(context).repostStagedApkNotification(staged)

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
    private const val OPEN_CHECK_INTERVAL_MS = 60_000L

    private val drainMutex = Mutex()

    // Receipts the last check failed to deliver. Only drainAll touches it, under drainMutex.
    private val failedReceiptIds = mutableSetOf<String>()

    @Volatile
    internal var clientFactory: () -> MailboxClient = { MailboxClient() }

    @Volatile
    internal var applier: MailboxArtifactApplier = DefaultMailboxArtifactApplier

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

    // Installing T3Code+ restarts it seconds after the check that fetched the package, and the server holds
    // every later update until it hears of the install. So an install, or a receipt still to be sent, does
    // not wait out the interval between checks on open. A receipt the last check failed to deliver does
    // wait, so a computer that is unreachable is asked once per interval and not on every open.
    private fun hasNewsForServer(context: Context): Boolean =
        MailboxEnrollmentStore.listStagedApks(context).any {
            applier.installedStagedVersion(context, it.packageName, it.versionCode) != null
        } || MailboxEnrollmentStore.listEnrollments(context).any { enrollment ->
            !enrollment.authRevoked &&
                MailboxEnrollmentStore.listPendingReceipts(context, enrollment.environmentId)
                    .any { it.receiptId !in failedReceiptIds }
        }

    suspend fun drainAll(
        context: Context,
        budgetMs: Long = RUN_BUDGET_MS,
        onOpen: Boolean = false,
    ): DrainSummary = withContext(Dispatchers.IO) {
        val appCtx = context.applicationContext
        drainMutex.withLock {
            val skipped = DrainSummary(DrainOutcome.SUCCESS, 0, 0, 0, 0)
            if (!MailboxEnrollmentStore.isEnabled(appCtx)) return@withLock skipped
            val startedAt = System.currentTimeMillis()
            if (onOpen) {
                if (!BbBridgeCoordinator.foreground || !appCtx.batterySaverOn()) return@withLock skipped
                val last = MailboxEnrollmentStore.getTelemetry(appCtx).lastAttemptAtMs
                if (last != null && startedAt - last in 0 until OPEN_CHECK_INTERVAL_MS && !hasNewsForServer(appCtx)) {
                    return@withLock skipped
                }
            }
            reconcileStagedApks(appCtx)
            val deadline = startedAt + budgetMs
            val initialEnrollments = MailboxEnrollmentStore.listEnrollments(appCtx).filterNot { it.authRevoked }
            if (initialEnrollments.isEmpty()) {
                return@withLock skipped
            }

            val client = clientFactory()
            var processedJobs = 0
            var authRevoked = 0
            var transientErrors = 0
            var shouldRetry = false
            val seenPendingJobIds = mutableSetOf<String>()
            var allListsSucceeded = true

            MailboxEnrollmentStore.updateTelemetry(appCtx) { it.copy(lastAttemptAtMs = startedAt) }
            failedReceiptIds.clear()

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
                                    val reposted = applier.repostStagedApkNotification(appCtx, existingStaged)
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
                            val jobOutcome = processJob(appCtx, client, enrollment, nextJob)
                            when (jobOutcome) {
                                JobProcessResult.DONE -> {
                                    processedJobs++
                                    seenPendingJobIds.remove(nextJob.jobId)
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
                        failedReceiptIds += pending.map { it.receiptId }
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
        AUTH_REVOKED,
        RETRY,
    }

    private suspend fun processJob(
        context: Context,
        client: MailboxClient,
        initialEnrollment: MailboxEnrollment,
        job: RemoteMailboxJob,
    ): JobProcessResult {
        var enrollment = initialEnrollment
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

        coroutineContext.ensureActive()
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
                // The app that imports it checks the RSA signature, the runtime and every asset hash.
                val lite = job.updateTarget == "lite"
                val imported = if (lite) {
                    applier.importLiteOta(context, partFile, job.sha256)
                } else {
                    applier.importPlusOta(context, partFile, job.sha256)
                }
                val normalizedStatus = if (imported == "already-imported") "already_imported" else "imported"
                val notified = UpdateNews.ota(context, job.updateTarget, partFile, job.sha256, imported)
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
                        .put("target", job.updateTarget)
                        .put("importStatus", imported)
                        .put("notificationPosted", notified),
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
        }.onFailure { if (it is CancellationException) throw it }
    }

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
        // The activity can pause as soon as the update notice appears, even during this POST.
        MailboxEnrollmentStore.savePendingReceipt(
            context,
            PendingMailboxReceipt(
                environmentId = enrollment.environmentId,
                jobId = jobId,
                receiptId = receiptId,
                status = status,
                retryable = retryable,
                detailJson = detail?.toString(),
            ),
        )
        val (usedEnrollment, result) = executeWithTokenReload(context, enrollment) { e ->
            client.sendReceipt(e, jobId, receiptId, status, retryable, detail)
        }
        return when (result) {
            is MailboxHttpResult.Ok, is MailboxHttpResult.NotFound -> {
                MailboxEnrollmentStore.removePendingReceipt(context, jobId)
                JobProcessResult.DONE
            }
            is MailboxHttpResult.AuthRevoked -> {
                MailboxEnrollmentStore.markAuthRevoked(context, usedEnrollment.environmentId, usedEnrollment.mailboxToken)
                JobProcessResult.AUTH_REVOKED
            }
            is MailboxHttpResult.TransientFailure -> {
                failedReceiptIds += receiptId
                JobProcessResult.RETRY
            }
        }
    }

    private fun isPermanentValidationError(error: Throwable): Boolean =
        error is FilesDoor.Failure ||
            error is IllegalArgumentException ||
            error is SecurityException ||
            error is IllegalStateException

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
