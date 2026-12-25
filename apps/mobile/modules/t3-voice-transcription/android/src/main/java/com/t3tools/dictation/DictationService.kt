package com.t3tools.dictation

import android.Manifest
import android.annotation.TargetApi
import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.inputmethodservice.InputMethodService
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.text.TextUtils
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager.LayoutParams
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import android.widget.FrameLayout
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

// Only the fragment produced by this session is composed. Never read the surrounding editor.
internal class DictationDraft(
  val connection: InputConnection,
  private val initialStart: Int,
  private val initialEnd: Int,
) {
  private var composing = false
  private var last = ""

  fun preview(text: String) {
    if (initialStart < 0 || initialStart != initialEnd || text == last) return
    if (connection.setComposingText(text, 1)) {
      composing = text.isNotEmpty()
      last = text
    }
  }

  fun finish(text: String) {
    if (text.isNotBlank()) connection.commitText(text, 1)
    else if (composing) connection.commitText("", 1)
    composing = false
  }

  fun stillEditing(start: Int, end: Int, composingStart: Int, composingEnd: Int): Boolean =
    if (composing) composingStart == initialStart && start == end && end == composingEnd
    else start == initialStart && end == initialEnd
}

@TargetApi(33)
class DictationService : InputMethodService() {
  private val main = Handler(Looper.getMainLooper())
  private val inputMethods by lazy { requireNotNull(getSystemService(InputMethodManager::class.java)) }
  private var bubble: View? = null
  private var mic: View? = null
  private var draft: DictationDraft? = null
  private var selectionStart = -1
  private var selectionEnd = -1
  private var ticket: String? = null
  private var panel: Activity? = null
  private var listener: ((String, String) -> Unit)? = null
  private var status: TextView? = null
  private var stop: TextView? = null
  private val timeout = Runnable { unavailable() }

  override fun onCreate() {
    super.onCreate()
    instance = this
  }

  override fun onEvaluateFullscreenMode() = false

  override fun onStartInput(attribute: EditorInfo, restarting: Boolean) {
    end()
    super.onStartInput(attribute, restarting)
    selectionStart = attribute.initialSelStart
    selectionEnd = attribute.initialSelEnd
  }

  override fun onStartInputView(info: EditorInfo, restarting: Boolean) {
    super.onStartInputView(info, restarting)
    mic?.visibility = if (eligible()) View.VISIBLE else View.GONE
  }

  override fun onFinishInputView(finishingInput: Boolean) {
    end()
    super.onFinishInputView(finishingInput)
  }

  override fun onFinishInput() {
    end()
    super.onFinishInput()
  }

  override fun onDestroy() {
    if (instance === this) instance = null
    end()
    super.onDestroy()
  }

  override fun onUpdateSelection(oldStart: Int, oldEnd: Int, newStart: Int, newEnd: Int,
                                 candidatesStart: Int, candidatesEnd: Int) {
    super.onUpdateSelection(oldStart, oldEnd, newStart, newEnd, candidatesStart, candidatesEnd)
    selectionStart = newStart
    selectionEnd = newEnd
    if (draft?.stillEditing(newStart, newEnd, candidatesStart, candidatesEnd) == false) {
      // The app took over the composing span. Never replace text at the new cursor.
      draft = null
      end()
    }
  }

  private fun eligible() = instance === this && currentInputEditorInfo?.let { acceptsDictation(it) } == true &&
    currentInputConnection != null

  // Keep the app at its normal size and pass touches outside the capsule to its editor.
  override fun onComputeInsets(outInsets: Insets) {
    super.onComputeInsets(outInsets)
    val height = window.window?.decorView?.height ?: return
    outInsets.contentTopInsets = height
    outInsets.visibleTopInsets = height
    outInsets.touchableInsets = Insets.TOUCHABLE_INSETS_REGION
    outInsets.touchableRegion.setEmpty()
    val view = bubble?.takeIf { it.isShown } ?: return
    val pos = IntArray(2)
    view.getLocationInWindow(pos)
    outInsets.touchableRegion.set(pos[0], pos[1], pos[0] + view.width, pos[1] + view.height)
  }

  override fun onCreateInputView(): View {
    window.window?.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
    val surface = FrameLayout(this)
    val bar = LinearLayout(this).apply {
      background = pill(0xff172332.toInt())
      elevation = dp(4).toFloat()
      setPadding(dp(4), dp(4), dp(4), dp(4))
    }
    bubble = bar
    val height = (resources.displayMetrics.heightPixels * 0.72f).toInt()
    surface.minimumHeight = height
    surface.addView(bar, FrameLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT,
      Gravity.END or Gravity.BOTTOM).apply { setMargins(dp(12), dp(12), dp(12), dp(24)) })
    fun button(icon: Int, label: Int, action: () -> Unit) = ImageButton(this).apply {
      setImageResource(icon)
      contentDescription = getString(label)
      setPadding(0, 0, 0, 0)
      setBackgroundColor(Color.TRANSPARENT)
      setOnClickListener { if (bubble === bar) action() }
      bar.addView(this, dp(48), dp(48))
    }
    button(DictationDrawables.t3_dictation_keyboard, DictationStrings.t3_dictation_keyboard) {
      if (!switchToPreviousInputMethod()) inputMethods.showInputMethodPicker()
    }.setOnLongClickListener { inputMethods.showInputMethodPicker(); true }
    val record = button(DictationDrawables.t3_dictation_mic, DictationStrings.t3_dictation) {
      launch()
    }
    mic = record
    record.background = pill(0xff255cb0.toInt())
    var downX = 0f
    var downY = 0f
    var initialX = 0f
    var initialY = 0f
    var dragging = false
    val slop = ViewConfiguration.get(this).scaledTouchSlop
    record.setOnTouchListener { view, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downX = event.rawX
          downY = event.rawY
          initialX = bar.x
          initialY = bar.y
          dragging = false
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = event.rawX - downX
          val dy = event.rawY - downY
          if (dx * dx + dy * dy > slop * slop) dragging = true
          if (dragging) {
            bar.x = (initialX + dx).coerceIn(0f, (surface.width - bar.width).coerceAtLeast(0).toFloat())
            bar.y = (initialY + dy).coerceIn(0f, (surface.height - bar.height).coerceAtLeast(0).toFloat())
            surface.requestLayout()
          }
        }
        MotionEvent.ACTION_UP -> if (!dragging) view.performClick()
      }
      true
    }
    return surface
  }

  private fun launch() {
    if (ticket != null || !eligible()) return
    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      unavailable()
      return
    }
    val id = UUID.randomUUID().toString()
    val connection = currentInputConnection ?: return
    // Replacing a selection in a preview would lose the selected text on cancellation.
    draft = DictationDraft(connection, selectionStart, selectionEnd)
    ticket = id
    bubble?.visibility = View.INVISIBLE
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

  private fun end(result: String = "") {
    main.removeCallbacks(timeout)
    val id = ticket
    ticket = null
    val pending = draft
    draft = null
    if (pending != null && pending.connection === currentInputConnection) pending.finish(result)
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
    if (!eligible() || draft?.connection !== currentInputConnection) return end()
    if (!hostAvailable) return unavailable()
    val bounds = activity.windowManager.currentWindowMetrics.bounds
    val width = minOf(dp(300), (bounds.width() - dp(16)).coerceAtLeast(dp(104)))
    val position = IntArray(2)
    bubble?.getLocationOnScreen(position)
    val dx = position[0] - bounds.centerX() + (bubble?.width ?: 0) / 2
    val dy = position[1] - bounds.centerY() + dp(28)
    val limit = ((bounds.width() - width) / 2 - dp(8)).coerceAtLeast(0)
    activity.window.apply {
      addFlags(PANEL_FLAGS or LayoutParams.FLAG_SECURE or LayoutParams.FLAG_KEEP_SCREEN_ON)
      setLayout(width, dp(56))
      setGravity(Gravity.CENTER)
      attributes = attributes.apply {
        x = dx.coerceIn(-limit, limit)
        y = dy
      }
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
    if (!eligible() || draft?.connection !== currentInputConnection) return end()
    listener = next ?: return
    listener?.invoke(id, "start")
  }

  private fun render(id: String, phase: String, value: String) {
    if (ticket != id) return
    if (!eligible() || draft?.connection !== currentInputConnection) return end()
    main.removeCallbacks(timeout)
    when (phase) {
      "idle" -> end(value)
      "draft" -> {
        draft?.preview(value)
        status?.text = value.takeLast(160)
        main.postDelayed(timeout, 600000)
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
