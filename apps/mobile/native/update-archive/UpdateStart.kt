package com.t3tools.updates

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager.LayoutParams
import android.view.inspector.WindowInspector
import com.facebook.react.ReactActivity
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import com.facebook.react.views.textinput.ReactEditText
import expo.modules.updates.UpdatesController
import java.lang.ref.WeakReference

/**
 * An imported update reaches the next start of the app, and background sync can keep this process
 * alive for days. So this tells JavaScript when the app has been off screen for a while and holds
 * nothing unsent. JavaScript restarts itself then, unless it knows of something else that would be lost.
 */
class UpdateStart internal constructor(
    private val host: () -> ReactHost?,
    private val pending: () -> Boolean = {
        UpdatesController.instance.getConstantsForModule().initialContext.isUpdatePending
    },
    private val offer: (now: Boolean) -> Unit = { now ->
        host()?.currentReactContext?.emitDeviceEvent(EVENT, now)
    },
) : Application.ActivityLifecycleCallbacks {
    private val main = Handler(Looper.getMainLooper())
    private var windows = 0
    private var hiddenAt = SystemClock.uptimeMillis()
    private var dueAt = 0L
    private val arrived = mutableSetOf<String>()
    private var listening = false

    /** Whether this process ever showed a window. One that did not has nothing to restart. */
    @Volatile
    internal var sawWindow = false
        private set

    private val timer = Runnable {
        // Android freezes hidden apps. What woke this one so late is its returning user, whose window
        // shows within a moment, or background work, which does not last long.
        val late = SystemClock.uptimeMillis() - dueAt >= LATE_MS
        if (!late && foreground.get() == null && !holdsInput()) offer(false)
        // JavaScript may have been busy, so ask again until the new version is there.
        schedule(if (late) LATE_MS else AWAY_MS)
    }

    private val pause = Runnable {
        host()?.takeIf { windows == 0 && it.lifecycleState == LifecycleState.RESUMED }?.onHostPause()
    }

    private val taps = object : BaseActivityEventListener() {
        override fun onNewIntent(intent: Intent) = tapped(intent)
    }

    private val restarts = object : ReactInstanceEventListener {
        override fun onReactContextInitialized(context: ReactContext) {
            context.addActivityEventListener(taps)
            // An update that arrived during this restart needs another one.
            schedule(AWAY_MS)
            // React Native resumes after every restart. Take that back when nobody is looking, but
            // only once the new version has loaded: a paused app runs no JavaScript timers.
            main.removeCallbacks(pause)
            main.postDelayed(pause, SETTLE_MS)
        }
    }

    fun imported(sha256: String) {
        main.post {
            arrived += sha256
            host()?.let {
                if (!listening) it.addReactInstanceEventListener(restarts)
                it.currentReactContext?.addActivityEventListener(taps)
                listening = true
            }
            schedule(maxOf(0L, hiddenAt + AWAY_MS - SystemClock.uptimeMillis()))
        }
    }

    private fun schedule(delay: Long) {
        main.removeCallbacks(timer)
        // The first start of React takes a waiting update along by itself.
        if (arrived.isEmpty() || windows > 0 || host()?.currentReactContext == null || !pending()) return
        dueAt = SystemClock.uptimeMillis() + delay
        main.postAtTime(timer, dueAt)
    }

    /** A restart closes dialogs and empties React's text fields. The composer is a field of our own and saves its text. */
    private fun holdsInput() = WindowInspector.getGlobalWindowViews().any { window ->
        (window.layoutParams as? LayoutParams)?.type in DIALOGS || hasText(window)
    }

    private fun hasText(view: View): Boolean = when (view) {
        is ReactEditText -> !view.text.isNullOrEmpty()
        is ViewGroup -> (0 until view.childCount).any { hasText(view.getChildAt(it)) }
        else -> false
    }

    private fun tapped(intent: Intent?) {
        val asked = intent?.getStringExtra(START_NOW) ?: return
        if (asked in arrived) offer(true)
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
        sawWindow = true
        if (activity is ReactActivity) tapped(activity.intent)
    }

    // The studio and the home screen are windows of their own, which a restart leaves alone.
    override fun onActivityStarted(activity: Activity) {
        if (activity !is ReactActivity) return
        // After a restart that nobody saw, React Native would take itself for resumed and ignore this window.
        pause.run()
        windows += 1
        main.removeCallbacks(timer)
    }

    override fun onActivityStopped(activity: Activity) {
        if (activity !is ReactActivity) return
        windows -= 1
        hiddenAt = SystemClock.uptimeMillis()
        schedule(AWAY_MS)
    }

    override fun onActivityResumed(activity: Activity) {
        foreground = WeakReference(activity)
    }
    override fun onActivityPaused(activity: Activity) {
        if (foreground.get() === activity) foreground.clear()
    }
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
    override fun onActivityDestroyed(activity: Activity) {}

    companion object {
        @Volatile
        internal var foreground = WeakReference<Activity>(null)
            private set

        /** Listened to in `private-updates.ts`; the argument says whether the user asked for it. */
        private const val EVENT = "t3UpdateCanStart"
        private const val AWAY_MS = 30_000L
        private const val LATE_MS = 2_000L
        private const val SETTLE_MS = 15_000L
        private val DIALOGS = LayoutParams.TYPE_BASE_APPLICATION + 1..LayoutParams.LAST_SUB_WINDOW

        /**
         * Extra from the update screen: start the waiting update at once. It holds the digest of
         * an update that arrived, because any app can send that intent.
         */
        const val START_NOW = "t3StartUpdate"

        internal fun install(app: Application) =
            UpdateStart({ (app as? ReactApplication)?.reactHost }).also(app::registerActivityLifecycleCallbacks)
    }
}
