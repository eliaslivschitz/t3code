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
import android.inputmethodservice.InputMethodService
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager.LayoutParams
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import android.widget.FrameLayout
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
  private var bubble: DictationBubble? = null
  private var draft: DictationDraft? = null
  private var selectionStart = -1
  private var selectionEnd = -1
  private var ticket: String? = null
  private var panel: Activity? = null
  private var listener: ((String, String) -> Unit)? = null
  private var controls: DictationBubble? = null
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
    bubble?.primary?.visibility = if (eligible()) View.VISIBLE else View.GONE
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

  // Keep the app at its normal size and pass touches outside the buttons to its editor.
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
    val bar = DictationBubble(this).apply { ready() }
    bubble = bar
    surface.minimumHeight = (resources.displayMetrics.heightPixels * 0.72f).toInt()
    surface.addView(bar, FrameLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT,
      Gravity.END or Gravity.BOTTOM).apply { setMargins(dp(12), dp(12), dp(12), dp(24)) })
    bar.secondary.setOnClickListener {
      if (!switchToPreviousInputMethod()) inputMethods.showInputMethodPicker()
    }
    bar.secondary.setOnLongClickListener { inputMethods.showInputMethodPicker(); true }
    bar.primary.setOnClickListener { if (bubble === bar) launch() }
    allowDragging(bar.primary, bar, surface)
    return surface
  }

  private fun allowDragging(handle: View, bar: View, surface: View) {
    var downX = 0f
    var downY = 0f
    var initialX = 0f
    var initialY = 0f
    var dragging = false
    val slop = ViewConfiguration.get(this).scaledTouchSlop
    handle.setOnTouchListener { view, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downX = event.rawX
          downY = event.rawY
          initialX = bar.x
          initialY = bar.y
          dragging = false
          view.isPressed = true
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = event.rawX - downX
          val dy = event.rawY - downY
          if (dx * dx + dy * dy > slop * slop) dragging = true
          if (dragging) {
            view.isPressed = false
            bar.x = (initialX + dx).coerceIn(0f, (surface.width - bar.width).coerceAtLeast(0).toFloat())
            bar.y = (initialY + dy).coerceIn(0f, (surface.height - bar.height).coerceAtLeast(0).toFloat())
            surface.requestLayout()
            panel?.let { positionPanel(it, bar) }
          }
        }
        MotionEvent.ACTION_CANCEL -> view.isPressed = false
        MotionEvent.ACTION_UP -> {
          view.isPressed = false
          if (!dragging) view.performClick()
        }
      }
      true
    }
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
    controls = null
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
    val anchor = bubble?.takeIf { it.isLaidOut } ?: return end()
    val surface = anchor.parent as? View ?: return end()
    activity.window.addFlags(PANEL_FLAGS or LayoutParams.FLAG_SECURE or LayoutParams.FLAG_KEEP_SCREEN_ON)
    activity.window.setGravity(Gravity.CENTER)
    positionPanel(activity, anchor)
    val buttons = DictationBubble(activity)
    controls = buttons
    buttons.recording(false, getString(DictationStrings.t3_dictation))
    buttons.secondary.setOnClickListener { if (ticket == id && panel === activity) end() }
    buttons.primary.setOnClickListener {
      if (ticket == id && panel === activity && buttons.primary.isEnabled) {
        buttons.recording(false, getString(DictationStrings.t3_dictation))
        listener?.invoke(id, "stop")
      }
    }
    allowDragging(buttons.primary, anchor, surface)
    activity.addContentView(buttons, android.view.ViewGroup.LayoutParams(anchor.width, anchor.height))
    connect()
  }

  private fun positionPanel(activity: Activity, anchor: View) {
    val bounds = activity.windowManager.currentWindowMetrics.bounds
    val position = IntArray(2)
    anchor.getLocationOnScreen(position)
    activity.window.attributes = activity.window.attributes.apply {
      width = anchor.width
      height = anchor.height
      x = position[0] - bounds.centerX() + width / 2
      y = position[1] - bounds.centerY() + height / 2
    }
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
        main.postDelayed(timeout, 600000)
      }
      "error" -> {
        if (value.isBlank()) return unavailable()
        Toast.makeText(this, value, Toast.LENGTH_LONG).show()
        end()
      }
      else -> {
        controls?.recording(phase == "recording", value)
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

    internal fun startFromAssist(): Boolean {
      val service = instance ?: return false
      if (service.ticket != null) return true
      if (!service.isInputViewShown || service.bubble?.primary?.isShown != true ||
        !service.eligible()) return false
      service.launch()
      return true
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
