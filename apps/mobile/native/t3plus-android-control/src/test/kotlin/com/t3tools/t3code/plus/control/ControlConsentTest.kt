package com.t3tools.t3code.plus.control

import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.TextView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.json.JSONObject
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

    private val agentA = ControlConsent.CallerInfo(
        threadId = "thread-a",
        threadTitle = "Fix login",
        environmentId = "env-1",
        environmentName = "My PC",
        provider = "claudeAgent",
        model = "claude-x",
        reason = "Check the settings page",
    )
    private val agentB = agentA.copy(threadId = "thread-b", threadTitle = "Other thread", reason = null)

    @Test
    fun theApprovalCardNamesTheCallerTheActionAndTheReason() {
        val result = askAs("Swipe up", agentA)
        val texts = texts(prompt())
        assertTrue(texts.any { it == "Fix login" })
        assertTrue(texts.any { it.contains("claude-x") && it.contains("My PC") })
        assertTrue(texts.any { it == "Swipe up" })
        assertTrue(texts.any { it == "Check the settings page" })
        tap(prompt(), "Allow")
        assertNull(result.refusal())
    }

    @Test
    fun theActivePillShowsTheCallerLiveActionReasonAndExpandsToRecentActions() {
        val first = askAs("Tap screen", agentA)
        tap(prompt(), "Allow")
        assertNull(first.refusal())
        val second = askAs("Go to Home", agentA)
        assertNull(second.refusal())
        ControlConsent.finishAction(second.getCompleted().actionId, true)
        val collapsed = texts(pill())
        assertTrue(collapsed.any { it.contains("Fix login") })
        assertTrue(collapsed.any { it == "Go to Home" })
        assertTrue(collapsed.any { it == "Why: Check the settings page" })
        assertFalse(collapsed.any { it == "Recent actions" })

        toggleDetails()
        val open = texts(pill())
        assertTrue(open.any { it == "Recent actions" })
        assertTrue(open.any { it.startsWith("✓") && it.endsWith("Go to Home") })
        assertTrue(buttons(pill()).any { it.text.toString() == "Open thread" })
        assertFalse(open.any { it == "Why: Check the settings page" })

        tap(pill(), "Hide")
        assertFalse(texts(pill()).any { it == "Recent actions" })
    }

    @Test
    fun pauseHoldsTheNextRequestAndResumeReleasesIt() {
        val first = askAs("Tap screen", agentA)
        tap(prompt(), "Allow")
        assertNull(first.refusal())
        tap(pill(), "Pause")
        assertTrue(buttons(pill()).any { it.text.toString() == "Resume" })
        val held = askAs("Go to Home", agentA)
        assertFalse(held.isCompleted)
        assertTrue(texts(pill()).any { it == "Waiting: Go to Home" })
        tap(pill(), "Resume")
        assertNull(held.refusal())
        assertTrue(buttons(pill()).any { it.text.toString() == "Pause" })
        assertGone("prompt")
    }

    @Test
    fun aHeldRequestTimesOutWhileStayingPaused() {
        val first = askAs("Tap screen", agentA)
        tap(prompt(), "Allow")
        assertNull(first.refusal())
        tap(pill(), "Pause")
        val held = askAs("Go to Home", agentA)
        idle(46_000)
        assertNotNull(held.refusal())
        assertShown("pill")
        assertTrue(buttons(pill()).any { it.text.toString() == "Resume" })
    }

    @Test
    fun stopWhilePausedFailsTheHeldRequestAndRefusesTheNextOne() {
        val first = askAs("Tap screen", agentA)
        tap(prompt(), "Allow")
        assertNull(first.refusal())
        tap(pill(), "Pause")
        val held = askAs("Go to Home", agentA)
        tap(pill(), "Stop")
        assertNotNull(held.refusal())
        assertGone("pill")
        val next = askAs("Tap screen", agentA)
        assertNotNull(next.refusal())
        assertGone("prompt")
    }

    @Test
    fun readingTheScreenNeverPromptsWithoutAnActiveSession() {
        val result = scope.async { ControlConsent.awaitIfPaused("Read screen layout", agentA) }.also { settle() }
        assertNull(result.getCompleted().refusal)
        assertNull(result.getCompleted().actionId)
        assertGone("prompt")
        assertGone("pill")
    }

    @Test
    fun readingTheScreenRunsWhenActiveAndWaitsWhenPaused() {
        val first = askAs("Tap screen", agentA)
        tap(prompt(), "Allow")
        assertNull(first.refusal())
        val live = scope.async { ControlConsent.awaitIfPaused("Read screen layout", agentA) }.also { settle() }
        assertNull(live.getCompleted().refusal)
        assertNotNull(live.getCompleted().actionId)

        tap(pill(), "Pause")
        val held = scope.async { ControlConsent.awaitIfPaused("Read screen layout", agentA) }.also { settle() }
        assertFalse(held.isCompleted)
        tap(pill(), "Resume")
        assertNull(held.getCompleted().refusal)

        tap(pill(), "Pause")
        val stopped = scope.async { ControlConsent.awaitIfPaused("Read screen layout", agentA) }.also { settle() }
        tap(pill(), "Stop")
        assertNotNull(stopped.getCompleted().refusal)
    }

    @Test
    fun anotherThreadCannotRideTheGrantAndIsRefusedWhilePaused() {
        val first = askAs("Tap screen", agentA)
        tap(prompt(), "Allow")
        assertNull(first.refusal())
        val other = askAs("Tap screen", agentB)
        assertFalse(other.isCompleted)
        assertTrue(texts(prompt()).any { it == "Other thread" })
        tap(prompt(), "Allow")
        assertNull(other.refusal())
        assertTrue(texts(pill()).any { it.contains("Other thread") })

        tap(pill(), "Pause")
        val third = askAs("Tap screen", agentA)
        assertTrue(third.refusal()!!.contains("another agent"))
        assertGone("prompt")
    }

    @Test
    fun statusSnapshotFollowsTheSessionAndHostPauseAndStopDriveIt() {
        val context = BbAccessibilityService.instance!!
        val idle = ControlConsent.statusSnapshot(context)
        assertFalse(idle.getBoolean("active"))
        assertTrue(idle.isNull("callerTitle"))
        assertEquals(0L, idle.getLong("expiresInMs"))
        assertFalse(ControlConsent.setPausedFromHost(true))
        assertFalse(ControlConsent.stopFromHost())

        val first = askAs("Tap screen", agentA)
        tap(prompt(), "Allow")
        assertNull(first.refusal())
        val active = ControlConsent.statusSnapshot(context)
        assertTrue(active.getBoolean("active"))
        assertFalse(active.getBoolean("paused"))
        assertEquals("Fix login", active.getString("callerTitle"))
        assertEquals("thread-a", active.getString("threadId"))
        assertEquals("env-1", active.getString("environmentId"))
        assertEquals("Tap screen", active.getString("currentAction"))
        assertEquals(1, active.getInt("actionCount"))
        assertTrue(active.getLong("expiresInMs") > 0)

        assertTrue(ControlConsent.setPausedFromHost(true))
        val held = askAs("Go to Home", agentA)
        val paused = ControlConsent.statusSnapshot(context)
        assertTrue(paused.getBoolean("paused"))
        assertEquals("Go to Home", paused.getString("waitingAction"))
        assertTrue(ControlConsent.setPausedFromHost(false))
        assertNull(held.refusal())

        assertTrue(ControlConsent.stopFromHost())
        settle()
        assertGone("pill")
        assertFalse(ControlConsent.statusSnapshot(context).getBoolean("active"))
    }

    @Test
    fun stopFromHostDeniesAPendingPrompt() {
        val result = askAs("Tap screen", agentA)
        assertTrue(ControlConsent.stopFromHost())
        assertNotNull(result.refusal())
        assertGone("prompt")
        assertGone("pill")
    }

    @Test
    fun callerJsonIsSanitizedAndALocalPageHasItsOwnIdentity() {
        val parsed = ControlConsent.CallerInfo.fromJson(
            JSONObject().put("threadId", "t1").put("threadTitle", "  Line one\nline two\u0007  ").put("reason", "x".repeat(400)),
        )!!
        assertEquals("Line one line two", parsed.threadTitle)
        assertEquals(160, parsed.reason!!.length)
        assertNull(ControlConsent.CallerInfo.fromJson(null))
        val local = BridgeDispatcher.extractCaller(
            JSONObject().put("caller", JSONObject().put("threadId", "spoofed").put("reason", "fake")).toString(),
            fromAgent = false,
        )!!
        assertEquals("local", local.ownerKey())
        assertNull(local.threadId)
        assertNull(local.reason)
        val remote = BridgeDispatcher.extractCaller(
            JSONObject().put("caller", JSONObject().put("threadId", "real-thread").put("reason", "legit")).toString(),
            fromAgent = true,
        )!!
        assertEquals("real-thread", remote.ownerKey())
        assertEquals("legit", remote.reason)
        assertEquals("thread-a", agentA.ownerKey())
    }

    private fun askAs(what: String, caller: ControlConsent.CallerInfo): Deferred<ControlConsent.AcquireResult> =
        scope.async { ControlConsent.requireAction(what, caller) }.also { settle() }

    private fun Deferred<ControlConsent.AcquireResult>.refusal(): String? {
        settle()
        check(isCompleted) { "requireAction() is still waiting" }
        return getCompleted().refusal
    }

    private fun texts(root: View): List<String> =
        (if (root is TextView) listOf(root.text.toString()) else emptyList()) +
            ((root as? ViewGroup)?.let { g -> (0 until g.childCount).flatMap { texts(g.getChildAt(it)) } }.orEmpty())

    private fun toggleDetails() {
        fun find(v: View): View? = if (v is TextView && v.text.toString().startsWith("●")) {
            var p = v.parent as? View
            while (p != null && !p.isClickable) p = p.parent as? View
            p
        } else (v as? ViewGroup)?.let { g -> (0 until g.childCount).firstNotNullOfOrNull { find(g.getChildAt(it)) } }
        requireNotNull(find(pill())) { "no info area" }.performClick()
        settle()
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
