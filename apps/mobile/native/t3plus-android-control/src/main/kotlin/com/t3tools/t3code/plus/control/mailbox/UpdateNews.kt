package com.t3tools.t3code.plus.control.mailbox

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import com.t3tools.t3code.plus.control.R
import com.t3tools.t3code.plus.control.UpdatesActivity
import com.t3tools.updates.UpdateStart
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.zip.ZipFile

/** Plus owns both installs. Keep the latest details for each app, but announce a build only once. */
internal object UpdateNews {
    private const val CHANNEL = "plus-apk-updates"
    private const val TAG = "t3-updates"
    private val targets = listOf("plus", "lite")

    fun preferences(context: Context) = context.getSharedPreferences("t3plus-update-news", Context.MODE_PRIVATE)

    fun latest(context: Context, target: String): JSONObject? =
        preferences(context).getString("latest-$target", null)?.let { JSONObject(it) }

    fun runningLite(context: Context): String? = preferences(context).getString("running-lite", null)

    fun liteStarted(context: Context, id: String) {
        preferences(context).edit().putString("running-lite", id).apply()
    }

    fun changed(key: String?) = key == "running-lite" || key?.startsWith("latest-") == true

    @Synchronized
    fun apk(
        context: Context, lite: Boolean, version: String?, code: Long, file: File, digest: String, direct: Boolean = false,
    ): Boolean {
        val target = if (lite) "lite" else "plus"
        val item = latest(context, target)?.takeIf { it.optLong("code") == code } ?: JSONObject()
        return record(context, target, item.put("file", file.name).put("direct", direct)
            .put("version", version).put("code", code)
            .put("size", file.length()).put("digest", digest), true)
    }

    // Existing servers send the APK summary and reason as a second bridge notification.
    @Synchronized
    fun details(context: Context, target: String, message: JSONObject) {
        val item = latest(context, target) ?: return
        if (!item.has("file")) return
        val code = Regex("""\bvc(\d+)\b""").find(message.optString("title"))?.groupValues?.get(1)?.toLongOrNull()
        if (code != null && code != item.optLong("code")) return
        val body = message.optString("text").take(4000)
        val summary = body.substringBefore("Why an APK:").trim()
        item.put("changes", JSONArray(summary.split("\n", "; ").filter(String::isNotBlank)))
            .put("reason", body.substringAfter("Why an APK:", "").trim())
        preferences(context).edit().putString("latest-$target", item.toString()).apply()
    }

    fun ota(context: Context, target: String, archive: File, digest: String, status: String): Boolean {
        val manifest = runCatching {
            ZipFile(archive).use { zip ->
                val entry = requireNotNull(zip.getEntry("manifest.json"))
                require(entry.size in 1L..2L * 1024 * 1024)
                zip.getInputStream(entry).bufferedReader().use {
                    JSONObject(it.readText())
                }
            }
        }.getOrNull()
        val extra = manifest?.optJSONObject("extra")
        val list = extra?.optJSONArray("t3Changes")
        val changes = list?.let {
            (0 until it.length()).mapNotNull { index -> it.optJSONObject(index) }
                .filter { entry -> !entry.isNull("s") }
        }.orEmpty()
        val prefs = preferences(context)
        val told = targets.flatMap { prefs.getStringSet(it, null).orEmpty() }.toSet()
        val news = if (changes.isEmpty()) status != "already-imported" else changes.any { it.optString("c") !in told }
        val item = JSONObject().put("digest", digest).put("size", archive.length())
            .put("updateId", manifest?.optString("id"))
            .put("version", extra?.optJSONObject("expoClient")?.optString("version"))
            .put("changes", JSONArray(changes.take(80).map { it.optString("s").take(500) }))
        val posted = record(context, target, item, news)
        if (list != null) prefs.edit().putStringSet(target, changes.map { it.optString("c") }.toSet()).apply()
        return posted
    }

    @Synchronized
    private fun record(context: Context, target: String, item: JSONObject, announce: Boolean): Boolean {
        val prefs = preferences(context)
        val version = item.optString("version")
        val key = version.substringAfter('+', "").ifEmpty { item.getString("digest") }
        val duplicate = targets.any { prefs.getString("announced-$it", null) == key }
        val previous = latest(context, target)
        val received = previous?.takeIf { it.optString("digest") == item.getString("digest") }?.optLong("received")
        item.put("received", received ?: System.currentTimeMillis())
        prefs.edit().putString("latest-$target", item.toString()).apply()
        if (duplicate) prefs.edit().putString("announced-$target", key).apply()
        if (!announce || duplicate) return duplicate
        val manager = context.getSystemService(NotificationManager::class.java)
        val activity = UpdateStart.foreground.get()?.takeUnless { it.isFinishing || it.isDestroyed }
        val delivered = if (activity != null) {
            manager.cancel(TAG, 0)
            activity.runOnUiThread { UpdatesActivity.showNotice(activity) }
            true
        } else {
            post(context, manager)
        }
        if (delivered) prefs.edit().putString("announced-$target", key).apply()
        return delivered
    }

    fun opened(context: Context) = context.getSystemService(NotificationManager::class.java).cancel(TAG, 0)

    private fun post(context: Context, manager: NotificationManager): Boolean {
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.plus_update_channel), NotificationManager.IMPORTANCE_DEFAULT),
        )
        if (!manager.areNotificationsEnabled() ||
            manager.getNotificationChannel(CHANNEL).importance == NotificationManager.IMPORTANCE_NONE
        ) return false
        val open = PendingIntent.getActivity(context, 11, Intent(context, UpdatesActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        manager.notify(TAG, 0, NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle(context.getString(R.string.update_available))
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setContentIntent(open)
            .build())
        return true
    }
}
