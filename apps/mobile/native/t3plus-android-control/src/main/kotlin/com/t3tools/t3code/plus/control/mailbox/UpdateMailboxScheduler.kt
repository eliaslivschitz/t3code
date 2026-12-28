package com.t3tools.t3code.plus.control.mailbox

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.workDataOf
import com.t3tools.t3code.plus.control.batterySaverOn
import java.util.concurrent.TimeUnit

object UpdateMailboxScheduler {
    const val PERIODIC_WORK_NAME = "t3plus_update_mailbox_periodic"
    const val DRAIN_WORK_NAME = "t3plus_update_mailbox_drain"
    private const val PERIODIC_INTERVAL_MINUTES = 15L
    private const val BACKOFF_DELAY_SECONDS = 30L

    private fun connectedConstraints(): Constraints =
        Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

    fun ensurePeriodicScheduled(context: Context) {
        val appCtx = context.applicationContext
        if (!MailboxEnrollmentStore.isEnabled(appCtx) ||
            MailboxEnrollmentStore.listEnrollments(appCtx).isEmpty()
        ) {
            return
        }
        val request = PeriodicWorkRequestBuilder<UpdateMailboxWorker>(
            PERIODIC_INTERVAL_MINUTES,
            TimeUnit.MINUTES,
        )
            .setConstraints(connectedConstraints())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, BACKOFF_DELAY_SECONDS, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(appCtx).enqueueUniquePeriodicWork(
            PERIODIC_WORK_NAME,
            ExistingPeriodicWorkPolicy.KEEP,
            request,
        )
    }

    /**
     * Enqueues an immediate drain without being swallowed by a prior backoff-delayed job:
     * - If a drain is currently RUNNING, uses APPEND_OR_REPLACE so a follow-up drain runs right after
     *   and observes any jobs queued after the running worker listed pending jobs.
     * - Otherwise (including ENQUEUED in exponential backoff), uses REPLACE to cancel backoff and run now.
     */
    fun enqueueImmediateDrain(context: Context, manual: Boolean = false) {
        if (!manual && context.batterySaverOn()) return
        val appCtx = context.applicationContext
        if (!MailboxEnrollmentStore.isEnabled(appCtx) ||
            MailboxEnrollmentStore.listEnrollments(appCtx).isEmpty()
        ) {
            return
        }
        val wm = WorkManager.getInstance(appCtx)
        val isRunning = runCatching {
            wm.getWorkInfosForUniqueWork(DRAIN_WORK_NAME)
                .get(1, TimeUnit.SECONDS)
                .any { it.state == WorkInfo.State.RUNNING }
        }.getOrDefault(false)
        val policy = if (isRunning) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.REPLACE
        val request = OneTimeWorkRequestBuilder<UpdateMailboxWorker>()
            .setInputData(workDataOf(UpdateMailboxWorker.MANUAL to manual))
            .setConstraints(connectedConstraints())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, BACKOFF_DELAY_SECONDS, TimeUnit.SECONDS)
            .build()
        wm.enqueueUniqueWork(DRAIN_WORK_NAME, policy, request)
    }

    fun cancelAll(context: Context) {
        val wm = WorkManager.getInstance(context.applicationContext)
        wm.cancelUniqueWork(PERIODIC_WORK_NAME)
        wm.cancelUniqueWork(DRAIN_WORK_NAME)
    }

    fun periodicWorkState(context: Context): String = runCatching {
        val infos = WorkManager.getInstance(context.applicationContext)
            .getWorkInfosForUniqueWork(PERIODIC_WORK_NAME)
            .get(2, TimeUnit.SECONDS)
        infos.firstOrNull()?.state?.name?.lowercase() ?: "not_scheduled"
    }.getOrDefault("unavailable")

    fun drainWorkState(context: Context): String = runCatching {
        val infos = WorkManager.getInstance(context.applicationContext)
            .getWorkInfosForUniqueWork(DRAIN_WORK_NAME)
            .get(2, TimeUnit.SECONDS)
        val active = infos.firstOrNull { it.state == WorkInfo.State.RUNNING || it.state == WorkInfo.State.ENQUEUED }
        (active ?: infos.firstOrNull())?.state?.name?.lowercase() ?: "idle"
    }.getOrDefault("unavailable")
}
