package com.t3tools.t3code.plus.control

import android.content.Context
import android.os.PowerManager

internal fun Context.batterySaverOn(): Boolean =
    getSystemService(PowerManager::class.java).isPowerSaveMode

internal object ThreadSyncStore {
    private const val PREFS = "t3plus_thread_sync"
    private const val ENABLED = "enabled"

    fun shouldRun(context: Context): Boolean = isEnabled(context) && !context.batterySaverOn()

    fun isEnabled(context: Context): Boolean =
        context.applicationContext
            .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getBoolean(ENABLED, true)

    fun setEnabled(context: Context, enabled: Boolean) {
        context.applicationContext
            .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(ENABLED, enabled)
            .apply()
    }
}
