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
import android.widget.Toast
import java.util.UUID

internal fun Context.acceptsDictation(info: EditorInfo): Boolean {
  if (info.packageName.isNullOrBlank() || info.packageName == packageName) return false
  val keyguard = getSystemService(KeyguardManager::class.java) ?: return false
  if (keyguard.isDeviceLocked || keyguard.isKeyguardLocked) return false
  return info.inputType and InputType.TYPE_MASK_CLASS == InputType.TYPE_CLASS_TEXT && !info.asksForPassword()
}

internal fun EditorInfo.asksForPassword(): Boolean {
  val variation = inputType and InputType.TYPE_MASK_VARIATION
  return when (inputType and InputType.TYPE_MASK_CLASS) {
    InputType.TYPE_CLASS_TEXT -> variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
      variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD ||
      variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD
    InputType.TYPE_CLASS_NUMBER -> variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
    else -> false
  }
}

/** What the assist gesture finds in front of it. T3 only knows a field that its own keyboard serves. */
internal enum class AssistField { NONE, TEXT, PASSWORD }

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

/** Allows T3 Plus's floating overlay (alongside any keyboard) to share DictationActivity and the JS pipeline. */
interface DictationHost {
  fun ownsTicket(ticket: String?): Boolean
  fun show(activity: Activity, hostAvailable: Boolean)
  fun close(activity: Activity)
  fun listen(next: ((String, String) -> Unit)?, ticket: String?)
  fun update(id: String, phase: String, value: String)
  fun startFromAssist(): Boolean = false
  val dictating: Boolean get() = false
  fun canStartFromAssist(): Boolean = false
  fun stopFromAssist() {}
}

@TargetApi(33)
class DictationService : InputMethodService() {
  private val main = Handler(Looper.getMainLooper())
  private val inputMethods by lazy { requireNotNull(getSystemService(InputMethodManager::class.java)) }
  private var bubble: DictationBubble? = null
  private var keyboard: KeyboardSurface? = null
  private var draft: DictationDraft? = null
  private var selectionStart = -1
  private var selectionEnd = -1
  private var ticket: String? = null
  private var panel: Activity? = null
  private var listener: ((String, String) -> Unit)? = null
  private var controls: DictationBubble? = null
  private var recorded = false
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
    keyboard?.start(info, eligible())
  }

  override fun onFinishInputView(finishingInput: Boolean) {
    end()
    keyboard?.finish()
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

  override fun onComputeInsets(outInsets: Insets) {
    super.onComputeInsets(outInsets)
    keyboard?.insets(outInsets, window.window?.decorView?.height ?: return)
  }

  override fun onCreateInputView(): View {
    window.window?.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
    val bar = DictationBubble(this).apply { ready() }
    bubble = bar
    val surface = KeyboardSurface(this, bar, { if (bubble === bar) launch() }, inputMethods::showInputMethodPicker)
    keyboard = surface
    bar.secondary.contentDescription = getString(DictationStrings.t3_key_open)
    bar.secondary.setOnClickListener { surface.expand() }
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
    recorded = false
    keyboard?.setRecording(true)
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

  /** Like the stop button. Before the first word there is nothing to finish, and after it nothing to cancel. */
  private fun stop() {
    val button = controls?.primary
    if (button?.isEnabled == true) button.performClick() else if (!recorded) end()
  }

  private fun takesAssist() = isInputViewShown && keyboard?.microphoneShown == true && eligible()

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
    keyboard?.setRecording(false)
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
        if (phase == "recording") recorded = true
        controls?.recording(phase == "recording", value)
        main.postDelayed(timeout, if (phase == "recording") 600000 else 90000)
      }
    }
  }

  companion object {
    private var instance: DictationService? = null
    private var receiver: ((String, String) -> Unit)? = null
    private var externalHost: DictationHost? = null

    fun registerHost(host: DictationHost?) {
      externalHost = host
    }

    fun activityIntent(context: Context, ticket: String): Intent =
      Intent(context, DictationActivity::class.java).apply {
        addFlags(
          Intent.FLAG_ACTIVITY_NEW_TASK or
            Intent.FLAG_ACTIVITY_NO_ANIMATION or
            Intent.FLAG_ACTIVITY_NO_USER_ACTION,
        )
        putExtra("ticket", ticket)
      }

    fun listen(next: ((String, String) -> Unit)?, ticket: String? = null) {
      // Nitro listens across panels. A React root belongs to exactly one editor, even during teardown.
      if (ticket == null) receiver = next
      val ime = instance
      if (ime != null && (ticket == null || ime.ticket == ticket)) {
        if (next != null) ime.connect(next)
        else if (ime.listener != null) ime.end()
      }
      val host = externalHost
      if (host != null && (ticket == null || host.ownsTicket(ticket))) {
        host.listen(next, ticket)
      }
    }

    internal fun startFromAssist(): Boolean {
      val service = instance
      if (service != null) {
        if (service.ticket != null) return true
        if (service.takesAssist()) {
          service.launch()
          return true
        }
      }
      return externalHost?.startFromAssist() == true
    }

    internal val dictating get() = instance?.ticket != null || externalHost?.dictating == true

    internal fun stopFromAssist() {
      val service = instance
      if (service?.ticket != null) service.stop() else externalHost?.stopFromAssist()
    }

    internal fun assistField(): AssistField {
      val service = instance
      if (service?.isInputViewShown == true && service.currentInputEditorInfo?.asksForPassword() == true) {
        return AssistField.PASSWORD
      }
      val ready = service?.takesAssist() == true || externalHost?.canStartFromAssist() == true
      return if (ready) AssistField.TEXT else AssistField.NONE
    }

    fun show(activity: Activity, hostAvailable: Boolean = true) {
      val id = activity.intent.getStringExtra("ticket")
      val ime = instance
      if (ime != null && id != null && ime.ticket == id) {
        ime.attach(activity, hostAvailable)
        return
      }
      val host = externalHost
      if (host != null && host.ownsTicket(id)) {
        host.show(activity, hostAvailable)
        return
      }
      activity.finish()
    }

    fun close(activity: Activity) {
      val ime = instance
      if (ime?.panel === activity) {
        ime.end()
        return
      }
      externalHost?.close(activity)
    }

    fun update(id: String, phase: String, value: String) {
      val ime = instance
      if (ime != null && ime.ticket == id) {
        ime.render(id, phase, value)
        return
      }
      val host = externalHost
      if (host != null && host.ownsTicket(id)) {
        host.update(id, phase, value)
      }
    }
  }
}
