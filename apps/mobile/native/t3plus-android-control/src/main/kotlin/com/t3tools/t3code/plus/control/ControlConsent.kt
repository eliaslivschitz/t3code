package com.t3tools.t3code.plus.control

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * The person approves agent control of the phone UI on an overlay above every app.
 * Approval lasts while the agent keeps acting; Deny, Stop, or no answer means no control.
 * The person can also Pause control: requests hold until Resume or Stop.
 * Runs on the main thread (BridgeDispatcher's scope).
 */
object ControlConsent {
    private const val ANSWER_TIMEOUT_MS = 45_000L
    private const val IDLE_WINDOW_MS = 120_000L
    private const val PAUSE_MAX_WINDOW_MS = 600_000L
    private const val PAUSE_WAIT_TIMEOUT_MS = 45_000L
    private const val REFUSAL_COOLDOWN_MS = 30_000L
    private const val ALLOW_ARM_DELAY_MS = 600L
    private const val OWNER_GESTURE_MS = 1_500L
    private const val MAX_HISTORY = 10
    private const val SHOWN_HISTORY = 5

    private const val REFUSE_PAUSED_OTHER = "Phone control is paused for another agent; wait until the person resumes or stops it"
    private const val REFUSE_STOPPED = "The person stopped agent control of the phone"
    private const val REFUSE_WAITING = "Phone control is paused by the person on the device; another action is already waiting"
    private const val REFUSE_STILL_PAUSED = "Phone control is paused by the person on the device; wait until they resume before trying again"

    /** Who is asking. Local pages never carry a thread identity. */
    data class CallerInfo(
        val threadId: String? = null,
        val threadTitle: String? = null,
        val environmentId: String? = null,
        val environmentName: String? = null,
        val provider: String? = null,
        val model: String? = null,
        val clientLabel: String? = null,
        val subagent: Boolean = false,
        val reason: String? = null,
        val isLocalPage: Boolean = false,
    ) {
        fun ownerKey(): String? = threadId ?: clientLabel ?: if (isLocalPage) "local" else null

        companion object {
            fun fromJson(obj: JSONObject?): CallerInfo? {
                if (obj == null) return null
                fun str(key: String, max: Int) = if (obj.isNull(key)) null else sanitize(obj.optString(key), max)
                // A shortened identifier can point to a different thread.
                fun id(key: String) = (obj.opt(key) as? String)?.trim()?.takeIf { it.isNotEmpty() }
                val info = CallerInfo(
                    threadId = id("threadId"),
                    threadTitle = str("threadTitle", 100),
                    environmentId = id("environmentId"),
                    environmentName = str("environmentName", 80),
                    provider = str("provider", 80),
                    model = str("model", 80),
                    clientLabel = str("clientLabel", 80),
                    subagent = obj.optBoolean("subagent", false),
                    reason = str("reason", 160),
                )
                return if (info == CallerInfo()) null else info
            }

            /** Single-line, trimmed, length-capped; null when nothing is left. */
            fun sanitize(raw: String?, max: Int): String? {
                if (raw == null) return null
                val clean = raw.replace(Regex("[\\p{Cc}\\u2028\\u2029\\s]+"), " ").trim().take(max).trim()
                return clean.ifEmpty { null }
            }
        }
    }

    enum class ActionStatus { RUNNING, WAITING, DONE, FAILED, BLOCKED }

    data class ActionEntry(val id: Long, val what: String, val reason: String?, val timeLabel: String, val status: ActionStatus)

    data class AcquireResult(val refusal: String?, val actionId: Long? = null)

    private val main = Handler(Looper.getMainLooper())
    private var grantedUntil = 0L
    private var quietUntil = 0L
    private var lastOwnerTouch = 0L
    private var pending: CompletableDeferred<Boolean>? = null
    private var prompt: View? = null
    private var pill: View? = null
    private var paused = false
    private var expanded = false
    private var pauseGate: CompletableDeferred<Boolean>? = null
    private var activeOwnerKey: String? = null
    private var activeCaller: CallerInfo? = null
    private var currentAction: String? = null
    private var currentReason: String? = null
    private var waitingAction: String? = null
    private var waitingId: Long? = null
    private var actionCount = 0
    private var nextActionId = 1L
    private val actionHistory = ArrayList<ActionEntry>()
    private val expire = Runnable { revoke() }
    private val pauseExpire = Runnable { revoke() }

    /** A page the owner just touched may open apps and links without asking. */
    fun ownerTouched() {
        lastOwnerTouch = SystemClock.uptimeMillis()
    }

    fun ownerJustTouched() = SystemClock.uptimeMillis() - lastOwnerTouch < OWNER_GESTURE_MS

    /** Null when control may go ahead; otherwise the refusal to return to the agent. */
    suspend fun require(what: String, caller: CallerInfo? = null): String? = requireAction(what, caller).refusal

    suspend fun requireAction(what: String, caller: CallerInfo? = null): AcquireResult {
        val service = BbAccessibilityService.instance
            ?: return AcquireResult("T3Code+ needs its accessibility service to ask the person before controlling the phone: ask with requestSpecial accessibility")
        if (isGrantActive()) {
            if (isDifferentOwner(caller)) {
                if (paused) return AcquireResult(REFUSE_PAUSED_OTHER)
                // Another agent must not ride this approval: fall through to a fresh prompt for it.
            } else {
                if (paused) return awaitPauseGate(what, caller)
                extend()
                mergeCaller(caller)
                val id = record(what, caller?.reason, ActionStatus.RUNNING)
                currentAction = what
                refreshPill()
                return AcquireResult(null, id)
            }
        }
        if (service.getSystemService(KeyguardManager::class.java).isKeyguardLocked) {
            return AcquireResult("The phone is locked; the person must unlock it before an agent can control it")
        }
        if (!service.getSystemService(PowerManager::class.java).isInteractive) {
            return AcquireResult("The phone screen is off; the person must wake and unlock it before an agent can control it")
        }
        // A second request must not ride on an approval the person gave for what the card showed.
        if (pending != null) return AcquireResult("The phone is already asking the person about another action; try again after they answer")
        if (SystemClock.elapsedRealtime() < quietUntil) {
            return AcquireResult("The person just refused control of the phone; ask in chat before trying again")
        }
        val answer = CompletableDeferred<Boolean>()
        if (!showPrompt(service, what, caller, answer)) return AcquireResult("Could not show the approval popup on the phone")
        pending = answer
        val approved = try {
            withTimeoutOrNull(ANSWER_TIMEOUT_MS) { answer.await() } ?: false
        } finally {
            answer.complete(false)
            if (pending === answer) {
                pending = null
                dismissPrompt(service)
            }
        }
        if (!approved) {
            quietUntil = SystemClock.elapsedRealtime() + REFUSAL_COOLDOWN_MS
            return AcquireResult("The person did not allow controlling the phone")
        }
        val live = BbAccessibilityService.instance ?: return AcquireResult("T3Code+ accessibility stopped before control could start")
        val hadPill = pill?.isAttachedToWindow == true
        // A new approval starts a fresh session for the (possibly different) caller.
        paused = false
        waitingAction = null
        waitingId = null
        main.removeCallbacks(pauseExpire)
        pauseGate?.complete(false)
        pauseGate = null
        expanded = false
        activeCaller = caller
        activeOwnerKey = caller?.ownerKey()
        currentReason = caller?.reason
        currentAction = what
        actionHistory.clear()
        actionCount = 0
        if (!hadPill && !showPill(live)) return AcquireResult("Could not show the control indicator on the phone")
        extend()
        val id = record(what, caller?.reason, ActionStatus.RUNNING)
        refreshPill()
        return AcquireResult(null, id)
    }

    /**
     * For requests that never prompt (reading the screen layout): holds while the person has paused control,
     * notes live activity while control is active, and does nothing when no session exists.
     */
    suspend fun awaitIfPaused(what: String, caller: CallerInfo?): AcquireResult {
        if (pill?.isAttachedToWindow != true || (!paused && SystemClock.elapsedRealtime() >= grantedUntil)) return AcquireResult(null, null)
        if (paused) {
            return if (isDifferentOwner(caller)) AcquireResult(REFUSE_PAUSED_OTHER) else awaitPauseGate(what, caller)
        }
        return if (!isDifferentOwner(caller)) AcquireResult(null, noteActivity(what, caller)) else AcquireResult(null, null)
    }

    /** True when an approved, unpaused control session is on screen for this caller. */
    fun isActiveFor(caller: CallerInfo?): Boolean = isGrantActive() && !paused && !isDifferentOwner(caller)

    /** Shows what the agent is doing in the live feed without extending the grant. */
    fun noteActivity(what: String, caller: CallerInfo?): Long? {
        if (pill?.isAttachedToWindow != true) return null
        mergeCaller(caller)
        val id = record(what, caller?.reason, ActionStatus.RUNNING)
        currentAction = what
        refreshPill()
        return id
    }

    fun finishAction(actionId: Long?, ok: Boolean) {
        if (actionId == null) return
        setStatus(actionId, if (ok) ActionStatus.DONE else ActionStatus.FAILED)
        refreshPill()
    }

    fun statusSnapshot(context: Context): JSONObject {
        val active = isGrantActive()
        fun live(value: () -> Any?): Any = (if (active) value() else null) ?: JSONObject.NULL
        return JSONObject()
            .put("active", active)
            .put("paused", active && paused)
            .put("callerTitle", live { whoTitle(context, activeCaller) })
            .put("callerMeta", live { metaLine(context, activeCaller) })
            .put("threadId", live { activeCaller?.threadId })
            .put("environmentId", live { activeCaller?.environmentId })
            .put("reason", live { currentReason })
            .put("currentAction", live { currentAction })
            .put("waitingAction", live { waitingAction })
            .put("actionCount", if (active) actionCount else 0)
            .put("expiresInMs", if (active) (grantedUntil - SystemClock.elapsedRealtime()).coerceAtLeast(0L) else 0L)
    }

    /** Denies an open prompt, otherwise ends the session. False when there was nothing to stop. */
    fun stopFromHost(): Boolean {
        pending?.let {
            it.complete(false)
            return true
        }
        if (!isGrantActive() && pill == null) return false
        stop()
        return true
    }

    fun setPausedFromHost(shouldPause: Boolean): Boolean {
        if (!isGrantActive()) return false
        if (shouldPause) pause() else resume()
        return true
    }

    /** The service's windows die with it; never leave a grant without its Stop pill. */
    fun serviceGone() {
        pending?.complete(false)
        pending = null
        pauseGate?.complete(false)
        pauseGate = null
        prompt = null
        pill = null
        grantedUntil = 0L
        main.removeCallbacks(expire)
        main.removeCallbacks(pauseExpire)
        clearSession()
    }

    private fun clearSession() {
        paused = false
        expanded = false
        activeCaller = null
        activeOwnerKey = null
        currentAction = null
        waitingAction = null
        waitingId = null
        currentReason = null
        actionHistory.clear()
        actionCount = 0
    }

    private fun isGrantActive() = SystemClock.elapsedRealtime() < grantedUntil && pill?.isAttachedToWindow == true

    private fun isDifferentOwner(incoming: CallerInfo?): Boolean {
        val incomingKey = incoming?.ownerKey()
        return activeOwnerKey != null && incomingKey != null && activeOwnerKey != incomingKey
    }

    private fun mergeCaller(caller: CallerInfo?) {
        if (caller == null) return
        val old = activeCaller
        activeCaller = if (old == null) caller else CallerInfo(
            threadId = caller.threadId ?: old.threadId,
            threadTitle = caller.threadTitle ?: old.threadTitle,
            environmentId = caller.environmentId ?: old.environmentId,
            environmentName = caller.environmentName ?: old.environmentName,
            provider = caller.provider ?: old.provider,
            model = caller.model ?: old.model,
            clientLabel = caller.clientLabel ?: old.clientLabel,
            subagent = caller.subagent || old.subagent,
            reason = caller.reason ?: old.reason,
            isLocalPage = caller.isLocalPage,
        )
        if (activeOwnerKey == null) activeOwnerKey = caller.ownerKey()
        if (!caller.reason.isNullOrBlank()) currentReason = caller.reason
    }

    private fun record(what: String, reason: String?, status: ActionStatus): Long {
        val id = nextActionId++
        val time = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
        actionHistory.add(0, ActionEntry(id, what, reason, time, status))
        while (actionHistory.size > MAX_HISTORY) actionHistory.removeAt(actionHistory.size - 1)
        if (status == ActionStatus.RUNNING) actionCount++
        return id
    }

    private fun setStatus(id: Long, status: ActionStatus) {
        val index = actionHistory.indexOfFirst { it.id == id }
        if (index < 0) return
        val entry = actionHistory[index]
        if (entry.status == ActionStatus.WAITING && status == ActionStatus.RUNNING) actionCount++
        actionHistory[index] = entry.copy(status = status)
    }

    private suspend fun awaitPauseGate(what: String, caller: CallerInfo?): AcquireResult {
        val gate = pauseGate ?: return AcquireResult(REFUSE_STOPPED)
        if (waitingAction != null) return AcquireResult(REFUSE_WAITING)
        waitingAction = what
        val id = record(what, caller?.reason, ActionStatus.WAITING)
        waitingId = id
        refreshPill()
        fun clearWaiting() {
            if (waitingId == id) {
                waitingAction = null
                waitingId = null
            }
        }
        val resumed = try {
            withTimeoutOrNull(PAUSE_WAIT_TIMEOUT_MS) { gate.await() }
        } catch (e: CancellationException) {
            clearWaiting()
            setStatus(id, ActionStatus.BLOCKED)
            refreshPill()
            throw e
        }
        clearWaiting()
        return when (resumed) {
            true -> {
                if (paused) return awaitPauseGate(what, caller)
                if (BbAccessibilityService.instance != null && pill?.isAttachedToWindow == true) {
                    setStatus(id, ActionStatus.RUNNING)
                    mergeCaller(caller)
                    currentAction = what
                    refreshPill()
                    AcquireResult(null, id)
                } else {
                    setStatus(id, ActionStatus.BLOCKED)
                    AcquireResult(REFUSE_STOPPED)
                }
            }
            false -> {
                setStatus(id, ActionStatus.BLOCKED)
                AcquireResult(REFUSE_STOPPED)
            }
            null -> {
                setStatus(id, ActionStatus.BLOCKED)
                refreshPill()
                AcquireResult(REFUSE_STILL_PAUSED)
            }
        }
    }

    private fun extend() {
        grantedUntil = SystemClock.elapsedRealtime() + IDLE_WINDOW_MS
        main.removeCallbacks(expire)
        main.postDelayed(expire, IDLE_WINDOW_MS)
    }

    private fun pause() {
        if (pill?.isAttachedToWindow != true || paused) return
        paused = true
        main.removeCallbacks(expire)
        grantedUntil = SystemClock.elapsedRealtime() + PAUSE_MAX_WINDOW_MS
        main.removeCallbacks(pauseExpire)
        main.postDelayed(pauseExpire, PAUSE_MAX_WINDOW_MS)
        pauseGate = CompletableDeferred()
        refreshPill()
    }

    private fun resume() {
        if (!paused) return
        paused = false
        waitingAction = null
        waitingId = null
        main.removeCallbacks(pauseExpire)
        val gate = pauseGate
        pauseGate = null
        extend()
        refreshPill()
        gate?.complete(true)
    }

    private fun stop() {
        quietUntil = SystemClock.elapsedRealtime() + REFUSAL_COOLDOWN_MS
        revoke()
    }

    private fun revoke() {
        grantedUntil = 0L
        main.removeCallbacks(expire)
        main.removeCallbacks(pauseExpire)
        val gate = pauseGate
        pauseGate = null
        val service = BbAccessibilityService.instance
        pill?.let { view -> service?.let { runCatching { windows(it).removeViewImmediate(view) } } }
        pill = null
        clearSession()
        gate?.complete(false)
    }

    private fun showPrompt(context: Context, what: String, caller: CallerInfo?, answer: CompletableDeferred<Boolean>): Boolean {
        val allow = button(context, R.string.control_consent_allow, Color.rgb(10, 132, 255)) { answer.complete(true) }.apply {
            isEnabled = false
            alpha = 0.5f
            minimumHeight = dp(context, 48)
        }
        val info = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            background = rounded(Color.rgb(44, 44, 46), dp(context, 14))
            setPadding(dp(context, 14), dp(context, 14), dp(context, 14), dp(context, 14))
            addView(label(context, R.string.control_label_from))
            addView(text(context, whoTitle(context, caller), 15f, Color.WHITE).apply { setTypeface(typeface, android.graphics.Typeface.BOLD) })
            metaLine(context, caller)?.let { addView(text(context, it, 12f, MUTED)) }
            addView(label(context, R.string.control_label_action).apply { setPaddingRelative(0, dp(context, 10), 0, 0) })
            addView(text(context, what, 14f, Color.WHITE))
            val reason = caller?.reason
            if (!reason.isNullOrBlank()) {
                addView(label(context, R.string.control_label_why).apply { setPaddingRelative(0, dp(context, 10), 0, 0) })
                addView(text(context, reason, 14f, AMBER_TEXT))
            }
        }
        val card = column(context, 20).apply {
            background = rounded(Color.rgb(28, 28, 30), dp(context, 20))
            isClickable = true
            addView(text(context, context.getString(R.string.control_consent_title), 20f, Color.WHITE).apply {
                setPaddingRelative(0, 0, 0, dp(context, 12))
            })
            addView(info)
            addView(text(context, context.getString(R.string.control_consent_footnote), 12f, MUTED).apply {
                setPaddingRelative(0, dp(context, 12), 0, dp(context, 16))
            })
            addView(LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                addView(button(context, R.string.control_consent_deny, Color.rgb(58, 58, 60)) { answer.complete(false) }.apply {
                    minimumHeight = dp(context, 48)
                }, weighted())
                addView(View(context), LinearLayout.LayoutParams(dp(context, 12), 1))
                addView(allow, weighted())
            })
        }
        val scrim = object : LinearLayout(context) {
            override fun dispatchKeyEvent(event: KeyEvent): Boolean {
                if (event.keyCode == KeyEvent.KEYCODE_BACK && event.action == KeyEvent.ACTION_UP) answer.complete(false)
                return event.keyCode == KeyEvent.KEYCODE_BACK || super.dispatchKeyEvent(event)
            }
        }.apply {
            gravity = Gravity.CENTER
            setBackgroundColor(Color.argb(150, 0, 0, 0))
            setPaddingRelative(dp(context, 24), 0, dp(context, 24), 0)
            setOnClickListener { answer.complete(false) }
            val maxWidth = minOf(context.resources.displayMetrics.widthPixels - dp(context, 48), dp(context, 440))
            addView(card, LinearLayout.LayoutParams(maxWidth, LinearLayout.LayoutParams.WRAP_CONTENT))
        }
        val added = runCatching {
            windows(context).addView(scrim, overlayParams(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT, Gravity.CENTER))
        }.isSuccess
        if (!added) return false
        prompt = scrim
        // A tap already in flight when the card appears must not count as Allow.
        main.postDelayed({
            allow.isEnabled = true
            allow.alpha = 1f
        }, ALLOW_ARM_DELAY_MS)
        return true
    }

    private fun dismissPrompt(context: Context) {
        prompt?.let { runCatching { windows(context).removeViewImmediate(it) } }
        prompt = null
    }

    private fun showPill(context: Context): Boolean {
        val root = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        val width = minOf(context.resources.displayMetrics.widthPixels - dp(context, 24), dp(context, 460))
        val added = runCatching {
            windows(context).addView(
                root,
                overlayParams(width, WindowManager.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply {
                    flags = flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                    y = dp(context, 48)
                },
            )
        }.isSuccess
        if (!added) return false
        pill = root
        buildPill(context, root)
        return true
    }

    private fun refreshPill() {
        val root = pill as? LinearLayout ?: return
        if (!root.isAttachedToWindow) return
        buildPill(root.context, root)
    }

    private fun buildPill(context: Context, root: LinearLayout) {
        root.removeAllViews()
        val caller = activeCaller
        val who = whoTitle(context, caller)
        val chevron = if (expanded) "▴" else "▾"
        val titleColor = if (paused) Color.WHITE else PILL_DARK
        val subColor = if (paused) Color.rgb(200, 200, 205) else Color.rgb(58, 38, 0)
        val first = if (paused) {
            "❚❚ ${context.getString(R.string.control_status_paused)} · $who"
        } else {
            "● $who"
        }
        val second = when {
            paused && waitingAction != null -> context.getString(R.string.control_waiting_prefix, waitingAction)
            paused -> context.getString(R.string.control_paused_hint)
            else -> currentAction ?: context.getString(R.string.control_consent_active)
        }
        val headerRow = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(line(context, first, 13f, titleColor, bold = true), LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            addView(text(context, chevron, 13f, titleColor).apply {
                setTypeface(typeface, android.graphics.Typeface.BOLD)
                setPaddingRelative(dp(context, 4), 0, 0, 0)
            })
        }
        val info = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(context, 48)
            isClickable = true
            setOnClickListener {
                expanded = !expanded
                refreshPill()
            }
            addView(headerRow)
            addView(line(context, second, 12f, if (paused && waitingAction != null) AMBER else subColor))
            val reason = currentReason
            if (!expanded && !reason.isNullOrBlank()) {
                addView(line(context, context.getString(R.string.control_why_inline, reason), 11f, subColor))
            }
        }
        val pauseButton = if (paused) {
            pillButton(context, R.string.control_consent_resume, AMBER, Color.BLACK) { resume() }
        } else {
            pillButton(context, R.string.control_consent_pause, Color.rgb(44, 44, 46), Color.WHITE) { pause() }
        }
        val stopButton = pillButton(context, R.string.control_consent_stop, if (paused) Color.rgb(217, 48, 37) else PILL_DARK, Color.WHITE) { stop() }
        val strokePx = maxOf(1, (1.5f * context.resources.displayMetrics.density).toInt())
        val bar = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            elevation = dp(context, 6).toFloat()
            background = if (paused) {
                rounded(Color.rgb(28, 28, 30), dp(context, 24)).apply { setStroke(strokePx, AMBER) }
            } else {
                rounded(AMBER, dp(context, 24))
            }
            setPaddingRelative(dp(context, 14), dp(context, 4), dp(context, 4), dp(context, 4))
            addView(info, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            addView(pauseButton, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(context, 48)).apply {
                marginStart = dp(context, 8)
            })
            addView(stopButton, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(context, 48)).apply {
                marginStart = dp(context, 6)
            })
        }
        root.addView(bar, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        if (expanded) root.addView(buildDrawer(context, caller, who), LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(context, 6)
        })
    }

    private fun buildDrawer(context: Context, caller: CallerInfo?, who: String): View {
        val statusText = when {
            paused && waitingAction != null -> context.getString(R.string.control_status_waiting_resume)
            paused -> context.getString(R.string.control_status_paused)
            else -> context.getString(R.string.control_status_active)
        }
        val statusLine = listOfNotNull(
            statusText,
            (waitingAction ?: currentAction),
            context.resources.getQuantityString(R.plurals.control_action_count, actionCount, actionCount),
        ).joinToString(" · ")
        val canOpen = caller?.threadId != null && caller.environmentId != null
        return LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            elevation = dp(context, 6).toFloat()
            background = rounded(Color.rgb(28, 28, 30), dp(context, 18)).apply { setStroke(dp(context, 1), Color.rgb(58, 58, 60)) }
            setPadding(dp(context, 14), dp(context, 14), dp(context, 14), dp(context, 14))
            addView(label(context, R.string.control_label_from))
            addView(text(context, who, 14f, Color.WHITE).apply { setTypeface(typeface, android.graphics.Typeface.BOLD) })
            metaLine(context, caller)?.let { addView(text(context, it, 12f, MUTED)) }
            addView(label(context, R.string.control_label_why).apply { setPaddingRelative(0, dp(context, 10), 0, 0) })
            addView(text(context, currentReason?.takeIf { it.isNotBlank() } ?: context.getString(R.string.control_reason_none), 13f, AMBER_TEXT).apply {
                maxLines = 3
                ellipsize = TextUtils.TruncateAt.END
            })
            addView(label(context, R.string.control_label_status).apply { setPaddingRelative(0, dp(context, 10), 0, 0) })
            addView(text(context, statusLine, 13f, Color.WHITE))
            val recent = actionHistory.take(SHOWN_HISTORY)
            if (recent.isNotEmpty()) {
                addView(label(context, R.string.control_label_recent).apply { setPaddingRelative(0, dp(context, 10), 0, 0) })
                recent.forEach { entry ->
                    addView(line(context, "${statusSymbol(entry.status)} ${entry.timeLabel}  ${entry.what}", 12f, Color.WHITE))
                }
            }
            addView(LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPaddingRelative(0, dp(context, 10), 0, 0)
                if (canOpen) {
                    addView(pillButton(context, R.string.control_open_thread, Color.rgb(10, 132, 255), Color.WHITE) { openThread(context) },
                        LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(context, 48)).apply { marginEnd = dp(context, 8) })
                }
                addView(pillButton(context, R.string.control_hide_details, Color.rgb(58, 58, 60), Color.WHITE) {
                    expanded = false
                    refreshPill()
                }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(context, 48)))
            })
        }
    }

    private fun statusSymbol(status: ActionStatus) = when (status) {
        ActionStatus.DONE -> "✓"
        ActionStatus.RUNNING -> "…"
        ActionStatus.WAITING -> "❚❚"
        ActionStatus.FAILED, ActionStatus.BLOCKED -> "✕"
    }

    private fun openThread(context: Context) {
        val caller = activeCaller
        val threadId = caller?.threadId
        val envId = caller?.environmentId
        if (threadId != null && envId != null) {
            val pkg = context.packageName
            val scheme = when {
                pkg.endsWith(".dev") -> "t3code-dev"
                pkg.endsWith(".preview") -> "t3code-preview"
                pkg == "local.t3.lite" -> "t3code-lite"
                else -> "t3code"
            }
            val uri = Uri.parse("$scheme://threads/${Uri.encode(envId)}/${Uri.encode(threadId)}")
            runCatching {
                context.startActivity(
                    Intent(Intent.ACTION_VIEW, uri).setPackage(pkg)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
                )
            }
        }
        expanded = false
        refreshPill()
    }

    private fun whoTitle(context: Context, caller: CallerInfo?): String =
        caller?.threadTitle ?: caller?.clientLabel
            ?: if (caller?.isLocalPage == true) context.getString(R.string.control_local_page) else context.getString(R.string.control_default_agent)

    private fun metaLine(context: Context, caller: CallerInfo?): String? {
        if (caller == null) return null
        val title = whoTitle(context, caller)
        val parts = linkedSetOf<String>()
        caller.model?.let { parts.add(it) }
        caller.provider?.takeIf { !it.equals(caller.model, ignoreCase = true) }?.let { parts.add(it) }
        if (caller.subagent) parts.add(context.getString(R.string.control_subagent))
        caller.environmentName?.takeIf { !it.equals(title, ignoreCase = true) }?.let { parts.add(it) }
        caller.clientLabel?.takeIf { !it.equals(title, ignoreCase = true) && !it.equals(caller.environmentName, ignoreCase = true) }?.let { parts.add(it) }
        return parts.joinToString(" · ").ifEmpty { null }
    }

    private fun overlayParams(width: Int, height: Int, gravity: Int) = WindowManager.LayoutParams(
        width,
        height,
        WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
        PixelFormat.TRANSLUCENT,
    ).also { it.gravity = gravity }

    private fun windows(context: Context) = context.getSystemService(WindowManager::class.java)

    private fun column(context: Context, paddingDp: Int) = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        val p = dp(context, paddingDp)
        setPaddingRelative(p, p, p, p)
    }

    private fun text(context: Context, value: String, sizeSp: Float, color: Int) = TextView(context).apply {
        text = value
        setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
        setTextColor(color)
        textAlignment = View.TEXT_ALIGNMENT_VIEW_START
    }

    private fun line(context: Context, value: String, sizeSp: Float, color: Int, bold: Boolean = false) =
        text(context, value, sizeSp, color).apply {
            isSingleLine = true
            ellipsize = TextUtils.TruncateAt.END
            if (bold) setTypeface(typeface, android.graphics.Typeface.BOLD)
        }

    private fun label(context: Context, res: Int) = text(context, context.getString(res), 11f, MUTED)

    private fun pillButton(context: Context, label: Int, fill: Int, textColor: Int, onClick: () -> Unit) =
        button(context, label, fill, onClick).apply {
            setTextColor(textColor)
            isSingleLine = true
            minimumHeight = dp(context, 48)
            minHeight = dp(context, 48)
            height = dp(context, 48)
            minWidth = 0
            minimumWidth = 0
            setPaddingRelative(dp(context, 12), 0, dp(context, 12), 0)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        }

    private fun button(context: Context, label: Int, color: Int, onClick: () -> Unit) = Button(context).apply {
        setText(label)
        isAllCaps = false
        setTextColor(Color.WHITE)
        background = rounded(color, dp(context, 14))
        setOnClickListener { onClick() }
    }

    private fun weighted() = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)

    private fun rounded(color: Int, radius: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = radius.toFloat()
    }

    private fun dp(context: Context, value: Int) =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), context.resources.displayMetrics).toInt()

    private val AMBER = Color.rgb(255, 159, 10)
    private val AMBER_TEXT = Color.rgb(255, 213, 128)
    private val MUTED = Color.rgb(174, 174, 178)
    private val PILL_DARK = Color.rgb(17, 17, 17)
}
