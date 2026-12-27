package com.t3tools.t3code.plus.control.mailbox

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext

internal data class BuildMonitorSnapshot(
    val environmentId: String?,
    val configured: Boolean,
    val watcherRunning: Boolean,
    val build: RemoteAndroidBuild?,
    val hasPendingMailboxJobs: Boolean,
    val fetchedAtMs: Long,
)

/**
 * Polls enrolled T3 hosts for live Android release build status while UpdatesActivity is open.
 * Never runs in the background and never revokes enrollments on transient errors or older servers.
 */
internal object BuildMonitor {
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
                )
            }

            val client = clientFactory()
            val preferred = preferredEnvironmentId?.let { id ->
                enrollments.firstOrNull { it.environmentId == id }
            }
            var responses = if (!scanAll && preferred != null) {
                listOfNotNull(fetchOne(appCtx, client, preferred))
            } else {
                fetchAll(appCtx, client, enrollments)
            }

            // If the remembered builder host didn't answer as configured, re-scan all enrollments.
            if (!scanAll && preferred != null && responses.none { it.configured }) {
                preferredEnvironmentId = null
                val rest = enrollments.filter { it.environmentId != preferred.environmentId }
                if (rest.isNotEmpty()) {
                    responses = responses + fetchAll(appCtx, client, rest)
                }
            }

            val configuredResponses = responses.filter { it.configured }
            val selected = configuredResponses.maxWithOrNull(
                compareBy<RemoteBuildStatusResponse> { buildPriority(it.build?.state) }
                    .thenBy { it.build?.updatedAt ?: 0L },
            )
            if (selected != null && selected.environmentId.isNotBlank()) {
                preferredEnvironmentId = selected.environmentId
            }

            BuildMonitorSnapshot(
                environmentId = selected?.environmentId,
                configured = selected != null,
                watcherRunning = selected?.watcherRunning == true,
                build = selected?.build,
                hasPendingMailboxJobs = responses.any { it.pendingCount > 0 },
                fetchedAtMs = System.currentTimeMillis(),
            )
        }

    private suspend fun fetchAll(
        context: Context,
        client: MailboxClient,
        enrollments: List<MailboxEnrollment>,
    ): List<RemoteBuildStatusResponse> = coroutineScope {
        enrollments.map { enrollment ->
            async { fetchOne(context, client, enrollment) }
        }.awaitAll().filterNotNull()
    }

    private suspend fun fetchOne(
        context: Context,
        client: MailboxClient,
        enrollment: MailboxEnrollment,
    ): RemoteBuildStatusResponse? {
        val first = runCatching { client.getBuildStatus(enrollment) }.getOrNull() ?: return null
        val result = if (first is MailboxHttpResult.AuthRevoked && first.reason == "unknown_token") {
            val fresh = MailboxEnrollmentStore.getEnrollment(context, enrollment.environmentId)
            if (fresh != null && !fresh.authRevoked && fresh.mailboxToken != enrollment.mailboxToken) {
                runCatching { client.getBuildStatus(fresh) }.getOrNull() ?: first
            } else {
                first
            }
        } else {
            first
        }
        return (result as? MailboxHttpResult.Ok)?.value
    }

    private fun buildPriority(state: String?): Int = when (state) {
        "building" -> 3
        "delivering" -> 2
        "failed" -> 1
        else -> 0
    }
}
