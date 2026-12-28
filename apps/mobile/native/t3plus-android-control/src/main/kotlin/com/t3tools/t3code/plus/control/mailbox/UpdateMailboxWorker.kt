package com.t3tools.t3code.plus.control.mailbox

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.t3tools.t3code.plus.control.batterySaverOn

class UpdateMailboxWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    companion object {
        const val MANUAL = "manual"
    }

    override suspend fun doWork(): Result {
        if (!inputData.getBoolean(MANUAL, false) && applicationContext.batterySaverOn()) {
            return Result.success()
        }
        val summary = UpdateMailboxExecutor.drainAll(context = applicationContext)
        val output = workDataOf(
            "checkedEnvironments" to summary.checkedEnvironments,
            "processedJobs" to summary.processedJobs,
            "authRevokedEnvironments" to summary.authRevokedEnvironments,
            "transientErrors" to summary.transientErrors,
        )
        return when (summary.outcome) {
            DrainOutcome.SUCCESS -> Result.success(output)
            DrainOutcome.RETRY -> Result.retry()
        }
    }
}
