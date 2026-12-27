package com.t3tools.t3code.plus.control.mailbox

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext

internal enum class BuildMonitorAvailability {
    AVAILABLE,
    UNCONFIGURED,
    UNSUPPORTED,
    UNREACHABLE,
}

internal data class BuildMonitorSnapshot(
    val environmentId: String?,
    val configured: Boolean,
    val watcherRunning: Boolean,
    val build: RemoteAndroidBuild?,
    val hasPendingMailboxJobs: Boolean,
    val fetchedAtMs: Long,
    val availability: BuildMonitorAvailability = BuildMonitorAvailability.AVAILABLE,
)

/**
 * Polls enrolled T3 hosts for live Android release build status while UpdatesActivity is open.
 * Never runs in the background and never revokes enrollments on transient errors or older servers.
 */
internal object BuildMonitor {
    private sealed interface HostPollResult {
        val pendingCount: Int

        data class Supported(val response: RemoteBuildStatusResponse) : HostPollResult {
            override val pendingCount: Int get() = response.pendingCount
        }

        data class Unsupported(val environmentId: String, override val pendingCount: Int) : HostPollResult

        data object Unreachable : HostPollResult {
            override val pendingCount: Int get() = 0
        }
    }

    @Volatile
    internal var clientFactory: () -> MailboxClient = { UpdateMailboxExecutor.clientFactory() }

    @Volatile
    private var preferredEnvironmentId: String? = null

    internal fun resetPreferredEnvironment() {
        preferredEnvironmentId = null
    }

    suspend fun poll(context: Context, scanAll: Boolean = false): BuildMonitorSnapshot =
        withContext(Dispatchers.IO) {
            val appCtx = context.applicationContext
            val enrollments = MailboxEnrollmentStore.listEnrollments(appCtx).filterNot { it.authRevoked }
            val now = System.currentTimeMillis()
            if (enrollments.isEmpty()) {
                return@withContext BuildMonitorSnapshot(
                    environmentId = null,
                    configured = false,
                    watcherRunning = false,
                    build = null,
                    hasPendingMailboxJobs = false,
                    fetchedAtMs = now,
                    availability = BuildMonitorAvailability.UNCONFIGURED,
                )
            }

            val client = clientFactory()
            val preferred = preferredEnvironmentId?.let { id ->
                enrollments.firstOrNull { it.environmentId == id }
            }
            var results = if (!scanAll && preferred != null) {
                listOf(fetchOne(appCtx, client, preferred))
            } else {
                fetchAll(appCtx, client, enrollments)
            }

            // If the remembered builder host didn't answer as configured, re-scan all enrollments.
            if (
                !scanAll &&
                preferred != null &&
                results.none { it is HostPollResult.Supported && it.response.configured }
            ) {
                preferredEnvironmentId = null
                val rest = enrollments.filter { it.environmentId != preferred.environmentId }
                if (rest.isNotEmpty()) {
                    results = results + fetchAll(appCtx, client, rest)
                }
            }

            val configuredResponses = results
                .filterIsInstance<HostPollResult.Supported>()
                .map { it.response }
                .filter { it.configured }
            val selected = configuredResponses.maxWithOrNull(
                compareBy<RemoteBuildStatusResponse> { buildPriority(it.build?.state) }
                    .thenBy { it.build?.updatedAt ?: 0L },
            )
            if (selected != null && selected.environmentId.isNotBlank()) {
                preferredEnvironmentId = selected.environmentId
            }

            val availability = when {
                selected != null -> BuildMonitorAvailability.AVAILABLE
                results.any { it is HostPollResult.Unreachable } -> BuildMonitorAvailability.UNREACHABLE
                results.any { it is HostPollResult.Unsupported } -> BuildMonitorAvailability.UNSUPPORTED
                else -> BuildMonitorAvailability.UNCONFIGURED
            }

            BuildMonitorSnapshot(
                environmentId = selected?.environmentId,
                configured = selected != null,
                watcherRunning = selected?.watcherRunning == true,
                build = selected?.build,
                hasPendingMailboxJobs = results.any { it.pendingCount > 0 },
                fetchedAtMs = System.currentTimeMillis(),
                availability = availability,
            )
        }

    private suspend fun fetchAll(
        context: Context,
        client: MailboxClient,
        enrollments: List<MailboxEnrollment>,
    ): List<HostPollResult> = coroutineScope {
        enrollments.map { enrollment ->
            async { fetchOne(context, client, enrollment) }
        }.awaitAll()
    }

    private suspend fun fetchOne(
        context: Context,
        client: MailboxClient,
        enrollment: MailboxEnrollment,
    ): HostPollResult {
        val statusResult = withTokenRetry(context, enrollment) { client.getBuildStatus(it) }
            ?: return HostPollResult.Unreachable
        return when (statusResult) {
            is MailboxHttpResult.Ok -> HostPollResult.Supported(statusResult.value)
            is MailboxHttpResult.NotFound -> {
                // Older servers predate /build-status; only a successful /ping proves pendingCount.
                val pingResult = withTokenRetry(context, enrollment) { client.ping(it) }
                if (pingResult is MailboxHttpResult.Ok) {
                    HostPollResult.Unsupported(enrollment.environmentId, pingResult.value.pendingCount)
                } else {
                    HostPollResult.Unreachable
                }
            }
            is MailboxHttpResult.AuthRevoked,
            is MailboxHttpResult.TransientFailure,
            -> HostPollResult.Unreachable
        }
    }

    private suspend fun <T> withTokenRetry(
        context: Context,
        enrollment: MailboxEnrollment,
        call: suspend (MailboxEnrollment) -> MailboxHttpResult<T>,
    ): MailboxHttpResult<T>? {
        val first = runCatching { call(enrollment) }.getOrNull() ?: return null
        if (first is MailboxHttpResult.AuthRevoked && first.reason == "unknown_token") {
            val fresh = MailboxEnrollmentStore.getEnrollment(context, enrollment.environmentId)
            if (fresh != null && !fresh.authRevoked && fresh.mailboxToken != enrollment.mailboxToken) {
                return runCatching { call(fresh) }.getOrNull() ?: first
            }
        }
        return first
    }

    private fun buildPriority(state: String?): Int = when (state) {
        "building" -> 3
        "delivering" -> 2
        "failed" -> 1
        else -> 0
    }
}
