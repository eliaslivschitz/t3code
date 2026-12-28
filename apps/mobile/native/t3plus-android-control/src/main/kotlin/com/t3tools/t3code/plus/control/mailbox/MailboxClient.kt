package com.t3tools.t3code.plus.control.mailbox

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.concurrent.TimeUnit
import kotlin.coroutines.coroutineContext
import kotlin.coroutines.resumeWithException

data class RemoteMailboxJob(
    val jobId: String,
    val enrollmentId: String,
    val clientId: String,
    val artifactKind: String,
    val updateTarget: String,
    val fileName: String,
    val sizeBytes: Long,
    val sha256: String,
    val state: String,
    val attemptCount: Int,
    val maxAttempts: Int,
    val expiresAt: String,
)

sealed interface MailboxHttpResult<out T> {
    data class Ok<T>(val value: T, val httpStatus: Int) : MailboxHttpResult<T>
    data class AuthRevoked(val httpStatus: Int, val reason: String) : MailboxHttpResult<Nothing>
    data class NotFound(val httpStatus: Int) : MailboxHttpResult<Nothing>
    data class TransientFailure(val httpStatus: Int?, val message: String) : MailboxHttpResult<Nothing>
}

data class MailboxPingInfo(
    val enrollmentId: String,
    val clientId: String,
    val environmentId: String,
    val pendingCount: Int,
)

data class RemoteHeavyQueueJob(
    val kind: String,
    val label: String,
    val minutes: Int,
)

data class RemoteHeavyQueueStatus(
    val state: String,
    val label: String,
    val since: Long,
    val waitingForMemory: Boolean,
    val aheadCount: Int,
    val running: List<RemoteHeavyQueueJob>,
)

data class RemoteBuildJob(
    val variant: String,
    val action: String,
    val status: String,
    val versionCode: Int?,
    val reason: String?,
    val summary: String?,
    val startedAt: Long?,
    val finishedAt: Long?,
    val deliveryState: String?,
)

data class RemoteBuildError(
    val stage: String,
    val message: String,
)

data class RemoteAndroidBuild(
    val state: String,
    val sourceSha: String,
    val shortSha: String,
    val commitSubject: String?,
    val attempt: Int,
    val stage: String,
    val stageStartedAt: Long?,
    val startedAt: Long,
    val updatedAt: Long,
    val activeVariant: String?,
    val currentTask: String?,
    val heavyQueue: RemoteHeavyQueueStatus?,
    val jobs: List<RemoteBuildJob>,
    val logUpdatedAt: Long?,
    val logTail: List<String>,
    val error: RemoteBuildError?,
)

data class RemoteBuildStatusResponse(
    val environmentId: String,
    val pendingCount: Int,
    val configured: Boolean,
    val watcherRunning: Boolean,
    val lastCompletedShortSha: String?,
    val build: RemoteAndroidBuild?,
)

class MailboxClient(
    private val http: OkHttpClient = defaultOkHttpClient(),
) {
    @Volatile
    private var clockOffsetSeconds: Long = 0L

    suspend fun ping(enrollment: MailboxEnrollment): MailboxHttpResult<MailboxPingInfo> {
        val url = "${enrollment.baseUrl}/api/android-updates/mailbox/ping"
        return executeJson(enrollment, "POST", url, ByteArray(0).toRequestBody(JSON_MEDIA_TYPE)) { json, code ->
            MailboxHttpResult.Ok(
                MailboxPingInfo(
                    enrollmentId = json.optString("enrollmentId"),
                    clientId = json.optString("clientId"),
                    environmentId = json.optString("environmentId"),
                    pendingCount = json.optInt("pendingCount", 0),
                ),
                code,
            )
        }
    }

    suspend fun getBuildStatus(enrollment: MailboxEnrollment): MailboxHttpResult<RemoteBuildStatusResponse> {
        val url = "${enrollment.baseUrl}/api/android-updates/mailbox/build-status"
        return executeJson(enrollment, "GET", url, null) { json, code ->
            MailboxHttpResult.Ok(parseBuildStatus(json), code)
        }
    }

    suspend fun listPendingJobs(enrollment: MailboxEnrollment): MailboxHttpResult<List<RemoteMailboxJob>> {
        val url = "${enrollment.baseUrl}/api/android-updates/mailbox/jobs"
        return executeJson(enrollment, "GET", url, null) { json, code ->
            val arr = json.optJSONArray("jobs")
            val jobs = mutableListOf<RemoteMailboxJob>()
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    jobs.add(
                        RemoteMailboxJob(
                            jobId = obj.getString("jobId"),
                            enrollmentId = obj.getString("enrollmentId"),
                            clientId = obj.getString("clientId"),
                            artifactKind = obj.getString("artifactKind"),
                            updateTarget = obj.getString("updateTarget"),
                            fileName = obj.getString("fileName"),
                            sizeBytes = obj.getLong("sizeBytes"),
                            sha256 = obj.getString("sha256"),
                            state = obj.getString("state"),
                            attemptCount = obj.optInt("attemptCount", 0),
                            maxAttempts = obj.optInt("maxAttempts", 5),
                            expiresAt = obj.optString("expiresAt"),
                        ),
                    )
                }
            }
            MailboxHttpResult.Ok(jobs, code)
        }
    }

    suspend fun sendReceipt(
        enrollment: MailboxEnrollment,
        jobId: String,
        receiptId: String,
        status: String,
        retryable: Boolean? = null,
        detail: JSONObject? = null,
    ): MailboxHttpResult<String> {
        val url = "${enrollment.baseUrl}/api/android-updates/mailbox/jobs/$jobId/receipt"
        val body = JSONObject()
            .put("receiptId", receiptId)
            .put("status", status)
            .apply {
                if (retryable != null) put("retryable", retryable)
                if (detail != null) put("detail", detail)
            }
            .toString()
            .toRequestBody(JSON_MEDIA_TYPE)
        return executeJson(enrollment, "POST", url, body) { json, code ->
            MailboxHttpResult.Ok(json.optString("state", status), code)
        }
    }

    sealed interface DownloadOutcome {
        data class Verified(val file: File, val sha256: String, val resumedFromBytes: Long) : DownloadOutcome
        data class HashMismatch(val expected: String, val actual: String) : DownloadOutcome
        data class AuthRevoked(val httpStatus: Int, val reason: String) : DownloadOutcome
        data class Gone(val httpStatus: Int) : DownloadOutcome
        data class TransientError(val message: String) : DownloadOutcome
    }

    suspend fun downloadResumable(
        enrollment: MailboxEnrollment,
        job: RemoteMailboxJob,
        partFile: File,
        allowHashRetry: Boolean = true,
    ): DownloadOutcome = withContext(Dispatchers.IO) {
        partFile.parentFile?.mkdirs()
        if (partFile.exists() && partFile.length() > job.sizeBytes) {
            partFile.delete()
        }
        val firstAttempt = downloadOnce(enrollment, job, partFile)
        if (firstAttempt is DownloadOutcome.HashMismatch && allowHashRetry) {
            // A stale/corrupt partial file can cause a mismatch; delete and try one clean full download.
            partFile.delete()
            return@withContext downloadOnce(enrollment, job, partFile)
        }
        firstAttempt
    }

    private suspend fun downloadOnce(
        enrollment: MailboxEnrollment,
        job: RemoteMailboxJob,
        partFile: File,
    ): DownloadOutcome {
        var existingBytes = if (partFile.isFile) partFile.length() else 0L
        if (existingBytes > job.sizeBytes) {
            partFile.delete()
            existingBytes = 0L
        }
        if (existingBytes == job.sizeBytes && job.sizeBytes > 0L) {
            val actualSha = sha256File(partFile)
            return if (actualSha.equals(job.sha256, ignoreCase = true)) {
                DownloadOutcome.Verified(partFile, actualSha, existingBytes)
            } else {
                DownloadOutcome.HashMismatch(job.sha256, actualSha)
            }
        }

        val url = "${enrollment.baseUrl}/api/android-updates/mailbox/jobs/${job.jobId}/artifact"
        try {
            withResponse(enrollment, "GET", url, null, customize = { builder ->
                if (existingBytes > 0L) builder.header("Range", "bytes=$existingBytes-")
            }) { res ->
                val code = res.code
                if (code == 401 || code == 403) {
                    val reason = parseErrorReason(res.body?.string())
                    return if (isPermanentRevocationReason(reason)) {
                        DownloadOutcome.AuthRevoked(code, reason)
                    } else {
                        DownloadOutcome.TransientError("Transient auth rejection (HTTP $code: $reason)")
                    }
                }
                if (code == 404 || code == 410) {
                    return DownloadOutcome.Gone(code)
                }
                if (code == 416) {
                    partFile.delete()
                    return DownloadOutcome.TransientError("Range not satisfiable; reset partial download")
                }
                if (code != 200 && code != 206) {
                    return DownloadOutcome.TransientError("Artifact download failed (HTTP $code)")
                }

                val append = if (code == 206 && existingBytes > 0L) {
                    val contentRange = res.header("Content-Range").orEmpty()
                    val match = CONTENT_RANGE_PATTERN.matchEntire(contentRange.trim())
                    val rangeStart = match?.groupValues?.get(1)?.toLongOrNull()
                    val rangeTotal = match?.groupValues?.get(3)?.toLongOrNull()
                    if (rangeStart != existingBytes || rangeTotal != job.sizeBytes) {
                        partFile.delete()
                        return DownloadOutcome.TransientError("Unexpected Content-Range header: $contentRange")
                    }
                    true
                } else {
                    existingBytes = 0L
                    false
                }

                val body = res.body ?: return DownloadOutcome.TransientError("Empty response body")
                try {
                    body.byteStream().use { input ->
                        FileOutputStream(partFile, append).use { output ->
                            val buffer = ByteArray(64 * 1024)
                            var total = existingBytes
                            while (true) {
                                coroutineContext.ensureActive()
                                val n = input.read(buffer)
                                if (n < 0) break
                                total += n
                                if (total > job.sizeBytes) {
                                    partFile.delete()
                                    return DownloadOutcome.HashMismatch(job.sha256, "size-exceeded")
                                }
                                output.write(buffer, 0, n)
                            }
                            output.flush()
                        }
                    }
                } catch (e: IOException) {
                    return DownloadOutcome.TransientError(e.message ?: "Download interrupted")
                }
            }
        } catch (e: IOException) {
            return DownloadOutcome.TransientError(e.message ?: "Network error while downloading update")
        }

        val downloadedSize = partFile.length()
        if (downloadedSize < job.sizeBytes) {
            return DownloadOutcome.TransientError("Download incomplete ($downloadedSize/${job.sizeBytes} bytes)")
        }
        val actualSha = sha256File(partFile)
        return if (actualSha.equals(job.sha256, ignoreCase = true)) {
            DownloadOutcome.Verified(partFile, actualSha, existingBytes)
        } else {
            DownloadOutcome.HashMismatch(job.sha256, actualSha)
        }
    }

    private suspend fun <T> executeJson(
        enrollment: MailboxEnrollment,
        method: String,
        url: String,
        body: RequestBody?,
        parseOk: (JSONObject, Int) -> MailboxHttpResult<T>,
    ): MailboxHttpResult<T> {
        return try {
            withResponse(enrollment, method, url, body) { res ->
                val code = res.code
                val text = runCatching { res.body?.string().orEmpty() }.getOrDefault("")
                when {
                    code in 200..299 -> {
                        runCatching { parseOk(JSONObject(text), code) }
                            .getOrElse { MailboxHttpResult.TransientFailure(code, "Malformed JSON response") }
                    }
                    code == 401 || code == 403 -> {
                        val reason = parseErrorReason(text)
                        if (isPermanentRevocationReason(reason)) {
                            MailboxHttpResult.AuthRevoked(code, reason)
                        } else {
                            MailboxHttpResult.TransientFailure(code, "HTTP $code: $reason")
                        }
                    }
                    code == 404 || code == 410 -> MailboxHttpResult.NotFound(code)
                    else -> MailboxHttpResult.TransientFailure(code, "HTTP $code: ${parseErrorReason(text)}")
                }
            }
        } catch (e: IOException) {
            MailboxHttpResult.TransientFailure(null, e.message ?: "Network error")
        }
    }

    private suspend inline fun <T> withResponse(
        enrollment: MailboxEnrollment,
        method: String,
        url: String,
        body: RequestBody?,
        noinline customize: (Request.Builder) -> Unit = {},
        consume: (Response) -> T,
    ): T {
        var retried = false
        while (true) {
            coroutineContext.ensureActive()
            val call = signedCall(enrollment, method, url, body, customize)
            // A child without a running body completes on cancellation even while this thread is blocked in read().
            val reading = Job(coroutineContext.job)
            reading.invokeOnCompletion { cause -> if (cause != null) call.cancel() }
            try {
                awaitCall(call).use { response ->
                    val epoch = if (retried) null else clockCorrection(response)
                    if (epoch == null) return consume(response)
                    clockOffsetSeconds = epoch - (System.currentTimeMillis() / 1000L)
                    retried = true
                }
            } finally {
                reading.complete()
                coroutineContext.ensureActive()
            }
        }
    }

    private fun clockCorrection(response: Response): Long? {
        if (response.code != 401) return null
        val date = response.header("Date") ?: return null
        val isTimeWindow = runCatching {
            JSONObject(response.peekBody(4096).string()).optString("dpopFailureReason") == "time_window"
        }.getOrDefault(false)
        return if (isTimeWindow) parseHttpDateEpochSeconds(date) else null
    }

    private fun signedCall(
        enrollment: MailboxEnrollment,
        method: String,
        url: String,
        body: RequestBody?,
        customize: (Request.Builder) -> Unit,
    ): Call {
        val nowSeconds = (System.currentTimeMillis() / 1000L) + clockOffsetSeconds
        val proof = MailboxKeyStore.createDpopProof(
            environmentId = enrollment.environmentId,
            method = method,
            url = url,
            accessToken = enrollment.mailboxToken,
            nowEpochSeconds = nowSeconds,
        )
        val builder = Request.Builder()
            .url(url)
            .method(method, body)
            .header("Authorization", "DPoP ${enrollment.mailboxToken}")
            .header("DPoP", proof)
            .header("Accept", "application/json")
        customize(builder)
        return http.newCall(builder.build())
    }

    private suspend fun awaitCall(call: Call): Response =
        suspendCancellableCoroutine { cont ->
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (cont.isActive) cont.resumeWithException(e)
                }

                override fun onResponse(call: Call, response: Response) {
                    cont.resume(response) { _, unused, _ -> unused.close() }
                }
            })
        }

    companion object {
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private val CONTENT_RANGE_PATTERN = Regex("""bytes (\d+)-(\d+)/(\d+)""")

        fun defaultOkHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .callTimeout(3, TimeUnit.MINUTES)
            .build()

        internal val REVOCATION_REASONS = setOf(
            "unknown_token",
            "revoked_or_expired",
            "connect_trust_revoked",
            "owner_session_revoked",
            "policy_disallowed",
            "connect_policy_disallowed",
        )

        internal fun isPermanentRevocationReason(reason: String): Boolean =
            reason in REVOCATION_REASONS

        internal fun sha256File(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            val buf = ByteArray(64 * 1024)
            file.inputStream().use { input ->
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    digest.update(buf, 0, n)
                }
            }
            return digest.digest().joinToString("") { "%02x".format(it) }
        }

        private fun parseErrorReason(body: String?): String {
            if (body.isNullOrBlank()) return "unauthorized"
            return runCatching {
                val json = JSONObject(body)
                json.optString("error").ifEmpty { json.optString("reason").ifEmpty { "unauthorized" } }
            }.getOrDefault("unauthorized")
        }

        private fun parseHttpDateEpochSeconds(value: String): Long? =
            runCatching { ZonedDateTime.parse(value, DateTimeFormatter.RFC_1123_DATE_TIME).toEpochSecond() }
                .getOrNull()

        private fun JSONObject.optStringOrNull(key: String): String? =
            if (!has(key) || isNull(key)) null else optString(key).takeIf(String::isNotBlank)

        private fun JSONObject.optLongOrNull(key: String): Long? =
            if (!has(key) || isNull(key)) null else optLong(key)

        private fun JSONObject.optIntOrNull(key: String): Int? =
            if (!has(key) || isNull(key)) null else optInt(key)

        internal fun parseBuildStatus(json: JSONObject): RemoteBuildStatusResponse {
            val buildObj = json.optJSONObject("build")
            val build = buildObj?.let { b ->
                val hqObj = b.optJSONObject("heavyQueue")
                val heavyQueue = hqObj?.let { hq ->
                    val runningArr = hq.optJSONArray("running")
                    val running = buildList {
                        if (runningArr != null) {
                            for (i in 0 until runningArr.length()) {
                                val r = runningArr.optJSONObject(i) ?: continue
                                add(
                                    RemoteHeavyQueueJob(
                                        kind = r.optString("kind"),
                                        label = r.optString("label"),
                                        minutes = r.optInt("minutes", 0),
                                    ),
                                )
                            }
                        }
                    }
                    RemoteHeavyQueueStatus(
                        state = hq.optString("state", "waiting"),
                        label = hq.optString("label"),
                        since = hq.optLong("since", 0L),
                        waitingForMemory = hq.optBoolean("waitingForMemory", false),
                        aheadCount = hq.optInt("aheadCount", 0),
                        running = running,
                    )
                }
                val jobsArr = b.optJSONArray("jobs")
                val jobs = buildList {
                    if (jobsArr != null) {
                        for (i in 0 until jobsArr.length()) {
                            val j = jobsArr.optJSONObject(i) ?: continue
                            val variant = j.optString("variant")
                            val action = j.optString("action")
                            if (variant.isBlank() || action.isBlank()) continue
                            add(
                                RemoteBuildJob(
                                    variant = variant,
                                    action = action,
                                    status = j.optString("status", "queued"),
                                    versionCode = j.optIntOrNull("versionCode"),
                                    reason = j.optStringOrNull("reason"),
                                    summary = j.optStringOrNull("summary"),
                                    startedAt = j.optLongOrNull("startedAt"),
                                    finishedAt = j.optLongOrNull("finishedAt"),
                                    deliveryState = j.optStringOrNull("deliveryState"),
                                ),
                            )
                        }
                    }
                }
                val logArr = b.optJSONArray("logTail")
                val logTail = buildList {
                    if (logArr != null) {
                        for (i in 0 until logArr.length()) {
                            val line = logArr.optString(i)
                            if (line.isNotBlank()) add(line)
                        }
                    }
                }
                val errObj = b.optJSONObject("error")
                val error = errObj?.let { err ->
                    val msg = err.optString("message")
                    if (msg.isBlank()) null
                    else RemoteBuildError(stage = err.optString("stage"), message = msg)
                }
                val sourceSha = b.optString("sourceSha")
                val shortSha = b.optString("shortSha").ifBlank { sourceSha.take(10) }
                RemoteAndroidBuild(
                    state = b.optString("state", "building"),
                    sourceSha = sourceSha,
                    shortSha = shortSha,
                    commitSubject = b.optStringOrNull("commitSubject"),
                    attempt = b.optInt("attempt", 1).coerceAtLeast(1),
                    stage = b.optString("stage", "building"),
                    stageStartedAt = b.optLongOrNull("stageStartedAt"),
                    startedAt = b.optLong("startedAt", System.currentTimeMillis()),
                    updatedAt = b.optLong("updatedAt", System.currentTimeMillis()),
                    activeVariant = b.optStringOrNull("activeVariant"),
                    currentTask = b.optStringOrNull("currentTask"),
                    heavyQueue = heavyQueue,
                    jobs = jobs,
                    logUpdatedAt = b.optLongOrNull("logUpdatedAt"),
                    logTail = logTail,
                    error = error,
                )
            }
            return RemoteBuildStatusResponse(
                environmentId = json.optString("environmentId"),
                pendingCount = json.optInt("pendingCount", 0),
                configured = json.optBoolean("configured", false),
                watcherRunning = json.optBoolean("watcherRunning", false),
                lastCompletedShortSha = json.optStringOrNull("lastCompletedShortSha"),
                build = build,
            )
        }
    }
}
