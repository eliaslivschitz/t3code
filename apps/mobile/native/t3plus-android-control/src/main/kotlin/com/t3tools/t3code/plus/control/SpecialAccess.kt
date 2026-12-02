package com.t3tools.t3code.plus.control

import android.app.AlarmManager
import android.app.AppOpsManager
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.os.PowerManager
import android.provider.Settings

object SpecialAccess {
    class Item(
        val name: String,
        val title: String,
        val why: String,
        val granted: (Context) -> Boolean,
        val restrictedOnSideload: Boolean = false,
        val intents: (Context) -> List<Intent>,
    )

    fun appInfoIntent(packageName: String): Intent =
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null))

    fun all(sdk: Int): List<Item> = listOfNotNull(
        if (sdk >= 30) page("allFiles", "All files access", "Read and write files across device storage.",
            Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION) { Environment.isExternalStorageManager() } else null,
        page("writeSettings", "Modify system settings", "Lets T3Code+ change settings such as brightness.",
            Settings.ACTION_MANAGE_WRITE_SETTINGS) { Settings.System.canWrite(it) },
        page("usageAccess", "Usage access", "Lets T3Code+ see which apps are in use.", Settings.ACTION_USAGE_ACCESS_SETTINGS, withPackage = false) {
            it.getSystemService(AppOpsManager::class.java)
                .unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, it.applicationInfo.uid, it.packageName) == AppOpsManager.MODE_ALLOWED
        },
        Item("notificationAccess", "Notification access", "Lets T3Code+ read active notifications.", { c ->
            c.getSystemService(NotificationManager::class.java).isNotificationListenerAccessGranted(ComponentName(c, BbNotificationListener::class.java))
        }, restrictedOnSideload = true) { c ->
            listOfNotNull(
                if (sdk >= 30) Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS)
                    .putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME, ComponentName(c, BbNotificationListener::class.java).flattenToString())
                else null,
                Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS),
            )
        },
        page("batteryUnrestricted", "Ignore battery optimisation", "Keeps T3Code+ connections responsive in the background.",
            Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS) { it.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(it.packageName) },
        page("installApps", "Install unknown apps", "Lets T3Code+ install updates or packages.",
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES) { it.packageManager.canRequestPackageInstalls() },
        if (sdk >= 31) page("exactAlarms", "Alarms and reminders", "Lets T3Code+ schedule exact reminders.",
            Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM) { it.getSystemService(AlarmManager::class.java).canScheduleExactAlarms() } else null,
        Item("accessibility", "Accessibility service", "Lets T3Code+ inspect UI trees, perform gestures, and record recent actions.", { c ->
            BbAccessibilityService.isEnabled(c)
        }, restrictedOnSideload = true) { _ -> listOf(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) },
    )

    private fun page(name: String, title: String, why: String, action: String, withPackage: Boolean = true, granted: (Context) -> Boolean) =
        Item(name, title, why, granted) { c ->
            listOfNotNull(if (withPackage) Intent(action, Uri.fromParts("package", c.packageName, null)) else null, Intent(action))
        }
}
