package com.t3tools.t3code.plus.control

import android.app.Notification
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONArray
import org.json.JSONObject
import java.lang.ref.WeakReference

class BbNotificationListener : NotificationListenerService() {
    override fun onListenerConnected() {
        super.onListenerConnected()
        instance = WeakReference(this)
    }

    override fun onListenerDisconnected() {
        super.onListenerDisconnected()
        if (instance?.get() === this) {
            instance = null
        }
    }

    override fun onDestroy() {
        if (instance?.get() === this) {
            instance = null
        }
        super.onDestroy()
    }

    companion object {
        @Volatile
        private var instance: WeakReference<BbNotificationListener>? = null

        fun isConnected(): Boolean = instance?.get() != null

        fun snapshot(context: Context, limit: Int): JSONArray {
            val service = instance?.get() ?: return JSONArray()
            val bounded = limit.coerceIn(1, 50)
            val list: Array<StatusBarNotification> = runCatching {
                service.activeNotifications
            }.getOrNull() ?: return JSONArray()

            val pm = context.packageManager
            val sorted = list.sortedByDescending { it.postTime }
            val result = JSONArray()
            for (sbn in sorted) {
                if (result.length() >= bounded) break
                val notification = sbn.notification ?: continue
                val extras = notification.extras
                val isGroupSummary = (notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0
                val title = extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim()?.take(500).orEmpty()
                val text = (extras?.getCharSequence(Notification.EXTRA_BIG_TEXT)
                    ?: extras?.getCharSequence(Notification.EXTRA_TEXT))
                    ?.toString()?.trim()?.take(500).orEmpty()
                val subText = extras?.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString()?.trim()?.take(500).orEmpty()
                if (isGroupSummary && title.isEmpty() && text.isEmpty()) continue

                val pkg = sbn.packageName.orEmpty()
                val appLabel = resolveAppLabel(pm, pkg)

                result.put(JSONObject().apply {
                    put("key", sbn.key)
                    put("package", pkg)
                    put("appLabel", appLabel)
                    put("title", title)
                    put("text", text)
                    put("subText", subText)
                    put("postTime", sbn.postTime)
                    put("ongoing", sbn.isOngoing)
                    if (notification.category != null) put("category", notification.category)
                })
            }
            return result
        }

        private fun resolveAppLabel(pm: PackageManager, pkg: String): String {
            if (pkg.isEmpty()) return ""
            return runCatching {
                val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    pm.getApplicationInfo(pkg, PackageManager.ApplicationInfoFlags.of(0))
                } else {
                    @Suppress("DEPRECATION")
                    pm.getApplicationInfo(pkg, 0)
                }
                pm.getApplicationLabel(info)?.toString()?.take(120) ?: pkg
            }.getOrDefault(pkg)
        }
    }
}
