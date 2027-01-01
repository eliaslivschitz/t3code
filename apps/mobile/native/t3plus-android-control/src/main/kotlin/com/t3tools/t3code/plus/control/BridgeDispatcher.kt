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
            val caller = extractCaller(message, fromAgent)
            var actionId: Long? = null
            var ok = false
            val answer = try {
                val ownerGesture = !fromAgent && ownerMayOpen(request) && ControlConsent.ownerJustTouched()
                val action = if (ownerGesture) null else controlAction(appCtx, request, fromAgent)
                val acquired = when {
                    action == null -> ControlConsent.AcquireResult(null)
                    action.requiresConsent -> ControlConsent.requireAction(action.what, caller)
                    action.pauseable -> ControlConsent.awaitIfPaused(action.what, caller)
                    fromAgent && ControlConsent.isActiveFor(caller) ->
                        ControlConsent.AcquireResult(null, ControlConsent.noteActivity(action.what, caller))
                    else -> ControlConsent.AcquireResult(null)
                }
                actionId = acquired.actionId
                val live = (context as? android.app.Activity)?.takeIf { it.isFinishing || it.isDestroyed }?.let { appCtx } ?: context
                val result = acquired.refusal?.let { AndroidBridge.error(request.id, it) } ?: route(live, appCtx, request)
                ok = acquired.refusal == null && runCatching { JSONObject(result).optBoolean("ok", false) }.getOrDefault(false)
                if (ok) runCatching { AccessHistory.noteSuccess(appCtx, request, result, caller) }
                result
            } catch (e: CancellationException) {
                ControlConsent.finishAction(actionId, false)
                throw e
            } catch (e: Throwable) {
                failure(request.id, e)
            }
            ControlConsent.finishAction(actionId, ok)
            reply(answer)
        }
    }

    // Only the agent channel may name a caller; a local page can never claim an agent or thread identity.
    internal fun extractCaller(message: String, fromAgent: Boolean): ControlConsent.CallerInfo? = if (fromAgent) {
        runCatching { JSONObject(message).optJSONObject("caller") }.getOrNull()?.let(ControlConsent.CallerInfo::fromJson)
    } else {
        ControlConsent.CallerInfo(isLocalPage = true)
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

    /** What a request does to the phone: asked of the person, shown live, or null when it is not worth showing. */
    data class ControlAction(val what: String, val requiresConsent: Boolean, val pauseable: Boolean = requiresConsent)

    private fun controlAction(appCtx: Context, r: AndroidBridge.Request, fromAgent: Boolean): ControlAction? = when (r) {
        is AndroidBridge.Launch -> ControlAction(appCtx.getString(R.string.control_what_launch, appLabel(appCtx, r.pkg)), true)
        is AndroidBridge.Open -> ControlAction(appCtx.getString(R.string.control_what_open, r.uri.take(80)), true)
        is AndroidBridge.OpenHost -> ControlAction(
            r.screen.takeIf { it.isNotBlank() }?.let { appCtx.getString(R.string.control_what_t3_screen, it.take(40)) }
                ?: appCtx.getString(R.string.control_what_t3_screen_generic),
            true,
        )
        is AndroidBridge.StartIntent -> ControlAction(
            r.params.optString("package").ifEmpty { null }
                ?.let { appCtx.getString(R.string.control_what_launch, appLabel(appCtx, it)) }
                ?: appCtx.getString(R.string.control_what_intent),
            true,
        )
        is AndroidBridge.DeviceAction -> when {
            r.action == "call" ->
                ControlAction(appCtx.getString(R.string.control_what_call, ControlConsent.CallerInfo.sanitize(r.params.optString("number"), 40).orEmpty()), true)
            r.action in setOf("set_alarm", "set_timer") && !r.params.optBoolean("skipUi", true) ->
                ControlAction(appCtx.getString(R.string.control_what_clock), true)
            else -> if (fromAgent) ControlAction(deviceActionText(appCtx, r), requiresConsent = false, pauseable = true) else null
        }
        is AndroidBridge.ScreenAction -> screenActionText(appCtx, r)?.let { ControlAction(it, requiresConsent = r.action != "ui_tree", pauseable = true) }
        // The window shows T3's own screens, settings included, so touching it is the person's to allow.
        is AndroidBridge.HeadlessWindow -> headlessTouchText(appCtx, r)?.let { ControlAction(it, true) }
            ?: passive(fromAgent, appCtx, R.string.control_what_headless_view)
        is AndroidBridge.Apps -> passive(fromAgent, appCtx, R.string.control_what_read_apps)
        is AndroidBridge.Notifications -> passive(fromAgent, appCtx, R.string.control_what_read_notifications)
        is AndroidBridge.Files -> passive(fromAgent, appCtx, R.string.control_what_files)
        is AndroidBridge.Location -> passive(fromAgent, appCtx, R.string.control_what_location)
        is AndroidBridge.Query -> passive(fromAgent, appCtx, R.string.control_what_query)
        is AndroidBridge.Health -> passive(fromAgent, appCtx, R.string.control_what_health)
        is AndroidBridge.Activity -> passive(fromAgent, appCtx, R.string.control_what_activity)
        else -> null
    }

    private fun passive(fromAgent: Boolean, appCtx: Context, res: Int) =
        if (fromAgent) ControlAction(appCtx.getString(res), requiresConsent = false, pauseable = false) else null

    private fun deviceActionText(appCtx: Context, r: AndroidBridge.DeviceAction): String = when (r.action) {
        "set_volume" -> appCtx.getString(R.string.control_what_set_volume)
        "set_brightness" -> appCtx.getString(R.string.control_what_set_brightness)
        "flashlight" -> appCtx.getString(R.string.control_what_flashlight)
        "clipboard_read" -> appCtx.getString(R.string.control_what_clipboard_read)
        "clipboard_write" -> appCtx.getString(R.string.control_what_clipboard_write)
        "create_calendar_event" -> appCtx.getString(R.string.control_what_calendar_event)
        "set_alarm" -> appCtx.getString(R.string.control_what_alarm_silent)
        "set_timer" -> appCtx.getString(R.string.control_what_timer_silent)
        else -> appCtx.getString(R.string.control_what_device_action, r.action.take(40))
    }

    /** What the person allows, or null when the action only looks. */
    private fun headlessTouchText(appCtx: Context, r: AndroidBridge.HeadlessWindow): String? {
        val text = ControlConsent.CallerInfo.sanitize(r.params.optString("text"), 40).orEmpty()
        return when (r.action) {
            "tap", "swipe" -> appCtx.getString(R.string.control_what_headless_touch)
            "click_text" -> appCtx.getString(R.string.control_what_headless_click_text, text)
            "type_text" -> appCtx.getString(R.string.control_what_headless_type_text, text)
            else -> null
        }
    }

    private fun screenActionText(appCtx: Context, r: AndroidBridge.ScreenAction): String? {
        val p = r.params
        return when (r.action) {
            "tap" -> {
                val hasPct = p.has("xPct") && !p.isNull("xPct") && p.has("yPct") && !p.isNull("yPct")
                if (hasPct) {
                    appCtx.getString(R.string.control_what_tap_pct, p.optDouble("xPct").toInt(), p.optDouble("yPct").toInt())
                } else {
                    appCtx.getString(R.string.control_what_tap)
                }
            }
            "click_text" -> ControlConsent.CallerInfo.sanitize(p.optString("text"), 40)
                ?.let { appCtx.getString(R.string.control_what_click_text, it) } ?: appCtx.getString(R.string.control_what_tap)
            "type_text" -> ControlConsent.CallerInfo.sanitize(p.optString("text"), 40)
                ?.let { appCtx.getString(R.string.control_what_type_text, it) } ?: appCtx.getString(R.string.control_what_type_empty)
            "swipe" -> {
                val dm = appCtx.resources.displayMetrics
                val w = dm.widthPixels.coerceAtLeast(1)
                val h = dm.heightPixels.coerceAtLeast(1)
                val dx = swipePct(p, "x2Pct", "x2", w) - swipePct(p, "x1Pct", "x1", w)
                val dy = swipePct(p, "y2Pct", "y2", h) - swipePct(p, "y1Pct", "y1", h)
                when {
                    kotlin.math.abs(dy) >= kotlin.math.abs(dx) && kotlin.math.abs(dy) > 1 ->
                        appCtx.getString(if (dy < 0) R.string.control_what_swipe_up else R.string.control_what_swipe_down)
                    kotlin.math.abs(dx) > 1 ->
                        appCtx.getString(if (dx < 0) R.string.control_what_swipe_left else R.string.control_what_swipe_right)
                    else -> appCtx.getString(R.string.control_what_swipe)
                }
            }
            "back" -> appCtx.getString(R.string.control_what_back)
            "home" -> appCtx.getString(R.string.control_what_home)
            "recents" -> appCtx.getString(R.string.control_what_recents)
            "notifications" -> appCtx.getString(R.string.control_what_notifications)
            "quick_settings" -> appCtx.getString(R.string.control_what_quick_settings)
            "ui_tree" -> appCtx.getString(R.string.control_what_ui_tree)
            else -> appCtx.getString(R.string.control_what_tap)
        }
    }

    /** A swipe coordinate as a percentage of the screen, whichever of percent or pixels the agent sent. */
    private fun swipePct(p: JSONObject, pctKey: String, pxKey: String, maxPx: Int): Double =
        if (p.has(pctKey) && !p.isNull(pctKey)) p.optDouble(pctKey, 50.0) else p.optDouble(pxKey, maxPx * 0.5) / maxPx * 100.0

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
            is AndroidBridge.HeadlessWindow -> AndroidBridge.ok(r.id, HeadlessWindow.handle(appCtx, r.action, r.params))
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
