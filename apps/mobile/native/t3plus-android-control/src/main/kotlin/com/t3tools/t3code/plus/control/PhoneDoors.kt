package com.t3tools.t3code.plus.control

import android.app.role.RoleManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.PermissionInfo
import android.net.Uri
import android.os.Build
import android.widget.Toast
import com.t3tools.t3code.plus.control.doors.ContentQueryDoor
import com.t3tools.t3code.plus.control.doors.DeviceActionsDoor
import com.t3tools.t3code.plus.control.doors.LocationDoor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

class PhoneDoors(private val context: Context) {
    private val locationDoor = LocationDoor(context)
    private val contentDoor = ContentQueryDoor(context)
    private val actionsDoor = DeviceActionsDoor(context)

    val runtimePermissions: Set<String> get() = runtimePermissions(context)

    fun isGranted(permission: String) = context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private fun appVersion(): String {
        val info = if (Build.VERSION.SDK_INT >= 33) {
            context.packageManager.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(0))
        } else {
            @Suppress("DEPRECATION")
            context.packageManager.getPackageInfo(context.packageName, 0)
        }
        return info.versionName ?: "0.0.0"
    }

    suspend fun phoneState(serverUrl: String?): JSONObject {
        val webAppsCount = withContext(Dispatchers.IO) { LocalPages.listApps(context).size }
        return JSONObject()
            .put("mode", JSONObject.NULL)
            .put("serverUrl", serverUrl ?: JSONObject.NULL)
            .put("enrolled", false)
            .put("state", "client")
            .put("detail", "T3Code+ mobile client")
            .put("deviceModel", Build.MODEL ?: "Android")
            .put("deviceType", DeviceActivity.deviceTypeForWidthDp(context.resources.configuration.smallestScreenWidthDp))
            .put("webAppsCount", webAppsCount)
    }

    suspend fun status(serverUrl: String?): JSONObject {
        val roles = context.getSystemService(RoleManager::class.java)
        val sdk = Build.VERSION.SDK_INT
        val healthGranted = HealthReader(context).grantedPermissions()
        return AndroidBridge.status(
            version = appVersion(),
            roles = AndroidBridge.ROLES.mapValues { (_, r) ->
                AndroidBridge.RoleState(roles.isRoleAvailable(r.androidRole), roles.isRoleHeld(r.androidRole))
            },
            permissions = runtimePermissions.associateWith { perm ->
                if (HealthTypes.isHealth(perm)) perm in healthGranted || isGranted(perm) else isGranted(perm)
            },
            groups = Permissions.runtimeGroups(sdk).mapNotNull { g ->
                g.copy(perms = g.perms.filter(runtimePermissions::contains)).takeIf { it.perms.isNotEmpty() }
            },
            label = context::getString,
            phone = phoneState(serverUrl),
            special = SpecialAccess.all(sdk).associate { it.name to it.granted(context) },
            pages = EntryPages.ENTRIES.associateWith { EntryPages.stored(context, it) },
            fullScreen = false,
            appName = "T3Code+",
        )
    }

    suspend fun query(q: AndroidBridge.Query): String = contentDoor.query(q).fold(
        onSuccess = {
            toast(context.getString(readToast(q.permission)))
            AndroidBridge.ok(q.id, it)
        },
        onFailure = { AndroidBridge.error(q.id, it.message ?: "The read failed") },
    )

    suspend fun location(id: Any?): String = locationDoor.readLocation().fold(
        onSuccess = {
            toast(context.getString(R.string.location_read_toast))
            AndroidBridge.ok(id, it)
        },
        onFailure = { AndroidBridge.error(id, it.message ?: "Could not read location") },
    )

    suspend fun apps(r: AndroidBridge.Apps): String = contentDoor.listApps(r).fold(
        onSuccess = { AndroidBridge.ok(r.id, it) },
        onFailure = { AndroidBridge.error(r.id, it.message ?: "Could not list the apps") },
    )

    fun launch(r: AndroidBridge.Launch): String {
        val intent = PhoneApps.launchIntent(context, r.pkg, r.activity)
            ?: return AndroidBridge.error(r.id, "No app ${r.pkg} on this phone opens from the launcher")
        return try {
            context.startActivity(intent)
            AndroidBridge.ok(r.id, JSONObject().put("launched", true))
        } catch (e: RuntimeException) {
            AndroidBridge.error(r.id, "Android would not open ${r.pkg}: ${e.message}")
        }
    }

    fun open(r: AndroidBridge.Open): String = try {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(r.uri)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        AndroidBridge.ok(r.id, JSONObject().put("opened", true))
    } catch (e: ActivityNotFoundException) {
        AndroidBridge.error(r.id, "No app on this phone opens ${r.uri}")
    } catch (e: RuntimeException) {
        AndroidBridge.error(r.id, "Android would not open ${r.uri}: ${e.message}")
    }

    suspend fun deviceAction(r: AndroidBridge.DeviceAction): String = actionsDoor.execute(r).fold(
        onSuccess = { outcome ->
            outcome.toastMessage?.let(::toast)
            AndroidBridge.ok(r.id, outcome.payload)
        },
        onFailure = { AndroidBridge.error(r.id, it.message ?: "Could not run ${r.action}") },
    )

    private fun toast(text: String) {
        Toast.makeText(context, text, Toast.LENGTH_SHORT).show()
    }

    // Whole sentences per permission: Hebrew cannot splice an English noun into one template.
    private fun readToast(permission: String): Int = when (permission.substringAfterLast('.')) {
        "READ_CONTACTS" -> R.string.contacts_read_toast
        "READ_CALENDAR" -> R.string.calendar_read_toast
        "READ_SMS" -> R.string.messages_read_toast
        "READ_CALL_LOG" -> R.string.call_log_read_toast
        else -> R.string.media_read_toast
    }

    companion object {
        @Volatile
        private var cachedRuntimePermissions: Set<String>? = null

        fun runtimePermissions(context: Context): Set<String> =
            cachedRuntimePermissions ?: readRuntimePermissions(context).also { cachedRuntimePermissions = it }

        private fun readRuntimePermissions(context: Context): Set<String> {
            val pm = context.packageManager
            val pkgInfo = if (Build.VERSION.SDK_INT >= 33) {
                pm.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(PackageManager.GET_PERMISSIONS.toLong()))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS)
            }
            return pkgInfo.requestedPermissions.orEmpty()
                .filter { p -> HealthTypes.isHealth(p) || isDangerous(pm, p) }
                .toSet()
        }

        private fun isDangerous(pm: PackageManager, permission: String): Boolean = try {
            pm.getPermissionInfo(permission, 0).protection == PermissionInfo.PROTECTION_DANGEROUS
        } catch (e: PackageManager.NameNotFoundException) {
            false
        }
    }
}
