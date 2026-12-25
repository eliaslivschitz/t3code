package com.t3tools.dictation

import android.annotation.TargetApi
import android.content.Context
import android.graphics.Rect
import android.inputmethodservice.InputMethodService
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.FrameLayout
import kotlin.math.roundToInt

// A Fold can reuse the same logical display ID for both panels. Maximum bounds also
// distinguish rotations without creating profiles for individual split-screen windows.
internal class KeyboardLayout(context: Context, screen: Rect) {
  private val prefs = context.getSharedPreferences(
    "t3-keyboard-${screen.width()}x${screen.height()}", Context.MODE_PRIVATE
  )
  private val density = context.resources.displayMetrics.density
  private fun px(dp: Int) = (dp * density).roundToInt()

  var expanded = prefs.getBoolean("expanded", false)
  var floating = prefs.getBoolean("floating", false)
  var opacity = prefs.getInt("opacity", 100)
  private var width = prefs.getInt("width", minOf(380, (screen.width() * 0.88f / density).roundToInt()))
  private var height = prefs.getInt("height", if (screen.width() > screen.height()) 220 else 270)
  private var dockHeight = prefs.getInt("dockHeight", height)
  private var x = prefs.getFloat("x", 0.5f)
  private var y = prefs.getFloat("y", 0.92f)

  fun save() {
    prefs.edit().putBoolean("expanded", expanded).putBoolean("floating", floating)
      .putInt("opacity", opacity).putInt("width", width).putInt("height", height)
      .putInt("dockHeight", dockHeight).putFloat("x", x).putFloat("y", y).apply()
  }

  fun bounds(w: Int, h: Int): Rect {
    val bw = if (floating) px(width).coerceIn(minOf(px(280), w), w) else w
    val bh = px(if (floating) height else dockHeight).coerceIn(minOf(px(190), h), h)
    val left = if (floating) ((w - bw) * x).roundToInt() else 0
    val top = if (floating) ((h - bh) * y).roundToInt() else h - bh
    return Rect(left, top, left + bw, top + bh)
  }

  fun drag(start: Rect, w: Int, h: Int, dx: Int, dy: Int, resize: Boolean) {
    if (resize) {
      val newHeight = (start.height() - dy).coerceIn(minOf(px(190), start.bottom), start.bottom)
      if (!floating) {
        dockHeight = (newHeight / density).roundToInt()
        return
      }
      val room = w - start.left
      width = (start.width() + dx).coerceIn(minOf(px(280), room), room).div(density).roundToInt()
      height = (newHeight / density).roundToInt()
    }
    val size = bounds(w, h)
    val left = if (resize) start.left else start.left + dx
    val top = if (resize) start.bottom - size.height() else start.top + dy
    if (w > size.width()) x = (left.toFloat() / (w - size.width())).coerceIn(0f, 1f)
    if (h > size.height()) y = (top.toFloat() / (h - size.height())).coerceIn(0f, 1f)
  }
}

@TargetApi(33)
internal class KeyboardSurface(
  private val service: InputMethodService,
  private val bubble: DictationBubble,
  dictate: () -> Unit,
  picker: () -> Unit,
) : FrameLayout(service) {
  private val windows = requireNotNull(service.getSystemService(WindowManager::class.java))
  private var layout = KeyboardLayout(service, windows.maximumWindowMetrics.bounds)
  private val keys = TypingKeyboard(service, dictate, picker, ::toggleDock, ::collapse, ::opacity)
  private var voice = false
  private var recording = false

  init {
    addView(bubble, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT,
      Gravity.END or Gravity.BOTTOM).apply {
      val margin = (12 * resources.displayMetrics.density).roundToInt()
      setMargins(margin, margin, margin, margin * 2)
    })
    addView(keys, LayoutParams(0, 0, Gravity.TOP or Gravity.LEFT))
    drag(keys.grip, false)
    drag(keys.resize, true)
  }

  fun start(info: EditorInfo, canDictate: Boolean) {
    layout = KeyboardLayout(service, windows.maximumWindowMetrics.bounds)
    voice = canDictate
    keys.start(info, voice)
    update()
  }

  val microphoneShown get() = bubble.primary.isShown || keys.mic.isShown

  fun finish() = keys.stopRepeating()

  fun expand() {
    layout.expanded = true
    save()
  }

  private fun collapse() {
    layout.expanded = false
    save()
  }

  private fun toggleDock() {
    layout.floating = !layout.floating
    save()
  }

  private fun opacity() {
    layout.opacity = if (layout.opacity <= 55) 100 else layout.opacity - 15
    save()
  }

  fun setRecording(active: Boolean) {
    if (active == recording) return
    keys.stopRepeating()
    recording = active
    update()
  }

  private fun save() {
    layout.save()
    update()
  }

  private fun update() {
    val typing = layout.expanded || !voice
    // Keep the bubble measured even while hidden. The recording activity uses it as its anchor.
    bubble.visibility = if (typing || recording) INVISIBLE else VISIBLE
    keys.visibility = if (typing && !recording) VISIBLE else GONE
    keys.configure(layout.floating, layout.opacity)
    requestLayout()
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    val w = MeasureSpec.getSize(widthMeasureSpec)
    val h = resolveSize((resources.displayMetrics.heightPixels * 0.9f).roundToInt(), heightMeasureSpec)
    if (keys.visibility == VISIBLE) {
      val rect = layout.bounds(w, h)
      (keys.layoutParams as LayoutParams).apply {
        width = rect.width()
        height = rect.height()
        leftMargin = rect.left
        topMargin = rect.top
      }
    }
    super.onMeasure(widthMeasureSpec, MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
  }

  fun insets(out: InputMethodService.Insets, height: Int) {
    val view = if (keys.isShown) keys else bubble
    val pos = IntArray(2)
    view.getLocationInWindow(pos)
    val top = if (view === keys && !layout.floating) pos[1] else height
    out.contentTopInsets = top
    out.visibleTopInsets = top
    out.touchableInsets = InputMethodService.Insets.TOUCHABLE_INSETS_REGION
    out.touchableRegion.setEmpty()
    if (view.isShown) out.touchableRegion.set(pos[0], pos[1], pos[0] + view.width, pos[1] + view.height)
  }

  private fun drag(handle: View, resize: Boolean) {
    var downX = 0f
    var downY = 0f
    val start = Rect()
    handle.setOnTouchListener { _, event ->
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          downX = event.rawX
          downY = event.rawY
          keys.getHitRect(start)
        }
        MotionEvent.ACTION_MOVE -> {
          layout.drag(start, width, height, (event.rawX - downX).roundToInt(),
            (event.rawY - downY).roundToInt(), resize)
          requestLayout()
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> layout.save()
      }
      true
    }
  }
}
