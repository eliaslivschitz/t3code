package com.t3tools.t3code.plus.control.mailbox

import android.app.ActivityManager
import android.app.NotificationManager
import android.app.usage.UsageStatsManager
import android.content.Context
import android.os.Build
import android.os.PowerManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

object UpdateMailboxSelfTest {
    private const val UPDATE_CHANNEL = "plus-apk-updates"

    fun buildStatusJson(context: Context): JSONObject {
        val appCtx = context.applicationContext
        UpdateMailboxExecutor.reconcileStagedApks(appCtx)
        UpdateMailboxExecutor.reconcilePendingOtas(appCtx)
        val enabled = MailboxEnrollmentStore.isEnabled(appCtx)
        val enrollments = MailboxEnrollmentStore.listEnrollments(appCtx)
        val stagedApks = MailboxEnrollmentStore.listStagedApks(appCtx)
        val telemetry = MailboxEnrollmentStore.getTelemetry(appCtx)

        val notifications = appCtx.getSystemService(NotificationManager::class.java)
        val notificationsEnabled = notifications?.areNotificationsEnabled() == true
        val channelImportance = notifications?.getNotificationChannel(UPDATE_CHANNEL)?.importance
        val updateChannelAllowed = notificationsEnabled &&
            (channelImportance == null || channelImportance != NotificationManager.IMPORTANCE_NONE)

        val power = appCtx.getSystemService(PowerManager::class.java)
        val ignoringBatteryOptimizations = power?.isIgnoringBatteryOptimizations(appCtx.packageName) == true

        val activityManager = appCtx.getSystemService(ActivityManager::class.java)
        val backgroundRestricted = activityManager?.isBackgroundRestricted == true

        val standbyBucket = readStandbyBucket(appCtx)
        val canRequestPackageInstalls = runCatching {
            appCtx.packageManager.canRequestPackageInstalls()
        }.getOrDefault(false)

        val enrollmentArr = JSONArray()
        for (e in enrollments) {
            // Never expose mailboxToken or private key material.
            enrollmentArr.put(
                JSONObject()
                    .put("environmentId", e.environmentId)
                    .put("clientId", e.clientId)
                    .put("enrollmentId", e.enrollmentId)
                    .put("baseUrl", e.baseUrl)
                    .put("expiresAt", e.expiresAt)
                    .put("authRevoked", e.authRevoked),
            )
        }

        val stagedArr = JSONArray()
        for (s in stagedApks) {
            stagedArr.put(
                JSONObject()
                    .put("jobId", s.jobId)
                    .put("target", s.target)
                    .put("packageName", s.packageName)
                    .put("versionName", s.versionName ?: JSONObject.NULL)
                    .put("versionCode", s.versionCode)
                    .put("notificationsDisabled", s.notificationsDisabled),
            )
        }

        val otaArr = JSONArray()
        for (o in MailboxEnrollmentStore.listPendingOtas(appCtx)) {
            otaArr.put(
                JSONObject()
                    .put("target", o.target)
                    .put("jobId", o.jobId)
                    .put("sha256", o.sha256)
                    .put("importedAtMs", o.importedAtMs),
            )
        }

        return JSONObject()
            .put("enabled", enabled)
            .put("enrolledCount", enrollments.size)
            .put("enrollments", enrollmentArr)
            .put("stagedApks", stagedArr)
            .put("pendingOtas", otaArr)
            .put("periodicWorkState", UpdateMailboxScheduler.periodicWorkState(appCtx))
            .put("drainWorkState", UpdateMailboxScheduler.drainWorkState(appCtx))
            .put("notificationsEnabled", notificationsEnabled)
            .put("updateChannelAllowed", updateChannelAllowed)
            .put("ignoringBatteryOptimizations", ignoringBatteryOptimizations)
            .put("backgroundRestricted", backgroundRestricted)
            .put("appStandbyBucket", standbyBucket.first)
            .put("appStandbyBucketLabel", standbyBucket.second)
            .put("canRequestPackageInstalls", canRequestPackageInstalls)
            .put(
                "lastSync",
                JSONObject()
                    .put("lastAttemptAtMs", telemetry.lastAttemptAtMs ?: JSONObject.NULL)
                    .put("lastSuccessAtMs", telemetry.lastSuccessAtMs ?: JSONObject.NULL)
                    .put("lastHttpStatus", telemetry.lastHttpStatus ?: JSONObject.NULL)
                    .put("lastError", telemetry.lastError ?: JSONObject.NULL)
                    .put("lastJobId", telemetry.lastJobId ?: JSONObject.NULL)
                    .put("lastOutcome", telemetry.lastOutcome ?: JSONObject.NULL),
            )
    }

    suspend fun run(
        context: Context,
        environmentId: String? = null,
        client: MailboxClient = UpdateMailboxExecutor.clientFactory(),
    ): JSONObject = withContext(Dispatchers.IO) {
        val appCtx = context.applicationContext
        val status = buildStatusJson(appCtx)
        val enrollments = MailboxEnrollmentStore.listEnrollments(appCtx)
        val target = if (!environmentId.isNullOrBlank()) {
            enrollments.firstOrNull { it.environmentId == environmentId }
        } else {
            enrollments.firstOrNull { !it.authRevoked } ?: enrollments.firstOrNull()
        }
        if (target == null) {
            return@withContext status
                .put("selfTestOk", false)
                .put("nativePingOk", false)
                .put("selfTestError", "No enrolled T3 environment for background updates.")
        }

        val pingResult = client.ping(target)
        val pingJson = JSONObject()
            .put("environmentId", target.environmentId)
            .put("baseUrl", target.baseUrl)
            .put("clientId", target.clientId)
        val nativePingOk = when (pingResult) {
            is MailboxHttpResult.Ok -> {
                pingJson
                    .put("ok", true)
                    .put("httpStatus", pingResult.httpStatus)
                    .put("pendingCount", pingResult.value.pendingCount)
                true
            }
            is MailboxHttpResult.AuthRevoked -> {
                MailboxEnrollmentStore.markAuthRevoked(appCtx, target.environmentId, target.mailboxToken)
                pingJson
                    .put("ok", false)
                    .put("httpStatus", pingResult.httpStatus)
                    .put("error", "auth_revoked:${pingResult.reason}")
                false
            }
            is MailboxHttpResult.NotFound -> {
                pingJson
                    .put("ok", false)
                    .put("httpStatus", pingResult.httpStatus)
                    .put("error", "mailbox_endpoint_not_found")
                false
            }
            is MailboxHttpResult.TransientFailure -> {
                pingJson
                    .put("ok", false)
                    .put("httpStatus", pingResult.httpStatus ?: JSONObject.NULL)
                    .put("error", pingResult.message)
                false
            }
        }

        var drainEnqueued = false
        if (nativePingOk && MailboxEnrollmentStore.isEnabled(appCtx)) {
            UpdateMailboxScheduler.ensurePeriodicScheduled(appCtx)
            UpdateMailboxScheduler.enqueueImmediateDrain(appCtx)
            drainEnqueued = true
        }

        status
            .put("selfTestOk", nativePingOk)
            .put("nativePingOk", nativePingOk)
            .put("nativePing", pingJson)
            .put("drainEnqueued", drainEnqueued)
            .put("periodicWorkState", UpdateMailboxScheduler.periodicWorkState(appCtx))
            .put("drainWorkState", UpdateMailboxScheduler.drainWorkState(appCtx))
    }

    private fun readStandbyBucket(context: Context): Pair<Int, String> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return -1 to "unsupported"
        val usm = context.getSystemService(UsageStatsManager::class.java) ?: return -1 to "unknown"
        val bucket = runCatching { usm.appStandbyBucket }.getOrDefault(-1)
        val label = when (bucket) {
            UsageStatsManager.STANDBY_BUCKET_ACTIVE -> "active"
            UsageStatsManager.STANDBY_BUCKET_WORKING_SET -> "working_set"
            UsageStatsManager.STANDBY_BUCKET_FREQUENT -> "frequent"
            UsageStatsManager.STANDBY_BUCKET_RARE -> "rare"
            45 -> "restricted" // UsageStatsManager.STANDBY_BUCKET_RESTRICTED (API 30+)
            else -> "unknown"
        }
        return bucket to label
    }
}
