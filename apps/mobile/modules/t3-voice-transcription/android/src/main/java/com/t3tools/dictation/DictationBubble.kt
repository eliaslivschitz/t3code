package com.t3tools.dictation

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.InsetDrawable
import android.graphics.drawable.RippleDrawable
import android.view.Gravity
import android.view.View
import android.widget.ImageButton
import android.widget.LinearLayout

internal fun Context.dp(value: Int) = (value * resources.displayMetrics.density + 0.5f).toInt()

internal class DictationBubble(context: Context) : LinearLayout(context) {
  val secondary = ImageButton(context)
  val primary = ImageButton(context)

  init {
    gravity = Gravity.CENTER_VERTICAL
    clipChildren = false
    for (button in listOf(secondary, primary)) {
      button.setPadding(0, 0, 0, 0)
      val diameter = context.dp(if (button === primary) 56 else 48)
      addView(button, diameter, diameter)
    }
    secondary.background = InsetDrawable(circle(0xff403c50, 0xff211e30), context.dp(6))
    secondary.elevation = context.dp(3).toFloat()
    primary.elevation = context.dp(5).toFloat()
  }

  private fun circle(top: Long, bottom: Long): RippleDrawable {
    val face = GradientDrawable(GradientDrawable.Orientation.TL_BR, intArrayOf(top.toInt(), bottom.toInt())).apply {
      shape = GradientDrawable.OVAL
      setStroke(context.dp(1), 0x66ffffff)
    }
    return RippleDrawable(ColorStateList.valueOf(0x40ffffff), face, null)
  }

  fun ready() {
    secondary.setImageResource(DictationDrawables.t3_dictation_keyboard)
    secondary.contentDescription = context.getString(DictationStrings.t3_dictation_keyboard)
    primary.background = circle(0xff8064df, 0xff48308d)
    primary.setImageResource(DictationDrawables.t3_dictation_mic)
    primary.contentDescription = context.getString(DictationStrings.t3_dictation)
  }

  fun recording(active: Boolean, description: String) {
    secondary.setImageResource(DictationDrawables.t3_dictation_cancel)
    secondary.contentDescription = context.getString(android.R.string.cancel)
    primary.isEnabled = active
    primary.background = if (active) circle(0xfff45468, 0xffad184b) else circle(0xff544575, 0xff30274a)
    primary.setImageResource(if (active) DictationDrawables.t3_dictation_stop else DictationDrawables.t3_dictation_wait)
    primary.contentDescription = if (active) context.getString(DictationStrings.t3_dictation_stop) else description
    primary.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
  }
}
