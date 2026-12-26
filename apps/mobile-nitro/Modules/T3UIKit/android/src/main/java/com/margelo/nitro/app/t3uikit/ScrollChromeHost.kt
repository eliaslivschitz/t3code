package com.margelo.nitro.app.t3uikit

import android.content.Context
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.ScrollView
import androidx.recyclerview.widget.RecyclerView
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.NitroViewGroup
import kotlin.math.abs

internal class ScrollChromeHost(context: Context) : NitroViewGroup(context) {
  var onDrag: Callback<(Double) -> Unit>? = null
  private val density = resources.displayMetrics.density
  private var target: View? = null
  private var startX = 0f
  private var startY = 0f
  private var lastY = 0f

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        target = scrollTarget(this, event.x, event.y)
        startX = event.rawX
        startY = event.rawY
        lastY = startY
        if (target != null) onDrag?.callAndForget(0.0)
      }
      MotionEvent.ACTION_MOVE -> {
        val scroller = target
        val delta = lastY - event.rawY
        lastY = event.rawY
        if (scroller != null && delta != 0f && abs(startY - lastY) > abs(startX - event.rawX) &&
          (delta < 0 || scroller.canScrollVertically(1))) {
          onDrag?.callAndForget((delta / density).toDouble())
        }
      }
      else -> target = null
    }
    return super.dispatchTouchEvent(event)
  }

  private fun scrollTarget(view: View, x: Float, y: Float): View? {
    if (view is EditText) return null
    // After hiding the bars a short list may fit. A reverse drag still needs to reveal them.
    if (view.height >= height * 0.4 && (view is ScrollView || view is RecyclerView ||
        view.canScrollVertically(1) || view.canScrollVertically(-1))) {
      return view
    }
    if (view is ViewGroup) {
      for (i in view.childCount - 1 downTo 0) {
        val child = view.getChildAt(i)
        val cx = x + view.scrollX - child.x
        val cy = y + view.scrollY - child.y
        if (child.isShown && cx >= 0 && cy >= 0 && cx < child.width && cy < child.height) {
          scrollTarget(child, cx, cy)?.let { return it }
          if (child.isClickable || child is EditText) break
        }
      }
    }
    return null
  }
}
