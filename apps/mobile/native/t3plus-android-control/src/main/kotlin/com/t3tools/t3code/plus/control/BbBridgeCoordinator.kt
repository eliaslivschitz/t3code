package com.t3tools.t3code.plus.control

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.modules.core.DeviceEventManagerModule
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import java.lang.ref.WeakReference

object BbBridgeCoordinator {
    private const val TAG = "T3PlusCoordinator"
    private const val PREFS_CONTROL = "t3plus_control"
    private const val KEY_ACTIVE_SERVER_URL = "active_server_url"

    private val ui = Handler(Looper.getMainLooper())

    @Volatile
    private var activeServerUrl: String? = null

    @Volatile
    var foreground: Boolean = false

    @Volatile
    private var reactContextRef: WeakReference<ReactApplicationContext>? = null

    private val webApps = mutableListOf<WeakReference<WebAppActivity>>()

    @Volatile
    private var pendingNavigationPath: String? = null

    @Volatile
    private var lastUserInteractionUptimeMs: Long = -1L

    fun recordUserInteraction() {
        lastUserInteractionUptimeMs = SystemClock.uptimeMillis()
    }

    fun checkRecentUserInteraction(windowMs: Long, consume: Boolean): Boolean {
        val ts = lastUserInteractionUptimeMs
        if (ts < 0L) return false
        val age = SystemClock.uptimeMillis() - ts
        val fresh = age in 0L..windowMs
        if (fresh && consume) lastUserInteractionUptimeMs = -1L
        return fresh
    }

    fun getActiveServerUrl(context: Context): String? {
        activeServerUrl?.let { return it }
        val saved = context.applicationContext
            .getSharedPreferences(PREFS_CONTROL, Context.MODE_PRIVATE)
            .getString(KEY_ACTIVE_SERVER_URL, null)
        if (!saved.isNullOrBlank()) activeServerUrl = saved
        return activeServerUrl
    }

    fun setActiveWebApp(activity: WebAppActivity) {
        webApps.removeAll { it.get().let { live -> live == null || live === activity } }
        webApps.add(WeakReference(activity))
    }

    fun clearActiveWebApp(activity: WebAppActivity) {
        webApps.removeAll { it.get().let { live -> live == null || live === activity } }
    }

    fun liveWebApps(): List<WebAppActivity> =
        webApps.mapNotNull { it.get() }.filterNot { it.isFinishing || it.isDestroyed }

    fun activeWebApp(): WebAppActivity? = liveWebApps().lastOrNull()

    fun onActivityDestroyed(activity: Activity) {
        ActivityPrompts.clearForActivity(activity)
        WebAppBridge.onActivityDestroyed(activity)
    }

    fun setReactContext(context: ReactApplicationContext?) {
        reactContextRef = context?.let(::WeakReference)
    }

    fun reactActivity(): Activity? = reactContextRef?.get()?.currentActivity

    fun consumePendingNavigation(): String? = synchronized(this) {
        pendingNavigationPath.also { pendingNavigationPath = null }
    }

    fun navigateToBb(context: Context, path: String) {
        synchronized(this) { pendingNavigationPath = path }
        val rc = reactContextRef?.get()
        if (rc != null && rc.hasActiveReactInstance()) {
            ui.post { emitToReact("t3PlusAndroidNavigate", path) }
        }
        if ((rc == null || !rc.hasActiveReactInstance()) &&
            context.javaClass.name != "${context.packageName}.MainActivity") {
            val launch = Intent().setComponent(ComponentName(context.packageName, "${context.packageName}.MainActivity"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            runCatching { context.startActivity(launch) }.onFailure { BbLog.w(TAG, "Could not open T3Code+ at $path", it) }
        }
    }

    private fun emitToReact(event: String, value: String) {
        val rc = reactContextRef?.get() ?: return
        if (!rc.hasActiveReactInstance()) return
        runCatching { rc.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(event, value) }
            .onFailure { BbLog.w(TAG, "Could not send $event to the shell", it) }
    }

    fun handleEntryIntent(activity: Activity, intent: Intent?) {
        if (intent == null) return
        val isHome = intent.action == Intent.ACTION_MAIN && intent.hasCategory(Intent.CATEGORY_HOME)
        if (!isHome) return
        BridgeDispatcher.scope.launch(Dispatchers.IO) {
            WebAppShortcuts.refreshDynamicShortcuts(activity.applicationContext)
        }
        val page = EntryPages.stored(activity, "home") ?: return
        when (page) {
            is EntryPages.BbPath -> navigateToBb(activity, page.path)
            is EntryPages.Local -> {
                // The page can be gone since it was chosen. Home then opens T3Code+ itself.
                if (!LocalPages.exists(activity, page.path)) return
                val url = LocalPages.pageUrl(activity, page, null) ?: return
                activity.startActivity(Intent(activity, LocalPageActivity::class.java).putExtra(LocalPageActivity.EXTRA_URL, url))
            }
        }
    }

    fun requestRole(activity: Activity, role: String, done: (Boolean) -> Unit) {
        BridgeDispatcher.scope.launch { done(PromptedDoors.awaitRole(activity, role) ?: false) }
    }

    fun onBridgeMessage(context: Context, message: String, reply: (String) -> Unit) =
        BridgeDispatcher.handle(context, message, reply = reply)

    fun onActivityResult(requestCode: Int) {
        ActivityPrompts.onResult(requestCode)
    }

    fun onRequestPermissionsResult(requestCode: Int) {
        ActivityPrompts.onResult(requestCode)
    }
}
