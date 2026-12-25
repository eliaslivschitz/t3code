package com.t3tools.dictation

import android.os.Bundle
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitroui.runtime.R

internal typealias DictationStrings = R.string
internal typealias DictationDrawables = R.drawable

class DictationActivity : android.app.Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
    // Nitro allows one host per process. This panel can only use the main activity’s runtime.
    val host = runCatching { AndroidHost.activity }.getOrNull()
    DictationService.show(this, host != null && !host.isFinishing && !host.isDestroyed)
  }

  override fun onPause() {
    DictationService.close(this)
    super.onPause()
  }
}
