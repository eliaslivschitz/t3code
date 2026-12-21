package com.t3tools.t3code.plus.control.mailbox

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URI
import java.util.UUID

data class MailboxEnrollment(
    val environmentId: String,
    val baseUrl: String,
    val clientId: String,
    val enrollmentId: String,
    val mailboxToken: String,
    val expiresAt: String,
    val authRevoked: Boolean = false,
)

data class StagedPendingApk(
    val environmentId: String,
    val jobId: String,
    val target: String,
    val stagedFileName: String,
    val packageName: String,
    val versionName: String?,
    val versionCode: Long,
    val sha256: String,
    val notificationsDisabled: Boolean,
)

data class PendingOtaUpdate(
    val target: String,
    val jobId: String,
    val sha256: String,
    val importedAtMs: Long,
    val importedPid: Int,
)

data class PendingMailboxReceipt(
    val environmentId: String,
    val jobId: String,
    val receiptId: String,
    val status: String,
    val retryable: Boolean?,
    val detailJson: String?,
)

data class MailboxTelemetry(
    val lastAttemptAtMs: Long? = null,
    val lastSuccessAtMs: Long? = null,
    val lastHttpStatus: Int? = null,
    val lastError: String? = null,
    val lastJobId: String? = null,
    val lastOutcome: String? = null,
)

internal data class MailboxStoreState(
    val enabled: Boolean = true,
    val enrollments: Map<String, MailboxEnrollment> = emptyMap(),
    val stagedApks: Map<String, StagedPendingApk> = emptyMap(),
    val receiptIds: Map<String, String> = emptyMap(),
    val pendingReceipts: Map<String, PendingMailboxReceipt> = emptyMap(),
    val notifiedLiteJobIds: Set<String> = emptySet(),
    val pendingOtas: Map<String, PendingOtaUpdate> = emptyMap(),
)

object MailboxEnrollmentStore {
    private const val DIR_NAME = "update-mailbox"
    private const val STATE_FILE = "state.json"
    private const val TELEMETRY_FILE = "telemetry.json"
    private const val DOWNLOADS_DIR = "downloads"
    private const val MAX_RECEIPT_CACHE = 64
    private const val MAX_NOTIFIED_LITE_JOBS = 32

    private val lock = Any()
    private val telemetryLock = Any()

    fun downloadsDir(context: Context): File =
        File(File(context.applicationContext.noBackupFilesDir, DIR_NAME), DOWNLOADS_DIR).apply {
            mkdirs()
        }

    private fun stateFile(context: Context): File =
        File(File(context.applicationContext.noBackupFilesDir, DIR_NAME), STATE_FILE)

    private fun telemetryFile(context: Context): File =
        File(File(context.applicationContext.noBackupFilesDir, DIR_NAME), TELEMETRY_FILE)

    fun isEnabled(context: Context): Boolean = synchronized(lock) { loadLocked(context).enabled }

    fun setEnabled(context: Context, enabled: Boolean) {
        synchronized(lock) {
            val current = loadLocked(context)
            saveLocked(context, current.copy(enabled = enabled))
        }
    }

    fun listEnrollments(context: Context): List<MailboxEnrollment> =
        synchronized(lock) { loadLocked(context).enrollments.values.toList() }

    fun getEnrollment(context: Context, environmentId: String): MailboxEnrollment? =
        synchronized(lock) { loadLocked(context).enrollments[environmentId] }

    fun saveEnrollment(context: Context, enrollment: MailboxEnrollment) {
        validateBaseUrl(enrollment.baseUrl)
        synchronized(lock) {
            val current = loadLocked(context)
            val next = current.enrollments.toMutableMap()
            next[enrollment.environmentId] = enrollment.copy(
                baseUrl = enrollment.baseUrl.trimEnd('/'),
                authRevoked = false,
            )
            saveLocked(context, current.copy(enrollments = next))
        }
    }

    /**
     * Saves a new enrollment or extends an existing one in place when [mailboxToken] is omitted
     * (server kept the existing token stable to avoid racing in-flight background workers).
     */
    fun saveOrExtendEnrollment(
        context: Context,
        environmentId: String,
        baseUrl: String,
        clientId: String,
        enrollmentId: String,
        mailboxToken: String?,
        expiresAt: String,
    ) {
        validateBaseUrl(baseUrl)
        synchronized(lock) {
            val current = loadLocked(context)
            val existing = current.enrollments[environmentId]
            val resolvedToken = when {
                !mailboxToken.isNullOrBlank() -> mailboxToken
                existing != null && existing.enrollmentId == enrollmentId && existing.mailboxToken.isNotBlank() ->
                    existing.mailboxToken
                else -> throw IllegalArgumentException("Missing mailboxToken for new enrollment $enrollmentId")
            }
            val next = current.enrollments.toMutableMap()
            next[environmentId] = MailboxEnrollment(
                environmentId = environmentId,
                baseUrl = baseUrl.trimEnd('/'),
                clientId = clientId,
                enrollmentId = enrollmentId,
                mailboxToken = resolvedToken,
                expiresAt = expiresAt,
                authRevoked = false,
            )
            saveLocked(context, current.copy(enrollments = next))
        }
    }

    /**
     * Compare-and-set revocation: only marks the enrollment revoked if its stored token still
     * matches [expectedToken]. Prevents a racing 401 from an older token from killing a freshly
     * rotated enrollment saved concurrently on WS reconnect.
     */
    fun markAuthRevoked(context: Context, environmentId: String, expectedToken: String): Boolean =
        synchronized(lock) {
            val current = loadLocked(context)
            val existing = current.enrollments[environmentId] ?: return false
            if (existing.mailboxToken != expectedToken) return false
            val next = current.enrollments.toMutableMap()
            next[environmentId] = existing.copy(authRevoked = true)
            saveLocked(context, current.copy(enrollments = next))
            true
        }

    fun removeEnrollment(context: Context, environmentId: String) {
        synchronized(lock) {
            val current = loadLocked(context)
            val nextEnrollments = current.enrollments.toMutableMap()
            nextEnrollments.remove(environmentId)
            val nextPending = current.pendingReceipts.filterValues { it.environmentId != environmentId }
            saveLocked(
                context,
                current.copy(enrollments = nextEnrollments, pendingReceipts = nextPending),
            )
        }
        MailboxKeyStore.deleteKey(environmentId)
    }

    fun clearAllEnrollments(context: Context): List<MailboxEnrollment> {
        val removed = synchronized(lock) {
            val current = loadLocked(context)
            val existing = current.enrollments.values.toList()
            saveLocked(
                context,
                current.copy(
                    enrollments = emptyMap(),
                    receiptIds = emptyMap(),
                    pendingReceipts = emptyMap(),
                    notifiedLiteJobIds = emptySet(),
                ),
            )
            existing
        }
        for (enrollment in removed) {
            MailboxKeyStore.deleteKey(enrollment.environmentId)
        }
        downloadsDir(context).listFiles()?.forEach { it.delete() }
        return removed
    }

    fun getOrCreateReceiptId(context: Context, jobId: String, stage: String): String {
        val key = "$jobId:$stage"
        return synchronized(lock) {
            val current = loadLocked(context)
            current.receiptIds[key]?.let { return it }
            val created = UUID.randomUUID().toString()
            val next = LinkedHashMap(current.receiptIds)
            next[key] = created
            while (next.size > MAX_RECEIPT_CACHE) {
                val oldest = next.keys.firstOrNull() ?: break
                next.remove(oldest)
            }
            saveLocked(context, current.copy(receiptIds = next))
            created
        }
    }

    fun savePendingReceipt(context: Context, receipt: PendingMailboxReceipt) {
        synchronized(lock) {
            val current = loadLocked(context)
            val next = LinkedHashMap(current.pendingReceipts)
            next[receipt.jobId] = receipt
            while (next.size > MAX_RECEIPT_CACHE) {
                val oldest = next.keys.firstOrNull() ?: break
                next.remove(oldest)
            }
            saveLocked(context, current.copy(pendingReceipts = next))
        }
    }

    fun listPendingReceipts(context: Context, environmentId: String): List<PendingMailboxReceipt> =
        synchronized(lock) {
            loadLocked(context).pendingReceipts.values.filter { it.environmentId == environmentId }
        }

    fun hasPendingReceipt(context: Context, jobId: String): Boolean =
        synchronized(lock) { loadLocked(context).pendingReceipts.containsKey(jobId) }

    fun removePendingReceipt(context: Context, jobId: String) {
        synchronized(lock) {
            val current = loadLocked(context)
            if (!current.pendingReceipts.containsKey(jobId)) return
            val next = LinkedHashMap(current.pendingReceipts)
            next.remove(jobId)
            saveLocked(context, current.copy(pendingReceipts = next))
        }
    }

    fun hasNotifiedLiteJob(context: Context, jobId: String): Boolean =
        synchronized(lock) { jobId in loadLocked(context).notifiedLiteJobIds }

    fun markNotifiedLiteJob(context: Context, jobId: String) {
        synchronized(lock) {
            val current = loadLocked(context)
            if (jobId in current.notifiedLiteJobIds) return
            val next = LinkedHashSet(current.notifiedLiteJobIds)
            next.add(jobId)
            while (next.size > MAX_NOTIFIED_LITE_JOBS) {
                val oldest = next.firstOrNull() ?: break
                next.remove(oldest)
            }
            saveLocked(context, current.copy(notifiedLiteJobIds = next))
        }
    }

    fun saveStagedApk(context: Context, staged: StagedPendingApk) {
        synchronized(lock) {
            val current = loadLocked(context)
            val next = current.stagedApks.toMutableMap()
            next[staged.target] = staged
            saveLocked(context, current.copy(stagedApks = next))
        }
    }

    fun clearStagedApk(context: Context, target: String, expectedFileName: String? = null) {
        synchronized(lock) {
            val current = loadLocked(context)
            val existing = current.stagedApks[target] ?: return
            if (expectedFileName != null && existing.stagedFileName != expectedFileName) return
            val next = current.stagedApks.toMutableMap()
            next.remove(target)
            saveLocked(context, current.copy(stagedApks = next))
        }
    }

    fun listStagedApks(context: Context): List<StagedPendingApk> =
        synchronized(lock) { loadLocked(context).stagedApks.values.toList() }

    fun getStagedApk(context: Context, target: String): StagedPendingApk? =
        synchronized(lock) { loadLocked(context).stagedApks[target] }

    fun savePendingOta(context: Context, ota: PendingOtaUpdate) {
        synchronized(lock) {
            val current = loadLocked(context)
            saveLocked(context, current.copy(pendingOtas = current.pendingOtas + (ota.target to ota)))
        }
    }

    fun clearPendingOta(context: Context, target: String) {
        synchronized(lock) {
            val current = loadLocked(context)
            if (target !in current.pendingOtas) return
            saveLocked(context, current.copy(pendingOtas = current.pendingOtas - target))
        }
    }

    fun listPendingOtas(context: Context): List<PendingOtaUpdate> =
        synchronized(lock) { loadLocked(context).pendingOtas.values.toList() }

    fun updateTelemetry(context: Context, transform: (MailboxTelemetry) -> MailboxTelemetry) {
        synchronized(telemetryLock) {
            val current = loadTelemetryLocked(context)
            saveTelemetryLocked(context, transform(current))
        }
    }

    fun getTelemetry(context: Context): MailboxTelemetry =
        synchronized(telemetryLock) { loadTelemetryLocked(context) }

    internal fun validateBaseUrl(raw: String) {
        val uri = URI(raw)
        val scheme = uri.scheme?.lowercase()
        val host = uri.host?.lowercase()
        require(!host.isNullOrBlank()) { "Mailbox baseUrl is missing host" }
        val isLoopback = host == "127.0.0.1" || host == "localhost" || host == "10.0.2.2"
        require(scheme == "https" || (scheme == "http" && isLoopback)) {
            "Mailbox baseUrl must use https:// (got $raw)"
        }
    }

    private fun loadLocked(context: Context): MailboxStoreState {
        val file = stateFile(context)
        if (!file.isFile) return MailboxStoreState()
        return runCatching {
            val root = JSONObject(file.readText(Charsets.UTF_8))
            val enabled = root.optBoolean("enabled", true)
            val enrollments = mutableMapOf<String, MailboxEnrollment>()
            val arr = root.optJSONArray("enrollments") ?: JSONArray()
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val envId = obj.optString("environmentId")
                val baseUrl = obj.optString("baseUrl")
                val clientId = obj.optString("clientId")
                val enrollmentId = obj.optString("enrollmentId")
                val token = obj.optString("mailboxToken")
                val expiresAt = obj.optString("expiresAt")
                if (envId.isEmpty() || baseUrl.isEmpty() || token.isEmpty()) continue
                enrollments[envId] = MailboxEnrollment(
                    environmentId = envId,
                    baseUrl = baseUrl,
                    clientId = clientId,
                    enrollmentId = enrollmentId,
                    mailboxToken = token,
                    expiresAt = expiresAt,
                    authRevoked = obj.optBoolean("authRevoked", false),
                )
            }
            val stagedApks = mutableMapOf<String, StagedPendingApk>()
            val stagedArr = root.optJSONArray("stagedApks") ?: JSONArray()
            for (i in 0 until stagedArr.length()) {
                val obj = stagedArr.optJSONObject(i) ?: continue
                val target = obj.optString("target")
                val fileName = obj.optString("stagedFileName")
                if (target.isEmpty() || fileName.isEmpty()) continue
                stagedApks[target] = StagedPendingApk(
                    environmentId = obj.optString("environmentId"),
                    jobId = obj.optString("jobId"),
                    target = target,
                    stagedFileName = fileName,
                    packageName = obj.optString("packageName"),
                    versionName = obj.optString("versionName").ifEmpty { null },
                    versionCode = obj.optLong("versionCode", 0L),
                    sha256 = obj.optString("sha256"),
                    notificationsDisabled = obj.optBoolean("notificationsDisabled", false),
                )
            }
            val receiptIds = LinkedHashMap<String, String>()
            val receiptsObj = root.optJSONObject("receiptIds")
            if (receiptsObj != null) {
                val keys = receiptsObj.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    val v = receiptsObj.optString(k)
                    if (v.isNotEmpty()) receiptIds[k] = v
                }
            }
            val pendingReceipts = LinkedHashMap<String, PendingMailboxReceipt>()
            val pendingArr = root.optJSONArray("pendingReceipts") ?: JSONArray()
            for (i in 0 until pendingArr.length()) {
                val obj = pendingArr.optJSONObject(i) ?: continue
                val envId = obj.optString("environmentId")
                val jobId = obj.optString("jobId")
                val receiptId = obj.optString("receiptId")
                val status = obj.optString("status")
                if (envId.isEmpty() || jobId.isEmpty() || receiptId.isEmpty() || status.isEmpty()) continue
                pendingReceipts[jobId] = PendingMailboxReceipt(
                    environmentId = envId,
                    jobId = jobId,
                    receiptId = receiptId,
                    status = status,
                    retryable = if (obj.has("retryable") && !obj.isNull("retryable")) obj.optBoolean("retryable") else null,
                    detailJson = if (obj.has("detailJson") && !obj.isNull("detailJson")) obj.optString("detailJson") else null,
                )
            }
            val notifiedLiteJobIds = LinkedHashSet<String>()
            val liteArr = root.optJSONArray("notifiedLiteJobIds") ?: JSONArray()
            for (i in 0 until liteArr.length()) {
                val id = liteArr.optString(i)
                if (id.isNotEmpty()) notifiedLiteJobIds.add(id)
            }
            val pendingOtas = LinkedHashMap<String, PendingOtaUpdate>()
            val otaArr = root.optJSONArray("pendingOtas") ?: JSONArray()
            for (i in 0 until otaArr.length()) {
                val obj = otaArr.optJSONObject(i) ?: continue
                val target = obj.optString("target")
                if (target.isEmpty()) continue
                pendingOtas[target] = PendingOtaUpdate(
                    target = target,
                    jobId = obj.optString("jobId"),
                    sha256 = obj.optString("sha256"),
                    importedAtMs = obj.optLong("importedAtMs", 0L),
                    importedPid = obj.optInt("importedPid", 0),
                )
            }
            MailboxStoreState(
                enabled = enabled,
                enrollments = enrollments,
                stagedApks = stagedApks,
                receiptIds = receiptIds,
                pendingReceipts = pendingReceipts,
                notifiedLiteJobIds = notifiedLiteJobIds,
                pendingOtas = pendingOtas,
            )
        }.getOrElse { MailboxStoreState() }
    }

    private fun saveLocked(context: Context, state: MailboxStoreState) {
        val file = stateFile(context)
        file.parentFile?.mkdirs()
        val enrollmentsArr = JSONArray()
        for (entry in state.enrollments.values) {
            enrollmentsArr.put(
                JSONObject()
                    .put("environmentId", entry.environmentId)
                    .put("baseUrl", entry.baseUrl)
                    .put("clientId", entry.clientId)
                    .put("enrollmentId", entry.enrollmentId)
                    .put("mailboxToken", entry.mailboxToken)
                    .put("expiresAt", entry.expiresAt)
                    .put("authRevoked", entry.authRevoked),
            )
        }
        val stagedArr = JSONArray()
        for (entry in state.stagedApks.values) {
            stagedArr.put(
                JSONObject()
                    .put("environmentId", entry.environmentId)
                    .put("jobId", entry.jobId)
                    .put("target", entry.target)
                    .put("stagedFileName", entry.stagedFileName)
                    .put("packageName", entry.packageName)
                    .put("versionName", entry.versionName ?: JSONObject.NULL)
                    .put("versionCode", entry.versionCode)
                    .put("sha256", entry.sha256)
                    .put("notificationsDisabled", entry.notificationsDisabled),
            )
        }
        val receiptsObj = JSONObject()
        for ((k, v) in state.receiptIds) {
            receiptsObj.put(k, v)
        }
        val pendingArr = JSONArray()
        for (entry in state.pendingReceipts.values) {
            pendingArr.put(
                JSONObject()
                    .put("environmentId", entry.environmentId)
                    .put("jobId", entry.jobId)
                    .put("receiptId", entry.receiptId)
                    .put("status", entry.status)
                    .put("retryable", entry.retryable ?: JSONObject.NULL)
                    .put("detailJson", entry.detailJson ?: JSONObject.NULL),
            )
        }
        val liteArr = JSONArray()
        for (jobId in state.notifiedLiteJobIds) {
            liteArr.put(jobId)
        }
        val otaArr = JSONArray()
        for (entry in state.pendingOtas.values) {
            otaArr.put(
                JSONObject()
                    .put("target", entry.target)
                    .put("jobId", entry.jobId)
                    .put("sha256", entry.sha256)
                    .put("importedAtMs", entry.importedAtMs)
                    .put("importedPid", entry.importedPid),
            )
        }
        val root = JSONObject()
            .put("enabled", state.enabled)
            .put("enrollments", enrollmentsArr)
            .put("stagedApks", stagedArr)
            .put("receiptIds", receiptsObj)
            .put("pendingReceipts", pendingArr)
            .put("notifiedLiteJobIds", liteArr)
            .put("pendingOtas", otaArr)
        writeAtomic(file, root.toString())
    }

    private fun loadTelemetryLocked(context: Context): MailboxTelemetry {
        val file = telemetryFile(context)
        if (!file.isFile) return MailboxTelemetry()
        return runCatching {
            val tel = JSONObject(file.readText(Charsets.UTF_8))
            MailboxTelemetry(
                lastAttemptAtMs = tel.optLong("lastAttemptAtMs").takeIf { tel.has("lastAttemptAtMs") && !tel.isNull("lastAttemptAtMs") },
                lastSuccessAtMs = tel.optLong("lastSuccessAtMs").takeIf { tel.has("lastSuccessAtMs") && !tel.isNull("lastSuccessAtMs") },
                lastHttpStatus = tel.optInt("lastHttpStatus").takeIf { tel.has("lastHttpStatus") && !tel.isNull("lastHttpStatus") },
                lastError = tel.optString("lastError").takeIf { tel.has("lastError") && !tel.isNull("lastError") && it.isNotEmpty() },
                lastJobId = tel.optString("lastJobId").takeIf { tel.has("lastJobId") && !tel.isNull("lastJobId") && it.isNotEmpty() },
                lastOutcome = tel.optString("lastOutcome").takeIf { tel.has("lastOutcome") && !tel.isNull("lastOutcome") && it.isNotEmpty() },
            )
        }.getOrElse { MailboxTelemetry() }
    }

    private fun saveTelemetryLocked(context: Context, telemetry: MailboxTelemetry) {
        val file = telemetryFile(context)
        file.parentFile?.mkdirs()
        val telObj = JSONObject()
            .put("lastAttemptAtMs", telemetry.lastAttemptAtMs ?: JSONObject.NULL)
            .put("lastSuccessAtMs", telemetry.lastSuccessAtMs ?: JSONObject.NULL)
            .put("lastHttpStatus", telemetry.lastHttpStatus ?: JSONObject.NULL)
            .put("lastError", telemetry.lastError ?: JSONObject.NULL)
            .put("lastJobId", telemetry.lastJobId ?: JSONObject.NULL)
            .put("lastOutcome", telemetry.lastOutcome ?: JSONObject.NULL)
        writeAtomic(file, telObj.toString())
    }

    private fun writeAtomic(file: File, content: String) {
        val tmp = File(file.parentFile, ".${file.name}.${System.nanoTime()}.tmp")
        tmp.writeText(content, Charsets.UTF_8)
        if (!tmp.renameTo(file)) {
            file.writeText(content, Charsets.UTF_8)
            tmp.delete()
        }
    }
}
