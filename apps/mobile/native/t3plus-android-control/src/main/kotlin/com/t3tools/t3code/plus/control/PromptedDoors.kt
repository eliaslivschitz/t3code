package com.t3tools.t3code.plus.control

import android.Manifest
import android.app.Activity
import android.app.role.RoleManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings
import android.widget.Toast
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.json.JSONObject

object PromptedDoors {
    private var healthReader: HealthReader? = null

    fun promptActivity(context: Context): Activity? =
        (context as? Activity)?.takeUnless { it.isFinishing || it.isDestroyed }
            ?: BbBridgeCoordinator.reactActivity()?.takeUnless { it.isFinishing || it.isDestroyed }

    suspend fun requestRole(context: Context, r: AndroidBridge.RequestRole): String {
        val activity = promptActivity(context) ?: return AndroidBridge.error(r.id, "Open T3Code+ to change device roles")
        val held = awaitRole(activity, r.role) ?: return AndroidBridge.error(r.id, ActivityPrompts.Kind.Role.busy)
        return AndroidBridge.ok(r.id, JSONObject().put("role", r.role).put("held", held))
    }

    suspend fun awaitRole(activity: Activity, role: String): Boolean? {
        val spec = AndroidBridge.ROLES[role] ?: return false
        val outcome = ActivityPrompts.startForResult(activity, ActivityPrompts.Kind.Role, listOf(RoleRequestActivity.intent(activity, spec)))
        if (outcome == ActivityPrompts.Outcome.Busy) return null
        return activity.getSystemService(RoleManager::class.java).isRoleHeld(spec.androidRole)
    }

    suspend fun requestPermissions(context: Context, doors: PhoneDoors, r: AndroidBridge.RequestPermissions): String {
        val activity = promptActivity(context) ?: return AndroidBridge.error(r.id, "Open T3Code+ to grant permissions")
        val health = health(context)
        if (r.permissions.all(HealthTypes::isHealth) && health.unavailable() == null) {
            val granted = health.ask(activity, r.permissions.toSet())
            return AndroidBridge.ok(r.id, JSONObject().put("granted", grantMap(r.permissions) { it in granted }))
        }
        return when (ActivityPrompts.requestPermissions(activity, ActivityPrompts.Kind.Permissions, r.permissions.toTypedArray())) {
            ActivityPrompts.Outcome.Busy -> AndroidBridge.error(r.id, ActivityPrompts.Kind.Permissions.busy)
            ActivityPrompts.Outcome.Cancelled -> AndroidBridge.error(r.id, "cancelled")
            else -> AndroidBridge.ok(r.id, JSONObject().put("granted", grantMap(r.permissions, doors::isGranted)))
        }
    }

    suspend fun location(context: Context, doors: PhoneDoors, r: AndroidBridge.Location): String {
        val wanted = listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        return withPermissions(
            context = context,
            kind = ActivityPrompts.Kind.Location,
            id = r.id,
            ask = wanted,
            satisfied = { wanted.any(doors::isGranted) },
            noActivity = "Location is not allowed for T3Code+: open T3Code+ to grant it",
            denied = "The person did not allow location for T3Code+",
        ) { doors.location(r.id) }
    }

    suspend fun query(context: Context, doors: PhoneDoors, r: AndroidBridge.Query): String {
        // The same check as at the read, so that Android does not ask for a read that will not happen.
        AgentReads.refusal(context, r.permission)?.let { return AndroidBridge.error(r.id, it) }
        val what = AndroidBridge.what(r.permission)
        return withPermissions(
            context = context,
            kind = ActivityPrompts.Kind.Query,
            id = r.id,
            ask = listOf(r.permission),
            satisfied = { doors.isGranted(r.permission) },
            noActivity = "${what.replaceFirstChar(Char::uppercase)} permission is not granted for T3Code+",
            denied = "The person did not allow $what for T3Code+",
        ) { doors.query(r) }
    }

    suspend fun health(context: Context, r: AndroidBridge.Health): String {
        val reader = health(context)
        reader.unavailable()?.let { return AndroidBridge.error(r.id, it) }
        val wanted = r.types.map(HealthTypes.PERMISSIONS::getValue).toSet()
        val granted = reader.ask(promptActivity(context), wanted)
        val result = reader.read(r.types, r.days, granted)
        if (result.getJSONArray("allowed").length() > 0) {
            Toast.makeText(context.applicationContext, R.string.health_read_toast, Toast.LENGTH_SHORT).show()
        }
        return AndroidBridge.ok(r.id, result)
    }

    suspend fun special(context: Context, r: AndroidBridge.RequestSpecial): String {
        val item = SpecialAccess.all(Build.VERSION.SDK_INT).first { it.name == r.name }
        return withSettings(
            context = context,
            kind = ActivityPrompts.Kind.Special,
            item = item,
            id = r.id,
            noActivity = "Open T3Code+ to grant ${item.title}",
            notOpened = "This phone has no Settings page for ${item.title}",
        ) { granted -> AndroidBridge.ok(r.id, JSONObject().put("name", item.name).put("granted", granted)) }
    }

    suspend fun notifications(context: Context, r: AndroidBridge.Notifications): String {
        val item = SpecialAccess.all(Build.VERSION.SDK_INT).firstOrNull { it.name == "notificationAccess" }
            ?: return notificationList(context, r)
        return withSettings(
            context = context,
            kind = ActivityPrompts.Kind.NotificationAccess,
            item = item,
            id = r.id,
            noActivity = "Notification access is not enabled for T3Code+",
            notOpened = "Could not open Notification access settings",
        ) { granted ->
            if (granted) notificationList(context, r) else AndroidBridge.error(r.id, "Notification access was not enabled for T3Code+")
        }
    }

    suspend fun deviceAction(context: Context, doors: PhoneDoors, r: AndroidBridge.DeviceAction): String {
        if (r.action == "set_brightness" && !Settings.System.canWrite(context.applicationContext)) {
            val item = SpecialAccess.all(Build.VERSION.SDK_INT).firstOrNull { it.name == "writeSettings" }
                ?: return AndroidBridge.error(r.id, "Modify system settings (writeSettings) is required")
            return withSettings(
                context = context,
                kind = ActivityPrompts.Kind.WriteSettings,
                item = item,
                id = r.id,
                noActivity = "Modify system settings (writeSettings) is required",
                notOpened = "Could not open Modify system settings page",
            ) { granted ->
                if (granted) doors.deviceAction(r) else AndroidBridge.error(r.id, "Modify system settings permission was not granted for T3Code+")
            }
        }
        val required = requiredPermissions(r)
        return withPermissions(
            context = context,
            kind = ActivityPrompts.Kind.DeviceActionPermissions,
            id = r.id,
            ask = required,
            satisfied = { required.all(doors::isGranted) },
            noActivity = "Required permission for ${r.action} (${required.joinToString()}) is not granted",
            denied = "Required permission for ${r.action} (${required.joinToString()}) was not granted for T3Code+",
        ) { doors.deviceAction(r) }
    }

    fun requiredPermissions(r: AndroidBridge.DeviceAction): List<String> = when (r.action) {
        "create_calendar_event" -> listOf(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR)
        "call" -> if (r.params.optBoolean("direct", false)) listOf(Manifest.permission.CALL_PHONE) else emptyList()
        else -> emptyList()
    }

    private suspend fun withPermissions(
        context: Context,
        kind: ActivityPrompts.Kind,
        id: Any?,
        ask: List<String>,
        satisfied: () -> Boolean,
        noActivity: String,
        denied: String,
        then: suspend () -> String,
    ): String {
        if (satisfied()) return then()
        val activity = promptActivity(context) ?: return AndroidBridge.error(id, noActivity)
        return when (ActivityPrompts.requestPermissions(activity, kind, ask.toTypedArray())) {
            ActivityPrompts.Outcome.Busy -> AndroidBridge.error(id, kind.busy)
            ActivityPrompts.Outcome.Cancelled -> AndroidBridge.error(id, "cancelled")
            else -> if (satisfied()) then() else AndroidBridge.error(id, denied)
        }
    }

    private suspend fun withSettings(
        context: Context,
        kind: ActivityPrompts.Kind,
        item: SpecialAccess.Item,
        id: Any?,
        noActivity: String,
        notOpened: String,
        then: suspend (Boolean) -> String,
    ): String {
        if (item.granted(context.applicationContext)) return then(true)
        val activity = promptActivity(context) ?: return AndroidBridge.error(id, noActivity)
        return when (ActivityPrompts.startForResult(activity, kind, item.intents(activity) + Intent(Settings.ACTION_SETTINGS))) {
            ActivityPrompts.Outcome.Busy -> AndroidBridge.error(id, kind.busy)
            ActivityPrompts.Outcome.NotOpened -> AndroidBridge.error(id, notOpened)
            ActivityPrompts.Outcome.Cancelled -> AndroidBridge.error(id, "cancelled")
            ActivityPrompts.Outcome.Returned -> then(item.granted(activity))
        }
    }

    private suspend fun notificationList(context: Context, r: AndroidBridge.Notifications): String {
        if (!BbNotificationListener.isConnected()) delay(250L)
        val connected = BbNotificationListener.isConnected()
        val items = withContext(Dispatchers.Default) { BbNotificationListener.snapshot(context.applicationContext, r.limit) }
        return AndroidBridge.ok(
            r.id,
            JSONObject().put("granted", true).put("connected", connected).put("notifications", items),
        )
    }

    private fun grantMap(permissions: List<String>, granted: (String) -> Boolean): JSONObject =
        JSONObject().also { o -> permissions.forEach { o.put(it, granted(it)) } }

    private fun health(context: Context): HealthReader =
        healthReader ?: HealthReader(context.applicationContext).also { healthReader = it }
}
