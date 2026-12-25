package com.t3tools.dictation

import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.InsetDrawable
import android.graphics.drawable.StateListDrawable
import android.inputmethodservice.InputMethodService
import android.text.InputType
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.roundToInt

internal class TypingKeyboard(
  private val service: InputMethodService,
  dictate: () -> Unit,
  private val picker: () -> Unit,
  toggleDock: () -> Unit,
  collapse: () -> Unit,
  opacity: () -> Unit,
) : LinearLayout(service) {
  private val prefs = service.getSharedPreferences("t3-typing", Context.MODE_PRIVATE)
  private var hebrew = prefs.getBoolean("hebrew", resources.configuration.locales[0].language in listOf("he", "iw"))
  private enum class Page { LETTERS, NUMBERS, SYMBOLS }
  private var page = Page.LETTERS
  private var shift = false
  private val letters = mutableListOf<TextView>()
  private val actionColor = 0xff443d60.toInt()
  private val accent = 0xff7053bb.toInt()
  private val toolbar = row()
  val mic = toolbar.icon(DictationDrawables.t3_dictation_mic, DictationStrings.t3_dictation, dictate)
  private val minimize = toolbar.icon(DictationDrawables.t3_key_hide, DictationStrings.t3_key_hide, collapse)
  private val dock = toolbar.icon(DictationDrawables.t3_key_float, DictationStrings.t3_key_float, toggleDock)
  val grip = toolbar.icon(DictationDrawables.t3_key_move, DictationStrings.t3_key_move, null, 1.6f)
  private val alphaKey = toolbar.key("", 1.35f, 13f, Color.TRANSPARENT, opacity)
  val resize = toolbar.icon(DictationDrawables.t3_key_resize, DictationStrings.t3_key_resize, null)
  private val rows = List(4) { row() }
  private val delete = object : Runnable {
    override fun run() {
      if (backspace?.isPressed != true || !isShown) return
      service.sendDownUpKeyEvents(KeyEvent.KEYCODE_DEL)
      postDelayed(this, 65)
    }
  }
  private var backspace: View? = null

  init {
    orientation = VERTICAL
    layoutDirection = LAYOUT_DIRECTION_LTR
    setPadding(px(3), 0, px(3), px(4))
  }

  fun start(info: EditorInfo, voice: Boolean) {
    mic.visibility = if (voice) VISIBLE else GONE
    minimize.visibility = mic.visibility
    stopRepeating()
    val next = when (info.inputType and InputType.TYPE_MASK_CLASS) {
      InputType.TYPE_CLASS_NUMBER, InputType.TYPE_CLASS_PHONE, InputType.TYPE_CLASS_DATETIME -> Page.NUMBERS
      else -> Page.LETTERS
    }
    if (page != next || shift || letters.isEmpty()) {
      shift = false
      page = next
      buildKeys()
    }
  }

  fun configure(floating: Boolean, opacity: Int) {
    grip.visibility = if (floating) VISIBLE else INVISIBLE
    dock.setImageResource(if (floating) DictationDrawables.t3_key_dock else DictationDrawables.t3_key_float)
    dock.contentDescription = context.getString(if (floating) DictationStrings.t3_key_dock else DictationStrings.t3_key_float)
    alphaKey.text = "$opacity%"
    alphaKey.contentDescription = context.getString(DictationStrings.t3_key_opacity, opacity)
    alpha = opacity / 100f
    background = face(0xff211e30.toInt(), if (floating) 16 else 0)
  }

  private fun buildKeys() {
    stopRepeating()
    letters.clear()
    rows.forEach { it.removeAllViews() }
    val lines = when {
      page == Page.NUMBERS -> listOf("1234567890", "@#₪%&-+()/", "!?\":;'*")
      page == Page.SYMBOLS -> listOf("~`|•√π÷×¶∆", "£€$^_={}\\©", "<>[]§°…")
      hebrew -> listOf("'קראטוןםפ", "שדגכעיחלךף", "זסבהנמצתץ")
      else -> listOf("qwertyuiop", "asdfghjkl", "zxcvbnm")
    }
    if (page != Page.LETTERS) {
      rows[2].key(if (page == Page.NUMBERS) "=<" else "123", 1.5f, 15f, actionColor) {
        page = if (page == Page.NUMBERS) Page.SYMBOLS else Page.NUMBERS
        buildKeys()
      }
    } else if (!hebrew) {
      val shiftKey = rows[2].key("⇧", 1.5f, 22f, actionColor) {
        shift = !shift
        for (letter in letters) letter.text = if (shift) letter.text.toString().uppercase() else letter.text.toString().lowercase()
      }
      shiftKey.contentDescription = context.getString(DictationStrings.t3_key_shift)
    }
    lines.forEachIndexed { index, line ->
      for (character in line) {
        letters.add(rows[index].key(character.toString()) {
          commit(if (shift) character.uppercase() else character.toString())
          if (shift) {
            shift = false
            for (letter in letters) letter.text = letter.text.toString().lowercase()
          }
        })
      }
    }
    backspace = rows[2].key("⌫", 1.5f, 22f, actionColor) {
      service.sendDownUpKeyEvents(KeyEvent.KEYCODE_DEL)
    }.apply {
      contentDescription = context.getString(DictationStrings.t3_key_delete)
      setOnLongClickListener { delete.run(); true }
    }
    with(rows[3]) {
      key(if (page == Page.LETTERS) "123" else if (hebrew) "אבג" else "ABC", 1.4f, 15f, actionColor) {
        page = if (page == Page.LETTERS) Page.NUMBERS else Page.LETTERS
        shift = false
        buildKeys()
      }
      icon(DictationDrawables.t3_key_globe, DictationStrings.t3_dictation_keyboard, picker)
      key(if (hebrew) "EN" else "עב", 1.2f, 16f, actionColor) {
        hebrew = !hebrew
        prefs.edit().putBoolean("hebrew", hebrew).apply()
        page = Page.LETTERS
        shift = false
        buildKeys()
      }
      key(",") { commit(",") }
      key(if (hebrew) "עברית" else "English", 3.3f, 14f) { commit(" ") }.contentDescription =
        context.getString(DictationStrings.t3_key_space)
      key(".") { commit(".") }
      icon(DictationDrawables.t3_key_enter, DictationStrings.t3_key_enter, {
        if (!service.sendDefaultEditorAction(true)) service.sendDownUpKeyEvents(KeyEvent.KEYCODE_ENTER)
      }, 1.5f, accent)
    }
  }

  private fun commit(text: String) {
    service.currentInputConnection?.commitText(text, 1)
  }

  fun stopRepeating() {
    removeCallbacks(delete)
    backspace?.isPressed = false
  }

  override fun onDetachedFromWindow() {
    stopRepeating()
    super.onDetachedFromWindow()
  }

  private fun px(value: Int) = (value * resources.displayMetrics.density).roundToInt()

  private fun face(color: Int, radius: Int) = GradientDrawable().apply {
    cornerRadius = px(radius).toFloat()
    setColor(color)
  }

  private fun row() = LinearLayout(context).also {
    addView(it, LayoutParams(LayoutParams.MATCH_PARENT, 0, 1f))
  }

  private fun LinearLayout.place(button: View, weight: Float, color: Int) {
    button.setPadding(0, 0, 0, 0)
    button.background = InsetDrawable(StateListDrawable().apply {
      addState(intArrayOf(android.R.attr.state_pressed), face(accent, 7))
      addState(intArrayOf(), face(color, 7))
    }, px(2))
    addView(button, LayoutParams(0, LayoutParams.MATCH_PARENT, weight))
  }

  private fun LinearLayout.key(
    label: String,
    weight: Float = 1f,
    size: Float = 20f,
    color: Int = 0xff39364b.toInt(),
    click: () -> Unit,
  ) = TextView(context).also {
    it.text = label
    it.gravity = Gravity.CENTER
    it.textDirection = TEXT_DIRECTION_LTR
    it.setTextColor(Color.WHITE)
    it.setTextSize(TypedValue.COMPLEX_UNIT_DIP, size)
    it.setOnClickListener { if (it.isShown) click() }
    place(it, weight, color)
  }

  private fun LinearLayout.icon(
    image: Int,
    label: Int,
    click: (() -> Unit)?,
    weight: Float = 1f,
    color: Int = Color.TRANSPARENT,
  ) = ImageButton(context).also {
    it.setImageResource(image)
    it.contentDescription = context.getString(label)
    if (click != null) it.setOnClickListener { if (it.isShown) click() }
    place(it, weight, color)
  }
}
