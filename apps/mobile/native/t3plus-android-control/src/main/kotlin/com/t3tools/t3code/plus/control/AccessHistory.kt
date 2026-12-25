package com.t3tools.t3code.plus.control

import android.content.Context
import android.content.SharedPreferences
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/**
 * Successful background reads and writes that used a permission, kept on the phone so the
 * owner can see them after the toast is gone. File contents and query rows are never stored.
 */
internal object AccessHistory {
    private const val PREFS = "t3plus_access_history"
    private const val KEY = "entries"
    internal const val MAX = 200
    private val SHARED_PREFIXES = listOf("/sdcard", "/storage/emulated/0", "/storage/self/primary")
    private val lock = Any()

    fun noteSuccess(
        context: Context,
        request: AndroidBridge.Request,
        answer: String,
        caller: ControlConsent.CallerInfo?,
    ) {
        val kind = kindFor(request, answer) ?: return
        record(context, kind, caller)
    }

    fun snapshot(context: Context): String = synchronized(lock) { read(prefs(context)).toString() }

    fun clear(context: Context) {
        synchronized(lock) { prefs(context).edit().remove(KEY).apply() }
    }

    internal fun kindFor(request: AndroidBridge.Request, answer: String): String? {
        val json = runCatching { JSONObject(answer) }.getOrNull() ?: return null
        if (!json.optBoolean("ok")) return null
        val result = json.optJSONObject("result")
        return when (request) {
            is AndroidBridge.Query -> queryKind(request.permission)
            is AndroidBridge.Location -> "location"
            is AndroidBridge.Health ->
                if ((result?.optJSONArray("allowed")?.length() ?: 0) > 0) "health" else null
            is AndroidBridge.Notifications -> "notifications"
            is AndroidBridge.Files -> if (sharedPath(request.params.optString("path"))) "files" else null
            is AndroidBridge.DeviceAction -> when (request.action) {
                "clipboard_read" -> "clipboard"
                "create_calendar_event" -> "calendar_write"
                else -> null
            }
            else -> null
        }
    }

    internal fun queryKind(permission: String): String = when (permission.substringAfterLast('.')) {
        "READ_CONTACTS" -> "contacts"
        "READ_CALENDAR" -> "calendar"
        "READ_SMS" -> "messages"
        "READ_CALL_LOG" -> "call_log"
        else -> "media"
    }

    private fun record(context: Context, kind: String, caller: ControlConsent.CallerInfo?) {
        synchronized(lock) {
            val prefs = prefs(context)
            val previous = read(prefs)
            val entry = JSONObject()
                .put("id", UUID.randomUUID().toString())
                .put("kind", kind)
                .put("atMs", System.currentTimeMillis())
            if (caller?.threadId != null && caller.environmentId != null && !caller.isLocalPage) {
                entry.put("threadId", caller.threadId)
                entry.put("environmentId", caller.environmentId)
            }
            caller?.threadTitle?.let { entry.put("threadTitle", it) }
            caller?.environmentName?.let { entry.put("environmentName", it) }
            if (caller?.isLocalPage == true) entry.put("localPage", true)
            val next = JSONArray().put(entry)
            val keep = minOf(previous.length(), MAX - 1)
            for (i in 0 until keep) next.put(previous.getJSONObject(i))
            prefs.edit().putString(KEY, next.toString()).apply()
        }
    }

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun read(prefs: SharedPreferences): JSONArray {
        val raw = prefs.getString(KEY, null) ?: return JSONArray()
        return runCatching { JSONArray(raw) }.getOrDefault(JSONArray())
    }

    private fun sharedPath(path: String): Boolean =
        SHARED_PREFIXES.any { path == it || path.startsWith("$it/") }
}
