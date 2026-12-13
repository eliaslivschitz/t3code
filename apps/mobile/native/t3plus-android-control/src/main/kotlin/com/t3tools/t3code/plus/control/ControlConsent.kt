package com.t3tools.t3code.plus.control

import android.app.KeyguardManager
import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The person approves agent control of the phone UI on an overlay above every app.
 * Approval lasts while the agent keeps acting; Deny, Stop, or no answer means no control.
 * Runs on the main thread (BridgeDispatcher's scope).
 */
object ControlConsent {
    private const val ANSWER_TIMEOUT_MS = 45_000L
    private const val IDLE_WINDOW_MS = 120_000L
    private const val REFUSAL_COOLDOWN_MS = 30_000L
    private const val ALLOW_ARM_DELAY_MS = 600L
    private const val OWNER_GESTURE_MS = 1_500L

    private val main = Handler(Looper.getMainLooper())
    private var grantedUntil = 0L
    private var quietUntil = 0L
    private var lastOwnerTouch = 0L
    private var pending: CompletableDeferred<Boolean>? = null
    private var prompt: View? = null
    private var pill: View? = null
    private val expire = Runnable { revoke() }

    /** A page the owner just touched may open apps and links without asking. */
    fun ownerTouched() {
        lastOwnerTouch = SystemClock.uptimeMillis()
    }

    fun ownerJustTouched() = SystemClock.uptimeMillis() - lastOwnerTouch < OWNER_GESTURE_MS

    /** Null when control may go ahead; otherwise the refusal to return to the agent. */
    suspend fun require(what: String): String? {
        val service = BbAccessibilityService.instance
            ?: return "T3Code+ needs its accessibility service to ask the person before controlling the phone: ask with requestSpecial accessibility"
        if (SystemClock.elapsedRealtime() < grantedUntil && pill?.isAttachedToWindow == true) {
            extend()
            return null
        }
        if (service.getSystemService(KeyguardManager::class.java).isKeyguardLocked) {
            return "The phone is locked; the person must unlock it before an agent can control it"
        }
        if (!service.getSystemService(PowerManager::class.java).isInteractive) {
            return "The phone screen is off; the person must wake and unlock it before an agent can control it"
        }
        // A second request must not ride on an approval the person gave for what the card showed.
        if (pending != null) return "The phone is already asking the person about another action; try again after they answer"
        if (SystemClock.elapsedRealtime() < quietUntil) {
            return "The person just refused control of the phone; ask in chat before trying again"
        }
        val answer = CompletableDeferred<Boolean>()
        if (!showPrompt(service, what, answer)) return "Could not show the approval popup on the phone"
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
            return "The person did not allow controlling the phone"
        }
        val live = BbAccessibilityService.instance ?: return "T3Code+ accessibility stopped before control could start"
        if (pill?.isAttachedToWindow != true && !showPill(live)) return "Could not show the control indicator on the phone"
        extend()
        return null
    }

    /** The service's windows die with it; never leave a grant without its Stop pill. */
    fun serviceGone() {
        pending?.complete(false)
        pending = null
        prompt = null
        pill = null
        grantedUntil = 0L
        main.removeCallbacks(expire)
    }

    private fun extend() {
        grantedUntil = SystemClock.elapsedRealtime() + IDLE_WINDOW_MS
        main.removeCallbacks(expire)
        main.postDelayed(expire, IDLE_WINDOW_MS)
    }

    private fun stop() {
        quietUntil = SystemClock.elapsedRealtime() + REFUSAL_COOLDOWN_MS
        revoke()
    }

    private fun revoke() {
        grantedUntil = 0L
        main.removeCallbacks(expire)
        val service = BbAccessibilityService.instance
        pill?.let { view -> service?.let { runCatching { windows(it).removeViewImmediate(view) } } }
        pill = null
    }

    private fun showPrompt(context: Context, what: String, answer: CompletableDeferred<Boolean>): Boolean {
        val allow = button(context, R.string.control_consent_allow, Color.rgb(10, 132, 255)) { answer.complete(true) }.apply {
            isEnabled = false
            alpha = 0.5f
        }
        val card = column(context, 24).apply {
            background = rounded(Color.rgb(28, 28, 30), dp(context, 20))
            isClickable = true
            addView(text(context, context.getString(R.string.control_consent_title), 20f, Color.WHITE))
            addView(text(context, context.getString(R.string.control_consent_body, what), 15f, Color.rgb(200, 200, 205)).apply {
                setPadding(0, dp(context, 8), 0, dp(context, 20))
            })
            addView(LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                addView(button(context, R.string.control_consent_deny, Color.rgb(58, 58, 60)) { answer.complete(false) }, weighted())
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
            setPadding(dp(context, 24), 0, dp(context, 24), 0)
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
        val view = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = rounded(Color.rgb(255, 159, 10), dp(context, 24))
            setPaddingRelative(dp(context, 14), dp(context, 4), dp(context, 4), dp(context, 4))
            addView(text(context, context.getString(R.string.control_consent_active), 13f, Color.BLACK))
            addView(button(context, R.string.control_consent_stop, Color.BLACK) { stop() }.apply {
                minimumHeight = dp(context, 48)
                minHeight = dp(context, 48)
                minWidth = 0
                minimumWidth = 0
                setPadding(dp(context, 16), 0, dp(context, 16), 0)
            }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(context, 48)).apply {
                marginStart = dp(context, 10)
            })
        }
        val added = runCatching {
            windows(context).addView(
                view,
                overlayParams(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply {
                    flags = flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                    y = dp(context, 48)
                },
            )
        }.isSuccess
        if (added) pill = view
        return added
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
        setPadding(p, p, p, p)
    }

    private fun text(context: Context, value: String, sizeSp: Float, color: Int) = TextView(context).apply {
        text = value
        setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
        setTextColor(color)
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
}
