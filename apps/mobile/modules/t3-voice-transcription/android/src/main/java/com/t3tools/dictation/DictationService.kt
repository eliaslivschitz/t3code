package com.t3tools.dictation

import android.Manifest
import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.InputMethod
import android.annotation.TargetApi
import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.view.accessibility.AccessibilityEvent
import android.view.inputmethod.EditorInfo
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import java.util.UUID

internal fun Context.acceptsDictation(info: EditorInfo): Boolean {
  if (info.packageName.isNullOrBlank() || info.packageName == packageName) return false
  val keyguard = getSystemService(KeyguardManager::class.java) ?: return false
  if (keyguard.isDeviceLocked || keyguard.isKeyguardLocked) return false
  if (info.inputType and InputType.TYPE_MASK_CLASS != InputType.TYPE_CLASS_TEXT) return false
  return when (info.inputType and InputType.TYPE_MASK_VARIATION) {
    InputType.TYPE_TEXT_VARIATION_PASSWORD, InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
    InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD -> false
    else -> true
  }
}

private fun Context.dp(value: Int) = (value * resources.displayMetrics.density).toInt()
private fun pill(color: Int) = GradientDrawable().apply {
  cornerRadius = 1000f
  setColor(color)
}

private const val PANEL_FLAGS = LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_NOT_TOUCH_MODAL

// The service owns the editor. Only a tap can issue a ticket, and only that editor can redeem it.
@TargetApi(33)
class DictationService : AccessibilityService() {
  private val main = Handler(Looper.getMainLooper())
  private val overlayManager by lazy { requireNotNull(getSystemService(WindowManager::class.java)) }
  private var offset = 0
  private var bubble: ImageButton? = null
  private var ticket: String? = null
  private var panel: Activity? = null
  private var listener: ((String, String) -> Unit)? = null
  private var status: TextView? = null
  private var stop: TextView? = null
  private val timeout = Runnable { unavailable() }

  override fun onCreateInputMethod(): InputMethod = object : InputMethod(this) {
    override fun onStartInput(attribute: EditorInfo, restarting: Boolean) {
      clearEditor()
      showButton()
    }

    override fun onFinishInput() = clearEditor()
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) = Unit
  override fun onInterrupt() = clearEditor()

  override fun onServiceConnected() {
    instance = this
    showButton()
  }

  override fun onDestroy() {
    if (instance === this) instance = null
    clearEditor()
    super.onDestroy()
  }

  private fun eligible() = instance === this &&
    inputMethod?.currentInputEditorInfo?.let { acceptsDictation(it) } == true &&
    inputMethod?.currentInputConnection != null

  private fun showButton() {
    if (ticket != null || bubble != null || !eligible()) return
    val button = ImageButton(this).apply {
      setImageResource(DictationDrawables.t3_dictation_mic)
      contentDescription = getString(DictationStrings.t3_dictation)
      background = pill(0xff263647.toInt())
      elevation = dp(4).toFloat()
      setPadding(0, 0, 0, 0)
      setOnClickListener { if (bubble === this) launch() }
    }
    val params = LayoutParams(dp(48), dp(48), LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
      PANEL_FLAGS, PixelFormat.TRANSLUCENT).apply {
      gravity = Gravity.END or Gravity.CENTER_VERTICAL
      x = dp(8)
      y = offset
    }
    var downY = 0f
    var initialOffset = 0
    var dragging = false
    val slop = ViewConfiguration.get(this).scaledTouchSlop
    button.setOnTouchListener { view, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downY = event.rawY
          initialOffset = offset
          dragging = false
        }
        MotionEvent.ACTION_MOVE -> {
          val delta = (event.rawY - downY).toInt()
          if (kotlin.math.abs(delta) > slop) dragging = true
          if (dragging && view.isAttachedToWindow) {
            val limit = (overlayManager.currentWindowMetrics.bounds.height() / 2 - dp(60)).coerceAtLeast(0)
            offset = (initialOffset + delta).coerceIn(-limit, limit)
            params.y = offset
            overlayManager.updateViewLayout(view, params)
          }
        }
        MotionEvent.ACTION_UP -> if (!dragging) view.performClick()
      }
      true
    }
    try {
      overlayManager.addView(button, params)
      bubble = button
    } catch (_: WindowManager.BadTokenException) {
      // The service was unbound between focus and attachment.
    }
  }

  private fun launch() {
    if (ticket != null || !eligible()) return
    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      unavailable()
      return
    }
    val id = UUID.randomUUID().toString()
    ticket = id
    bubble?.visibility = View.GONE
    main.postDelayed(timeout, 15000)
    try {
      startActivity(Intent(this, DictationActivity::class.java).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION)
        putExtra("ticket", id)
      })
    } catch (_: SecurityException) {
      unavailable()
    }
  }

  private fun unavailable() {
    Toast.makeText(this, DictationStrings.t3_dictation_unavailable, Toast.LENGTH_LONG).show()
    end()
  }

  private fun clearEditor() {
    bubble?.let { overlayManager.removeViewImmediate(it) }
    bubble = null
    end()
  }

  private fun end() {
    main.removeCallbacks(timeout)
    val id = ticket
    ticket = null
    if (id != null) listener?.invoke(id, "cancel")
    listener = null
    status = null
    stop = null
    panel?.finish()
    panel = null
    bubble?.visibility = View.VISIBLE
  }

  private fun attach(activity: Activity, hostAvailable: Boolean) {
    val id = ticket
    if (id == null || activity.intent.getStringExtra("ticket") != id) {
      activity.finish()
      return
    }
    panel = activity
    if (!eligible()) return clearEditor()
    if (!hostAvailable) return unavailable()
    val width = minOf(dp(300), (overlayManager.currentWindowMetrics.bounds.width() - dp(16)).coerceAtLeast(dp(104)))
    activity.window.apply {
      addFlags(PANEL_FLAGS or LayoutParams.FLAG_SECURE or LayoutParams.FLAG_KEEP_SCREEN_ON)
      setLayout(width, dp(56))
      setGravity(Gravity.END or Gravity.CENTER_VERTICAL)
      attributes = attributes.apply { x = dp(8); y = offset }
    }
    val row = LinearLayout(activity).apply {
      gravity = Gravity.CENTER_VERTICAL
      background = pill(0xff172332.toInt())
    }
    fun control(symbol: String, description: Int, action: () -> Unit) = TextView(activity).apply {
      text = symbol
      textSize = 23f
      setTextColor(Color.WHITE)
      gravity = Gravity.CENTER
      contentDescription = getString(description)
      setOnClickListener { if (ticket == id && panel === activity) action() }
      row.addView(this, dp(52), dp(52))
    }
    control("×", android.R.string.cancel) { end() }
    status = TextView(activity).apply {
      text = "…"
      textSize = 15f
      setTextColor(Color.WHITE)
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.START
      row.addView(this, LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
    }
    stop = control("■", DictationStrings.t3_dictation_stop) {
      stop?.visibility = View.INVISIBLE
      listener?.invoke(id, "stop")
    }.apply {
      visibility = View.INVISIBLE
      setTextColor(0xffff756d.toInt())
    }
    activity.addContentView(row, android.view.ViewGroup.LayoutParams(width, dp(56)))
    connect()
  }

  private fun connect(next: ((String, String) -> Unit)? = receiver) {
    val id = ticket ?: return
    if (panel == null || listener != null) return
    if (!eligible()) return clearEditor()
    listener = next ?: return
    listener?.invoke(id, "start")
  }

  private fun render(id: String, phase: String, value: String) {
    if (ticket != id) return
    if (!eligible()) return clearEditor()
    main.removeCallbacks(timeout)
    when (phase) {
      "idle" -> {
        if (value.isNotBlank()) inputMethod?.currentInputConnection?.commitText(value, 1, null)
        end()
      }
      "error" -> {
        if (value.isBlank()) return unavailable()
        Toast.makeText(this, value, Toast.LENGTH_LONG).show()
        end()
      }
      else -> {
        status?.text = value
        stop?.visibility = if (phase == "recording") View.VISIBLE else View.INVISIBLE
        main.postDelayed(timeout, if (phase == "recording") 600000 else 90000)
      }
    }
  }

  companion object {
    private var instance: DictationService? = null
    private var receiver: ((String, String) -> Unit)? = null

    fun listen(next: ((String, String) -> Unit)?, ticket: String? = null) {
      // Nitro listens across panels. A React root belongs to exactly one editor, even during teardown.
      if (ticket == null) receiver = next
      instance?.let {
        if (ticket != null && it.ticket != ticket) return
        if (next != null) it.connect(next)
        else if (it.listener != null) it.end()
      }
    }

    fun show(activity: Activity, hostAvailable: Boolean = true) =
      instance?.attach(activity, hostAvailable) ?: activity.finish()
    fun close(activity: Activity) {
      instance?.takeIf { it.panel === activity }?.end()
    }

    fun update(id: String, phase: String, value: String) {
      instance?.render(id, phase, value)
    }
  }
}
