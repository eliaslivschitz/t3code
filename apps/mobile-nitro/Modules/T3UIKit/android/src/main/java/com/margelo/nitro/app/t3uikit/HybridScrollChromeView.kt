package com.margelo.nitro.app.t3uikit

import com.margelo.nitro.core.Callback
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState

class HybridScrollChromeView
private constructor(
  private val host: ScrollChromeHost,
  override val nativeState: ViewState,
) : HybridScrollChromeViewSpec(), NativeView, ViewOperations by nativeState {
  override fun setOnDrag(listener: Callback<(delta: Double) -> Unit>?) {
    host.onDrag = listener
  }

  init {
    nativeState.bind(this)
  }

  companion object : HybridScrollChromeViewSpec.Companion {
    override fun constructor(): HybridScrollChromeView {
      val host = ScrollChromeHost(AndroidHost.context)
      return HybridScrollChromeView(host, ViewState(host))
    }
  }
}
