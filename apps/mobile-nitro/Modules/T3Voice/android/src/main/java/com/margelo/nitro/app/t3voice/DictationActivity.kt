package com.t3tools.dictation

import android.os.Bundle
import com.margelo.nitroui.runtime.R

internal typealias DictationStrings = R.string
internal typealias DictationDrawables = R.drawable

class DictationActivity : android.app.Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
    DictationService.show(this)
  }

  override fun onPause() {
    DictationService.close(this)
    super.onPause()
  }
}
