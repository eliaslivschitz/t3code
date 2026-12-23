package com.t3tools.updates

import android.app.Activity
import android.app.Dialog
import android.content.Intent
import android.os.Looper
import com.facebook.react.ReactActivity
import com.facebook.react.ReactHost
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import com.facebook.react.uimanager.DisplayMetricsHolder
import com.facebook.react.views.textinput.ReactEditText
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSystemClock
import java.lang.reflect.Proxy
import java.time.Duration

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33])
class UpdateStartTest {
    private class Window : ReactActivity()

    private val react = object : BridgeReactContext(RuntimeEnvironment.getApplication()) {
        override fun isBridgeless() = true
    }

    private val offers = mutableListOf<Boolean>()
    private val window = Window()
    private var running: ReactContext? = react
    private var state = LifecycleState.BEFORE_RESUME
    private var pending = true
    private lateinit var restarts: ReactInstanceEventListener
    private val host = Proxy.newProxyInstance(ReactHost::class.java.classLoader, arrayOf(ReactHost::class.java)) { _, method, args ->
        when (method.name) {
            "getCurrentReactContext" -> running
            "getLifecycleState" -> state
            "addReactInstanceEventListener" -> null.also { restarts = args[0] as ReactInstanceEventListener }
            "onHostPause" -> null.also { state = LifecycleState.BEFORE_RESUME }
            else -> null
        }
    } as ReactHost
    private val start = UpdateStart({ host }, { pending }) { offers += it }

    private fun pass(seconds: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(seconds))

    /** React Native resumes after every restart, whether or not a window shows. */
    private fun restarted() {
        running = react
        state = LifecycleState.RESUMED
        restarts.onReactContextInitialized(react)
    }

    @Test
    fun offersARestartHalfAMinuteAfterTheAppLeftTheScreenAndRepeatsIt() {
        start.onActivityStarted(window)
        start.imported("first")
        pass(120)
        assertEquals(emptyList<Boolean>(), offers)

        start.onActivityStopped(window)
        pass(29)
        assertEquals(emptyList<Boolean>(), offers)
        pass(1)
        assertEquals(listOf(false), offers)
        // JavaScript was busy the first time.
        pass(30)
        assertEquals(listOf(false, false), offers)

        start.onActivityStarted(window)
        pass(120)
        assertEquals(listOf(false, false), offers)
    }

    @Test
    fun doesNotMakeAnAppThatIsAlreadyAwayWaitAndIgnoresItsOtherWindows() {
        val studio = Activity()
        start.onActivityStarted(studio)
        pass(60)
        start.imported("first")
        pass(0)
        assertEquals(listOf(false), offers)
    }

    @Test
    fun leavesAProcessAloneThatDoesNotRunTheApp() {
        running = null
        start.imported("first")
        pass(120)
        assertEquals(emptyList<Boolean>(), offers)

        restarted()
        pass(30)
        assertEquals(listOf(false), offers)
    }

    @Test
    fun leavesAFrozenAppThatWakesUpAMomentToShowItsWindow() {
        start.onActivityStarted(window)
        start.imported("first")
        start.onActivityStopped(window)
        pass(0)
        ShadowSystemClock.advanceBy(Duration.ofMinutes(5))
        pass(0)
        assertEquals(emptyList<Boolean>(), offers)
        pass(2)
        assertEquals(listOf(false), offers)
    }

    @Test
    fun keepsWhatWasTypedOrAskedInADialog() {
        DisplayMetricsHolder.initDisplayMetricsIfNotInitialized(react)
        val field = ReactEditText(react)
        val page = Robolectric.buildActivity(Activity::class.java).setup().get()
        page.setContentView(field)
        field.setText("not sent yet")
        start.imported("first")
        pass(60)
        assertEquals(emptyList<Boolean>(), offers)

        field.setText("")
        val dialog = Dialog(page)
        dialog.show()
        pass(60)
        assertEquals(emptyList<Boolean>(), offers)

        dialog.dismiss()
        pass(30)
        assertEquals(listOf(false), offers)
    }

    @Test
    fun startsAtOnceWhenTheUserTapsTheNoticeOfAnUpdateThatArrived() {
        window.intent = Intent().putExtra(UpdateStart.START_NOW, "first")
        start.onActivityCreated(window, null)
        assertEquals("Nothing arrived yet", emptyList<Boolean>(), offers)

        start.imported("first")
        // It replaced the first one, whose notice is still there.
        start.imported("second")
        pass(0)
        offers.clear()
        start.onActivityCreated(window, null)
        assertEquals(listOf(true), offers)

        window.intent = Intent().putExtra(UpdateStart.START_NOW, "sent by another app")
        start.onActivityCreated(window, null)
        assertEquals(listOf(true), offers)
    }

    @Test
    fun stopsAfterTheRestartAndLeavesTheHostPausedWhenNobodyLooks() {
        start.imported("first")
        pass(60)
        offers.clear()

        pending = false
        restarted()
        pass(14)
        assertEquals("Still loading", LifecycleState.RESUMED, state)
        pass(1)
        assertEquals(LifecycleState.BEFORE_RESUME, state)
        pass(120)
        assertEquals(emptyList<Boolean>(), offers)

        // Another update arrived during this restart.
        pending = true
        restarted()
        pass(30)
        assertEquals(listOf(false), offers)

        // The user returns while it is loading. React Native ignores a window unless it is paused.
        pending = false
        restarted()
        start.onActivityStarted(window)
        assertEquals(LifecycleState.BEFORE_RESUME, state)
        state = LifecycleState.RESUMED
        pass(120)
        assertEquals("A visible app keeps running", LifecycleState.RESUMED, state)
    }
}
