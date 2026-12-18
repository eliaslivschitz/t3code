package com.t3tools.t3code.plus.control

import android.view.View
import android.view.ViewGroup
import android.widget.Button
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLooper
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33])
class ControlConsentTest {
    private val scope = CoroutineScope(Dispatchers.Main.immediate)

    @Before
    fun connectService() {
        val service = Robolectric.setupService(BbAccessibilityService::class.java)
        BbAccessibilityService::class.java.getDeclaredMethod("onServiceConnected").apply { isAccessible = true }.invoke(service)
        check(BbAccessibilityService.instance === service) { "the service did not register itself" }
    }

    @After
    fun disconnectService() {
        BbAccessibilityService.instance?.onDestroy()
        ControlConsent.serviceGone()
        field("quietUntil", 0L)
    }

    @Test
    fun allowRemovesThePopupAndLeavesOnlyTheStopPill() {
        val result = ask()
        tap(prompt(), "Allow")
        assertNull(result.outcome())
        assertGone("prompt")
        assertShown("pill")
    }

    @Test
    fun denyRemovesThePopupAndShowsNoPill() {
        val result = ask()
        tap(prompt(), "Deny")
        assertNotNull(result.outcome())
        assertGone("prompt")
        assertGone("pill")
    }

    @Test
    fun noAnswerRemovesThePopupAfterTheWait() {
        val result = ask()
        idle(46_000)
        assertNotNull(result.outcome())
        assertGone("prompt")
    }

    @Test
    fun theStopPillGoesAwayOnItsOwnAfterTheIdleWindow() {
        val result = ask()
        tap(prompt(), "Allow")
        assertNull(result.outcome())
        idle(121_000)
        assertGone("pill")
    }

    @Test
    fun anotherRequestRightAfterAllowRidesTheGrantInsteadOfAskingAgain() {
        val first = ask()
        tap(prompt(), "Allow")
        assertNull(first.outcome())
        val second = ask()
        assertNull(second.outcome())
        assertGone("prompt")
    }

    @Test
    fun stopRemovesThePillAndTheNextRequestIsRefusedWithoutAPopup() {
        val first = ask()
        tap(prompt(), "Allow")
        assertNull(first.outcome())
        tap(pill(), "Stop")
        assertGone("pill")
        val second = ask()
        assertNotNull(second.outcome())
        assertGone("prompt")
    }

    private fun ask(): Deferred<String?> = scope.async { ControlConsent.require("tap on the screen") }.also { settle() }

    private fun Deferred<String?>.outcome(): String? {
        settle()
        check(isCompleted) { "require() is still waiting" }
        return getCompleted()
    }

    private fun settle() = ShadowLooper.idleMainLooper(700, TimeUnit.MILLISECONDS)

    private fun idle(ms: Long) = ShadowLooper.idleMainLooper(ms, TimeUnit.MILLISECONDS)

    private fun prompt() = requireNotNull(view("prompt")) { "no approval popup is showing" }

    private fun pill() = requireNotNull(view("pill")) { "no Stop pill is showing" }

    private fun view(name: String): View? = field(name) as View?

    private fun assertShown(name: String) {
        val v = view(name)
        assertNotNull("$name should be on screen", v)
        assertNotNull("$name should be attached to a window", v!!.parent)
    }

    private fun assertGone(name: String) {
        val v = view(name)
        assertTrue("$name is still on screen", v == null || v.parent == null)
        assertFalse(v?.isAttachedToWindow ?: false)
    }

    private fun tap(root: View, label: String) {
        val button = buttons(root).first { it.text.toString() == label }
        assertTrue("$label is not enabled", button.isEnabled)
        button.performClick()
        settle()
    }

    private fun buttons(root: View): List<Button> =
        if (root is Button) listOf(root) else (root as? ViewGroup)?.let { g -> (0 until g.childCount).flatMap { buttons(g.getChildAt(it)) } }.orEmpty()

    private fun field(name: String): Any? =
        ControlConsent::class.java.getDeclaredField(name).apply { isAccessible = true }.get(ControlConsent)

    private fun field(name: String, value: Any) =
        ControlConsent::class.java.getDeclaredField(name).apply { isAccessible = true }.set(ControlConsent, value)
}
