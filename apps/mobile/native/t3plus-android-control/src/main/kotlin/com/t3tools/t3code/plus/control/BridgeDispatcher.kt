package com.t3tools.t3code.plus.control

import android.content.Context
import android.content.Intent
import android.os.Build
import com.t3tools.t3code.plus.control.doors.FilesDoor
import com.t3tools.t3code.plus.control.doors.InstallDoor
import com.t3tools.t3code.plus.control.doors.IntentDoor
import com.t3tools.t3code.plus.control.doors.NotifyDoor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException

object BridgeDispatcher {
    private const val TAG = "BridgeDispatcher"

    val scope = CoroutineScope(
        SupervisorJob() + Dispatchers.Main.immediate + CoroutineExceptionHandler { _, error ->
            BbLog.w(TAG, "Unhandled bridge coroutine failure", error)
        },
    )

    /**
     * [fromAgent] marks the remote agent channel. Screen-driving requests wait for [ControlConsent]
     * from every path; a page may only open apps and links right after the owner touched it.
     */
    fun handle(context: Context, message: String, fromAgent: Boolean = false, reply: (String) -> Unit) {
        scope.launch {
            val appCtx = context.applicationContext
            val request = try {
                val permissions = withContext(Dispatchers.IO) { PhoneDoors.runtimePermissions(appCtx) }
                AndroidBridge.parse(message, permissions, Build.VERSION.SDK_INT, BbBridgeCoordinator.getActiveServerUrl(appCtx))
            } catch (e: AndroidBridge.BadRequest) {
                reply(AndroidBridge.error(e.id, e.message.orEmpty()))
                return@launch
            }
            val answer = try {
                val ownerGesture = !fromAgent && ownerMayOpen(request) && ControlConsent.ownerJustTouched()
                val refusal = if (ownerGesture) null else controlDescription(appCtx, request)?.let { ControlConsent.require(it) }
                val live = (context as? android.app.Activity)?.takeIf { it.isFinishing || it.isDestroyed }?.let { appCtx } ?: context
                refusal?.let { AndroidBridge.error(request.id, it) } ?: route(live, appCtx, request)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                failure(request.id, e)
            }
            reply(answer)
        }
    }

    private fun ownerMayOpen(r: AndroidBridge.Request) =
        r is AndroidBridge.Launch || r is AndroidBridge.Open || r is AndroidBridge.OpenHost || r is AndroidBridge.DeviceAction

    fun failure(id: Any?, e: Throwable): String = when (e) {
        is FilesDoor.Failure, is HealthReader.Busy, is JSONException -> AndroidBridge.error(id, e.message.orEmpty())
        is SecurityException -> AndroidBridge.error(id, "Android refused: ${e.message}")
        is IOException -> AndroidBridge.error(id, e.message ?: e.javaClass.simpleName)
        else -> {
            BbLog.w(TAG, "Unexpected bridge failure", e)
            AndroidBridge.error(id, e.message ?: e.javaClass.simpleName)
        }
    }

    /** What the person is asked to approve, or null when the request does not drive the screen. */
    private fun controlDescription(appCtx: Context, r: AndroidBridge.Request): String? = when (r) {
        is AndroidBridge.Launch -> appCtx.getString(R.string.control_what_launch, appLabel(appCtx, r.pkg))
        is AndroidBridge.Open -> appCtx.getString(R.string.control_what_open, r.uri.take(80))
        is AndroidBridge.OpenHost -> appCtx.getString(R.string.control_what_t3_screen)
        is AndroidBridge.StartIntent -> r.params.optString("package").ifEmpty { null }
            ?.let { appCtx.getString(R.string.control_what_launch, appLabel(appCtx, it)) }
            ?: appCtx.getString(R.string.control_what_intent)
        is AndroidBridge.DeviceAction -> when {
            r.action == "call" -> appCtx.getString(R.string.control_what_call, r.params.optString("number"))
            r.action in setOf("set_alarm", "set_timer") && !r.params.optBoolean("skipUi", true) -> appCtx.getString(R.string.control_what_clock)
            else -> null
        }
        is AndroidBridge.ScreenAction -> if (r.action == "ui_tree") null else appCtx.getString(R.string.control_what_screen)
        else -> null
    }

    private fun appLabel(appCtx: Context, pkg: String): String = runCatching {
        val pm = appCtx.packageManager
        pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
    }.getOrDefault(pkg)

    private suspend fun route(context: Context, appCtx: Context, r: AndroidBridge.Request): String {
        val serverUrl = BbBridgeCoordinator.getActiveServerUrl(appCtx)
        val doors = PhoneDoors(appCtx)
        return when (r) {
            is AndroidBridge.Status -> AndroidBridge.ok(r.id, doors.status(serverUrl))
            is AndroidBridge.RequestRole -> PromptedDoors.requestRole(context, r)
            is AndroidBridge.RequestPermissions -> PromptedDoors.requestPermissions(context, doors, r)
            is AndroidBridge.Location -> PromptedDoors.location(context, doors, r)
            is AndroidBridge.Query -> PromptedDoors.query(context, doors, r)
            is AndroidBridge.Open -> doors.open(r)
            is AndroidBridge.Health -> PromptedDoors.health(context, r)
            is AndroidBridge.RequestSpecial -> PromptedDoors.special(context, r)
            is AndroidBridge.Notifications -> PromptedDoors.notifications(context, r)
            is AndroidBridge.DeviceAction -> PromptedDoors.deviceAction(context, doors, r)
            is AndroidBridge.SetPage -> WebAppBridge.setPage(context, r)
            is AndroidBridge.Show -> WebAppBridge.show(context, r)
            is AndroidBridge.Apps -> doors.apps(r)
            is AndroidBridge.Launch -> doors.launch(r)
            is AndroidBridge.Activity -> AndroidBridge.ok(r.id, DeviceActivity.snapshot(appCtx, BbBridgeCoordinator.foreground))
            is AndroidBridge.OpenHost -> openHost(context, r)
            is AndroidBridge.ListPages -> WebAppBridge.listPages(context, r)
            is AndroidBridge.WritePage -> WebAppBridge.writePage(context, r)
            is AndroidBridge.DeletePage -> WebAppBridge.deletePage(context, r)
            is AndroidBridge.SaveWebApp -> WebAppBridge.saveWebApp(context, r)
            is AndroidBridge.OpenWebApp -> WebAppBridge.openWebApp(context, r)
            is AndroidBridge.PinWebApp -> WebAppBridge.pinWebApp(context, r)
            is AndroidBridge.Preview -> WebAppBridge.preview(context, r, serverUrl)
            is AndroidBridge.ScreenAction -> {
                val a11y = BbAccessibilityService.instance
                    ?: return AndroidBridge.error(r.id, "Accessibility service is not enabled for T3Code+: ask with requestSpecial accessibility")
                AndroidBridge.ok(r.id, a11y.performScreenAction(r.action, r.params))
            }
            is AndroidBridge.UserActions -> AndroidBridge.ok(
                r.id,
                JSONObject()
                    .put("enabled", BbAccessibilityService.isEnabled(appCtx))
                    .put("actions", BbAccessibilityService.recentActions(r.limit)),
            )
            is AndroidBridge.Files -> AndroidBridge.ok(r.id, FilesDoor(appCtx).handle(r.action, r.params, serverUrl))
            is AndroidBridge.Notify -> AndroidBridge.ok(r.id, NotifyDoor(appCtx).handle(r.action, r.params))
            is AndroidBridge.InstallApk -> AndroidBridge.ok(r.id, InstallDoor(appCtx).handle(r.params, serverUrl))
            is AndroidBridge.StartIntent -> AndroidBridge.ok(r.id, IntentDoor(appCtx).handle(r.params))
            is AndroidBridge.Events -> AndroidBridge.ok(r.id, NativeEvents.since(r.since))
        }
    }

    private fun openHost(context: Context, r: AndroidBridge.OpenHost): String {
        val target = when (r.screen) {
            "roles" -> RolesActivity::class.java
            "permissions" -> PermissionsActivity::class.java
            "webapps" -> WebAppsActivity::class.java
            else -> AppsActivity::class.java
        }
        WebAppBridge.startActivity(context, Intent(context.applicationContext, target))
        return AndroidBridge.ok(r.id, JSONObject().put("opened", r.screen))
    }
}
