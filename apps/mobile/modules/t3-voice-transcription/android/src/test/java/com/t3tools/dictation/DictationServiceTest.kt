package com.t3tools.dictation

import android.text.InputType
import android.view.inputmethod.EditorInfo
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [33])
class DictationServiceTest {
  @Test fun onlyOrdinaryExternalTextEditorsCanReceiveDictation() {
    val editor = EditorInfo().apply {
      packageName = "other"
      inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
    }
    assertTrue(acceptsDictation(editor, "t3"))
    assertFalse(acceptsDictation(editor, "other"))
    for (variation in listOf(
      InputType.TYPE_TEXT_VARIATION_PASSWORD,
      InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
      InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD,
    )) {
      editor.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or variation
      assertFalse(acceptsDictation(editor, "t3"))
    }
    editor.inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
    assertFalse(acceptsDictation(editor, "t3"))
    editor.inputType = InputType.TYPE_NULL
    assertFalse(acceptsDictation(editor, "t3"))
  }
}
