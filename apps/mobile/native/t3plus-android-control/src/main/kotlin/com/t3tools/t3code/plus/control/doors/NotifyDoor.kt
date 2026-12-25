package com.t3tools.t3code.plus.control.doors

import android.Manifest
import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationCompat
import com.t3tools.t3code.plus.control.R
import androidx.core.app.NotificationManagerCompat
import com.t3tools.t3code.plus.control.BbBridgeCoordinator
import com.t3tools.t3code.plus.control.BbLog
import com.t3tools.t3code.plus.control.EntryPages
import com.t3tools.t3code.plus.control.NativeEvents
import com.t3tools.t3code.plus.control.mailbox.UpdateNews
import org.json.JSONObject

class NotifyDoor(private val context: Context) {
    fun handle(action: String, p: JSONObject): JSONObject {
        val manager = NotificationManagerCompat.from(context)
        return when (action) {
            "post" -> {
                val id = p.requiredString("id").take(MAX_ID)
                if (id == "release-apk-plus" || id == "release-apk-lite") {
                    UpdateNews.details(context, id.removePrefix("release-apk-"), p)
                    return JSONObject().put("posted", true).put("id", id)
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                ) {
                    throw FilesDoor.Failure("T3Code+ may not post notifications: ask with requestPermissions android.permission.POST_NOTIFICATIONS")
                }
                val title = p.requiredString("title").take(MAX_TEXT)
                val channel = p.optString("channel", "default").takeIf { it in CHANNELS } ?: "default"
                ensureChannels()
                val page = p.optString("page").ifEmpty { null }?.let { raw ->
                    runCatching { EntryPages.parse(raw, null) }.getOrNull() as? EntryPages.BbPath
                        ?: throw FilesDoor.Failure("page must be t3:/<path>")
                }
                val builder = NotificationCompat.Builder(context, channelId(channel))
                    .setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentTitle(title)
                    .setOngoing(p.optBoolean("ongoing", false))
                    .setAutoCancel(!p.optBoolean("ongoing", false))
                    .setContentIntent(pending(id, "tap", page?.path))
                p.optString("text").ifEmpty { null }?.take(MAX_TEXT)?.let { text ->
                    builder.setContentText(text).setStyle(NotificationCompat.BigTextStyle().bigText(text))
                }
                p.optJSONObject("progress")?.let { prog ->
                    val max = prog.optInt("max", 100).coerceAtLeast(1)
                    builder.setProgress(max, prog.optInt("value", 0).coerceIn(0, max), false)
                }
                val actions = p.optJSONArray("actions")
                if (actions != null) {
                    for (i in 0 until minOf(actions.length(), 3)) {
                        val a = actions.optJSONObject(i) ?: continue
                        val actionId = a.optString("id").ifEmpty { continue }.take(MAX_ID)
                        if (actionId == "tap") throw FilesDoor.Failure("A button id may not be \"tap\": that id means the notification itself was tapped")
                        val label = a.optString("label").ifEmpty { actionId }.take(40)
                        builder.addAction(0, label, pending(id, actionId, null))
                    }
                }
                manager.notify(tagFor(id), NOTIFICATION_ID, builder.build())
                JSONObject().put("posted", true).put("id", id)
            }
            "cancel" -> {
                val id = p.requiredString("id").take(MAX_ID)
                manager.cancel(tagFor(id), NOTIFICATION_ID)
                JSONObject().put("cancelled", true)
            }
            "cancelAll" -> {
                manager.activeNotifications.filter { isOwnTag(it.tag) }.forEach { manager.cancel(it.tag, it.id) }
                JSONObject().put("cancelled", true)
            }
            else -> throw FilesDoor.Failure("Unknown notify action \"$action\"")
        }
    }

    private fun pending(id: String, action: String, page: String?): PendingIntent {
        val target = if (page != null) NotificationTapActivity::class.java else NotificationActionReceiver::class.java
        val intent = Intent(context, target)
            .setAction("com.t3tools.t3code.plus.control.NOTIFICATION:$id:$action")
            .putExtra(EXTRA_ID, id)
            .putExtra(EXTRA_ACTION, action)
            .apply { if (page != null) putExtra(EXTRA_PAGE, page) }
        if (page != null) {
            return PendingIntent.getActivity(
                context,
                "$id:$action".hashCode(),
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        }
        return PendingIntent.getBroadcast(
            context,
            "$id:$action".hashCode(),
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun ensureChannels() {
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(channelId("default"), context.getString(R.string.notify_channel_default), NotificationManager.IMPORTANCE_DEFAULT))
        nm.createNotificationChannel(NotificationChannel(channelId("alerts"), context.getString(R.string.notify_channel_alerts), NotificationManager.IMPORTANCE_HIGH))
        nm.createNotificationChannel(NotificationChannel(channelId("silent"), context.getString(R.string.notify_channel_silent), NotificationManager.IMPORTANCE_LOW))
    }

    companion object {
        private const val TAG_PREFIX = "bbplus.notify:"
        const val NOTIFICATION_ID = 1
        const val EXTRA_ID = "com.t3tools.t3code.plus.control.extra.NOTIFY_ID"
        const val EXTRA_ACTION = "com.t3tools.t3code.plus.control.extra.NOTIFY_ACTION"
        const val EXTRA_PAGE = "com.t3tools.t3code.plus.control.extra.NOTIFY_PAGE"

        private val CHANNELS = setOf("default", "alerts", "silent")
        private const val MAX_ID = 64
        private const val MAX_TEXT = 4000

        private fun channelId(channel: String) = "bbplus_notify_$channel"

        fun tagFor(id: String): String = TAG_PREFIX + id

        fun isOwnTag(tag: String?): Boolean = tag?.startsWith(TAG_PREFIX) == true
    }
}

private fun recordNotificationEvent(context: Context, intent: Intent): String? {
    val id = intent.getStringExtra(NotifyDoor.EXTRA_ID) ?: return null
    val action = intent.getStringExtra(NotifyDoor.EXTRA_ACTION) ?: "tap"
    NativeEvents.emit("notification", JSONObject().put("id", id).put("action", action))
    if (action != "tap") {
        NotificationManagerCompat.from(context).cancel(NotifyDoor.tagFor(id), NotifyDoor.NOTIFICATION_ID)
    }
    return id
}

class NotificationActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        recordNotificationEvent(context, intent)
    }
}

class NotificationTapActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        recordNotificationEvent(this, intent)
        intent.getStringExtra(NotifyDoor.EXTRA_PAGE)?.let { page ->
            BbBridgeCoordinator.navigateToBb(this, page)
            runCatching {
                startActivity(
                    Intent(Intent.ACTION_MAIN)
                        .setClassName(packageName, "$packageName.MainActivity")
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT),
                )
            }.onFailure { BbLog.w("NotificationTap", "Could not open T3Code+", it) }
        }
        finish()
    }
}
