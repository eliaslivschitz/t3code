package com.t3tools.dictation

import android.os.Bundle
import expo.modules.t3voicetranscription.R

internal typealias DictationStrings = R.string
internal typealias DictationDrawables = R.drawable

class DictationActivity : com.facebook.react.ReactActivity() {
  override fun getMainComponentName() = "T3Dictation"

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
    DictationService.show(this)
  }

  override fun onPause() {
    DictationService.close(this)
    super.onPause()
  }
}
