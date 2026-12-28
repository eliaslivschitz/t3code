package com.margelo.nitro.app.t3uikit

import android.app.Activity
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat.AccessibilityActionCompat
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.navigation.AndroidNavigationChrome

private const val BUTTON_DP = 48
private const val MAX_WIDTH_DP = 440
private const val DANGER = 0xFFEF4444.toInt()

/** What TalkBack says a hold on this button does. */
internal fun View.labelLongPress(hint: String) =
  ViewCompat.replaceAccessibilityAction(this, AccessibilityActionCompat.ACTION_LONG_CLICK, hint, null)

/** The recording a held button started, above the tab bar of whatever screen is open. */
internal object QuickPill {
  private class Views(
    val root: LinearLayout,
    val title: TextView,
    val level: View,
    val time: TextView,
    val status: TextView,
    val buttons: MutableList<View> = mutableListOf(),
  )

  private var views: Views? = null

  fun show(
    activity: Activity,
    bottomMargin: Int,
    title: String,
    status: String,
    kind: String,
    actions: Array<QuickPillAction>,
    onAction: Callback<(id: String) -> Unit>,
  ) {
    val decor = activity.window.decorView as? ViewGroup ?: return
    val palette = AndroidNavigationChrome.paletteFor(activity)
    val density = activity.resources.displayMetrics.density
    val dp = { value: Int -> (value * density).toInt() }
    val pill = views?.takeIf { it.root.parent === decor } ?: create(activity, dp).also {
      hide()
      decor.addView(it.root)
      views = it
    }

    pill.root.layoutParams = FrameLayout.LayoutParams(
      minOf(decor.width - dp(24), dp(MAX_WIDTH_DP)),
      ViewGroup.LayoutParams.WRAP_CONTENT,
      Gravity.CENTER_HORIZONTAL or Gravity.BOTTOM,
    ).apply { this.bottomMargin = bottomMargin }
    pill.root.background = GradientDrawable().apply {
      setColor(splitSegmentColor(palette))
      cornerRadius = dp(28).toFloat()
      setStroke(1, palette.borderColor)
    }

    pill.title.visibility = if (title.isEmpty()) View.GONE else View.VISIBLE
    pill.title.text = title
    pill.title.setTextColor(palette.headerMuted)
    val recording = kind == "recording"
    pill.level.visibility = if (recording) View.VISIBLE else View.GONE
    pill.time.visibility = pill.level.visibility
    pill.time.setTextColor(palette.headerFg)
    pill.status.maxLines = if (kind == "error") 3 else 2
    pill.status.setTextColor(
      when {
        kind == "error" -> DANGER
        recording -> palette.headerMuted
        else -> palette.headerFg
      },
    )
    // Setting equal text would have TalkBack read it again.
    if (pill.status.text.toString() != status) pill.status.text = status

    for (button in pill.buttons) pill.root.removeView(button)
    pill.buttons.clear()
    for ((index, action) in actions.withIndex()) {
      val button = button(activity, palette, action, dp) { onAction.callAndForget(action.id) }
      // The first action dismisses the recording; the others follow its text.
      if (index == 0 && !action.primary) pill.root.addView(button, 0) else pill.root.addView(button)
      pill.buttons.add(button)
    }
    if (kind == "busy") {
      val spinner = ProgressBar(activity).apply {
        indeterminateTintList = ColorStateList.valueOf(palette.headerMuted)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        setPadding(dp(14), dp(14), dp(14), dp(14))
      }
      pill.root.addView(spinner, LinearLayout.LayoutParams(dp(BUTTON_DP), dp(BUTTON_DP)))
      pill.buttons.add(spinner)
    }
  }

  fun update(time: String, level: Double) {
    val pill = views ?: return
    pill.time.text = time
    val scale = 0.4f + 0.6f * level.toFloat().coerceIn(0f, 1f)
    pill.level.scaleX = scale
    pill.level.scaleY = scale
  }

  fun hide() {
    val pill = views ?: return
    views = null
    (pill.root.parent as? ViewGroup)?.removeView(pill.root)
  }

  private fun create(activity: Activity, dp: (Int) -> Int): Views {
    fun label(sizeSp: Float) = TextView(activity).apply {
      setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
      ellipsize = TextUtils.TruncateAt.END
    }
    val title = label(12f).apply { maxLines = 1 }
    val status = label(14f).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
    val time = label(14f).apply {
      typeface = Typeface.MONOSPACE
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    val level = View(activity).apply {
      background = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(DANGER)
      }
    }
    val row = LinearLayout(activity).apply {
      gravity = Gravity.CENTER_VERTICAL
      addView(level, LinearLayout.LayoutParams(dp(14), dp(14)).apply { marginEnd = dp(8) })
      addView(
        time,
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
          .apply { marginEnd = dp(8) },
      )
      addView(status, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    }
    val text = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(8), dp(6), dp(8), dp(6))
      addView(title)
      addView(row)
    }
    val root = LinearLayout(activity).apply {
      gravity = Gravity.CENTER_VERTICAL
      elevation = dp(6).toFloat()
      minimumHeight = dp(BUTTON_DP + 8)
      setPadding(dp(4), 0, dp(4), 0)
      // A tap on its text must not reach the screen below.
      isClickable = true
      addView(text, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
    }
    return Views(root, title, level, time, status)
  }

  private fun button(
    activity: Activity,
    palette: AndroidNavigationChrome.Palette,
    action: QuickPillAction,
    dp: (Int) -> Int,
    onPress: () -> Unit,
  ): View {
    val tint = if (action.primary) palette.actionFg else palette.headerFg
    val view = if (action.text.isNotEmpty()) {
      TextView(activity).apply {
        text = action.text
        gravity = Gravity.CENTER
        setTextColor(palette.dockedSelected)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        setTypeface(typeface, Typeface.BOLD)
        setPadding(dp(12), 0, dp(12), 0)
        minWidth = dp(BUTTON_DP)
      }
    } else {
      ImageView(activity).apply {
        val name = PIERRE_SYMBOLS[action.systemImage]
        val id = if (name == null) 0 else resources.getIdentifier(name, "drawable", activity.packageName)
        if (id != 0) setImageDrawable(resources.getDrawable(id, activity.theme)?.mutate()?.apply { setTint(tint) })
        setPadding(dp(14), dp(14), dp(14), dp(14))
      }
    }
    val mask = GradientDrawable().apply {
      cornerRadius = dp(BUTTON_DP / 2).toFloat()
      setColor(if (action.primary) palette.actionBg else Color.WHITE)
    }
    view.background = RippleDrawable(
      ColorStateList.valueOf((tint and 0x00FFFFFF) or 0x33000000),
      if (action.primary) mask else null,
      mask,
    )
    view.contentDescription = action.title
    view.layoutParams = LinearLayout.LayoutParams(
      if (action.text.isEmpty()) dp(BUTTON_DP) else ViewGroup.LayoutParams.WRAP_CONTENT,
      dp(BUTTON_DP),
    )
    view.setOnClickListener { onPress() }
    return view
  }
}
