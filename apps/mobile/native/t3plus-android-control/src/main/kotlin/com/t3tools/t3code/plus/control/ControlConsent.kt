package com.t3tools.t3code.plus.control

import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.TypedValue
import android.view.Gravity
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

    private val main = Handler(Looper.getMainLooper())
    private var grantedUntil = 0L
    private var pending: CompletableDeferred<Boolean>? = null
    private var prompt: View? = null
    private var pill: View? = null
    private val expire = Runnable { revoke() }

    /** Null when control may go ahead; otherwise the refusal to return to the agent. */
    suspend fun require(what: String): String? {
        val service = BbAccessibilityService.instance
            ?: return "T3Code+ needs its accessibility service to ask the person before controlling the phone: ask with requestSpecial accessibility"
        if (SystemClock.elapsedRealtime() < grantedUntil && pill != null) {
            extend()
            return null
        }
        val answer = pending ?: CompletableDeferred<Boolean>().also {
            pending = it
            showPrompt(service, what, it)
        }
        val approved = withTimeoutOrNull(ANSWER_TIMEOUT_MS) { answer.await() } ?: false
        if (pending === answer) {
            pending = null
            dismissPrompt(service)
        }
        if (!approved) return "The person did not allow controlling the phone"
        if (pill == null) showPill(service)
        extend()
        return null
    }

    private fun extend() {
        grantedUntil = SystemClock.elapsedRealtime() + IDLE_WINDOW_MS
        main.removeCallbacks(expire)
        main.postDelayed(expire, IDLE_WINDOW_MS)
    }

    private fun revoke() {
        grantedUntil = 0L
        main.removeCallbacks(expire)
        val service = BbAccessibilityService.instance
        pill?.let { view -> service?.let { runCatching { windows(it).removeView(view) } } }
        pill = null
    }

    private fun showPrompt(context: Context, what: String, answer: CompletableDeferred<Boolean>) {
        val card = column(context, 24).apply {
            background = rounded(Color.rgb(28, 28, 30), dp(context, 20))
            addView(text(context, context.getString(R.string.control_consent_title), 20f, Color.WHITE))
            addView(text(context, context.getString(R.string.control_consent_body, what), 15f, Color.rgb(200, 200, 205)).apply {
                setPadding(0, dp(context, 8), 0, dp(context, 20))
            })
            addView(LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                addView(button(context, R.string.control_consent_deny, Color.rgb(58, 58, 60)) { answer.complete(false) }, weighted())
                addView(View(context), LinearLayout.LayoutParams(dp(context, 12), 1))
                addView(button(context, R.string.control_consent_allow, Color.rgb(10, 132, 255)) { answer.complete(true) }, weighted())
            })
        }
        val scrim = LinearLayout(context).apply {
            gravity = Gravity.CENTER
            setBackgroundColor(Color.argb(150, 0, 0, 0))
            setPadding(dp(context, 24), 0, dp(context, 24), 0)
            addView(card, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        }
        prompt = scrim
        windows(context).addView(scrim, overlayParams(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT, Gravity.CENTER))
    }

    private fun dismissPrompt(context: Context) {
        prompt?.let { runCatching { windows(context).removeView(it) } }
        prompt = null
    }

    private fun showPill(context: Context) {
        val view = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = rounded(Color.rgb(255, 159, 10), dp(context, 18))
            setPadding(dp(context, 14), dp(context, 6), dp(context, 6), dp(context, 6))
            addView(text(context, context.getString(R.string.control_consent_active), 13f, Color.BLACK))
            addView(button(context, R.string.control_consent_stop, Color.BLACK) { revoke() }.apply {
                minHeight = 0
                minimumHeight = 0
                setPadding(dp(context, 12), dp(context, 4), dp(context, 12), dp(context, 4))
            }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                marginStart = dp(context, 10)
            })
        }
        pill = view
        windows(context).addView(
            view,
            overlayParams(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply {
                flags = flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                y = dp(context, 48)
            },
        )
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
