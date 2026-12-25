package com.t3tools.dictation

import android.app.KeyguardManager
import android.text.InputType
import android.view.inputmethod.EditorInfo
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [33])
class DictationServiceTest {
  @Test fun onlyOrdinaryExternalTextEditorsCanReceiveDictation() {
    val app = RuntimeEnvironment.getApplication()
    val editor = EditorInfo().apply {
      packageName = "other"
      inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
    }
    assertTrue(app.acceptsDictation(editor))
    val keyguard = shadowOf(requireNotNull(app.getSystemService(KeyguardManager::class.java)))
    keyguard.setKeyguardLocked(true)
    assertFalse(app.acceptsDictation(editor))
    keyguard.setKeyguardLocked(false)
    assertTrue(app.acceptsDictation(editor))
    editor.packageName = app.packageName
    assertFalse(app.acceptsDictation(editor))
    editor.packageName = " "
    assertFalse(app.acceptsDictation(editor))
    editor.packageName = "other"
    for (variation in listOf(
      InputType.TYPE_TEXT_VARIATION_PASSWORD,
      InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
      InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD,
    )) {
      editor.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or variation
      assertFalse(app.acceptsDictation(editor))
    }
    editor.inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
    assertFalse(app.acceptsDictation(editor))
    editor.inputType = InputType.TYPE_NULL
    assertFalse(app.acceptsDictation(editor))
  }
}
