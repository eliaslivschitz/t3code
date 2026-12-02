package com.t3tools.t3code.plus.control

import android.content.Context
import org.json.JSONException
import org.json.JSONObject
import java.util.UUID

object WebAppLaunches {
    private const val PREFS = "bbplus_webapp_launches"
    const val MAX_RECORDS = 24

    data class Launch(
        val appId: String,
        val page: String?,
        val title: String?,
        val themeColor: String?,
        val fullScreen: Boolean,
        val splitOpen: Boolean,
        val keepAwake: Boolean,
        val companion: Boolean,
        val previewMode: Boolean,
    ) {
        fun toJson(atMs: Long): JSONObject = JSONObject()
            .put("appId", appId)
            .put("page", page ?: JSONObject.NULL)
            .put("title", title ?: JSONObject.NULL)
            .put("themeColor", themeColor ?: JSONObject.NULL)
            .put("fullScreen", fullScreen)
            .put("splitOpen", splitOpen)
            .put("keepAwake", keepAwake)
            .put("companion", companion)
            .put("previewMode", previewMode)
            .put("atMs", atMs)

        companion object {
            fun fromJson(json: JSONObject): Launch? {
                val appId = json.optString("appId").takeIf(LocalPages::isValidId) ?: return null
                fun text(key: String) = if (json.isNull(key)) null else json.optString(key).ifEmpty { null }
                return Launch(
                    appId = appId,
                    page = text("page"),
                    title = text("title"),
                    themeColor = text("themeColor"),
                    fullScreen = json.optBoolean("fullScreen"),
                    splitOpen = json.optBoolean("splitOpen"),
                    keepAwake = json.optBoolean("keepAwake"),
                    companion = json.optBoolean("companion"),
                    previewMode = json.optBoolean("previewMode"),
                )
            }
        }
    }

    fun record(context: Context, launch: Launch): String {
        val nonce = UUID.randomUUID().toString()
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val kept = keepNewest(prefs.all.mapNotNull { (key, value) -> (value as? String)?.let { key to it } }.toMap(), MAX_RECORDS - 1)
        prefs.edit()
            .clear()
            .apply { kept.forEach { (key, value) -> putString(key, value) } }
            .putString(nonce, launch.toJson(System.currentTimeMillis()).toString())
            .apply()
        return nonce
    }

    fun find(context: Context, nonce: String?): Launch? {
        if (nonce.isNullOrEmpty()) return null
        val raw = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(nonce, null) ?: return null
        return parse(raw)
    }

    fun parse(raw: String): Launch? = try {
        Launch.fromJson(JSONObject(raw))
    } catch (e: JSONException) {
        BbLog.w("WebAppLaunches", "Dropping an unreadable launch record", e)
        null
    }

    fun keepNewest(records: Map<String, String>, limit: Int): Map<String, String> =
        records.entries
            .sortedByDescending { (_, raw) -> runCatching { JSONObject(raw).optLong("atMs") }.getOrDefault(0L) }
            .take(limit.coerceAtLeast(0))
            .associate { it.key to it.value }
}
