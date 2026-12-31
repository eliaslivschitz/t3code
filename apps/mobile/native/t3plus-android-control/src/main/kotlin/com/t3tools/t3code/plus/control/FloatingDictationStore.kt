package com.t3tools.t3code.plus.control

import android.content.Context

internal object FloatingDictationStore {
    private const val PREFS = "t3plus_floating_dictation"
    private const val ENABLED = "enabled"
    private const val THREAD_BUTTON = "thread_button"

    fun isEnabled(context: Context): Boolean =
        context.applicationContext
            .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getBoolean(ENABLED, false)

    fun setEnabled(context: Context, enabled: Boolean) {
        context.applicationContext
            .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(ENABLED, enabled)
            .apply()
    }

    /** The button of a thread dictation in other apps. On by default: the user started that dictation. */
    fun hasThreadButton(context: Context): Boolean =
        context.applicationContext
            .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getBoolean(THREAD_BUTTON, true)

    fun setThreadButton(context: Context, enabled: Boolean) {
        context.applicationContext
            .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(THREAD_BUTTON, enabled)
            .apply()
    }

    fun loadPosition(context: Context, displayKey: String): Pair<Int, Int>? {
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val xKey = "pos_x_$displayKey"
        val yKey = "pos_y_$displayKey"
        if (!prefs.contains(xKey) || !prefs.contains(yKey)) return null
        return prefs.getInt(xKey, 0) to prefs.getInt(yKey, 0)
    }

    fun savePosition(context: Context, displayKey: String, x: Int, y: Int) {
        context.applicationContext
            .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putInt("pos_x_$displayKey", x)
            .putInt("pos_y_$displayKey", y)
            .apply()
    }
}
