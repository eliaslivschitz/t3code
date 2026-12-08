package com.t3tools.t3code.plus.control.mailbox

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import androidx.work.workDataOf

class UpdateMailboxWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        // Determine foreground state live at execution time rather than trusting stale inputData.
        val summary = UpdateMailboxExecutor.drainAll(context = applicationContext)
        val output = workDataOf(
            "checkedEnvironments" to summary.checkedEnvironments,
            "processedJobs" to summary.processedJobs,
            "deferredLiteOtaJobs" to summary.deferredLiteOtaJobs,
            "authRevokedEnvironments" to summary.authRevokedEnvironments,
            "transientErrors" to summary.transientErrors,
        )
        return when (summary.outcome) {
            DrainOutcome.SUCCESS -> Result.success(output)
            DrainOutcome.RETRY -> Result.retry()
        }
    }
}
