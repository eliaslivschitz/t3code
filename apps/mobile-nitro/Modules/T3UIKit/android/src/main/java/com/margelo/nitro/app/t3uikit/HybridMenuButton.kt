package com.margelo.nitro.app.t3uikit

import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.NitroViewGroup
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState

class HybridMenuButton
private constructor(
  override val nativeState: ViewState,
) : HybridMenuButtonSpec(), NativeView, ViewOperations by nativeState {
  override var items: Array<NavigationFilter> = emptyArray()

  override var accessibilityTitle: String = ""
    set(value) {
      field = value
      nativeState.view.contentDescription = value.ifEmpty { null }
    }

  override var opensOnLongPress: Boolean = false

  private var onSelectListener: Callback<(id: String) -> Unit>? = null
  private var onPressListener: Callback<() -> Unit>? = null
  private var onLongPressListener: Callback<() -> Unit>? = null

  override fun setOnSelect(listener: Callback<(id: String) -> Unit>?) {
    onSelectListener = listener
  }

  override fun setOnPress(listener: Callback<() -> Unit>?) {
    onPressListener = listener
  }

  override fun setOnLongPress(hint: String, listener: Callback<() -> Unit>?) {
    onLongPressListener = listener
    nativeState.view.apply {
      // JavaScript gives the one haptic tick when it accepts the hold.
      isHapticFeedbackEnabled = listener == null
      labelLongPress(hint)
    }
  }

  private fun showPopup() {
    val sections = filterMenuSections(items.toList())
    val view = nativeState.view
    val menu = T3Menu.show(view, sections, onDismiss = { feedback.open = false }) { id ->
      onSelectListener?.callAndForget(id)
    }
    if (menu != null) feedback.open = true
  }

  private val feedback = MenuTriggerFeedback(nativeState.view)

  init {
    nativeState.bind(this)
    val view = nativeState.view
    view.isClickable = true
    view.isLongClickable = true
    view.foreground = feedback.drawable
    view.setOnClickListener {
      if (opensOnLongPress) {
        onPressListener?.callAndForget()
      } else {
        showPopup()
      }
    }
    view.setOnLongClickListener {
      val onLongPress = onLongPressListener
      if (onLongPress != null) {
        onLongPress.callAndForget()
        true
      } else if (opensOnLongPress && items.isNotEmpty()) {
        showPopup()
        true
      } else {
        false
      }
    }
  }

  companion object : HybridMenuButtonSpec.Companion {
    override fun constructor(): HybridMenuButton {
      val view = NitroViewGroup(AndroidHost.context)
      return HybridMenuButton(ViewState(view))
    }
  }
}
