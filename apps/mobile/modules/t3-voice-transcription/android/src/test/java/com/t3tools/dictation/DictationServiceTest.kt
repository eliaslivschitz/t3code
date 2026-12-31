package com.t3tools.dictation

import android.app.KeyguardManager
import android.graphics.Rect
import android.text.InputType
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import org.junit.Assert.assertEquals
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
  @Test fun floatingPlacementSurvivesDockingRotationAndFolding() {
    val app = RuntimeEnvironment.getApplication()
    val cover = Rect(0, 0, 1080, 2520)
    val layout = KeyboardLayout(app, cover)
    layout.expanded = true
    layout.floating = true
    layout.opacity = 70
    layout.drag(layout.bounds(1080, 2100), 1080, 2100, -180, -300, false)
    val moved = layout.bounds(1080, 2100)
    layout.drag(moved, 1080, 2100, 100, -90, true)
    val resized = layout.bounds(1080, 2100)
    assertEquals(moved.left, resized.left)
    assertEquals(moved.bottom, resized.bottom)
    assertTrue(resized.width() > moved.width())
    assertTrue(resized.height() > moved.height())
    layout.floating = false
    layout.drag(layout.bounds(1080, 2100), 1080, 2100, 0, -60, true)
    val docked = layout.bounds(1080, 2100)
    layout.save()

    for (other in listOf(Rect(0, 0, 2520, 1080), Rect(0, 0, 1812, 2176), Rect(0, 0, 2176, 1812))) {
      assertFalse(KeyboardLayout(app, other).expanded)
    }
    val restored = KeyboardLayout(app, cover)
    assertTrue(restored.expanded)
    assertFalse(restored.floating)
    assertEquals(docked, restored.bounds(1080, 2100))
    assertEquals(70, restored.opacity)
    restored.floating = true
    assertEquals(resized, restored.bounds(1080, 2100))
    assertEquals(Rect(0, 0, 170, 95), restored.bounds(170, 95))
    assertEquals(resized, restored.bounds(1080, 2100))
  }

  @Test fun provisionalWordsAreReplacedAndOnlyTheFinalTranscriptIsCommitted() {
    val connection = BaseInputConnection(View(RuntimeEnvironment.getApplication()), true)
    connection.commitText("Before  after", 1)
    connection.setSelection(7, 7)
    val draft = DictationDraft(connection, 7, 7)
    assertFalse(draft.stillEditing(3, 5, -1, -1))
    draft.preview("של")
    assertEquals("Before של after", connection.editable.toString())
    draft.preview("שלום")
    assertEquals("Before שלום after", connection.editable.toString())
    assertTrue(draft.stillEditing(11, 11, 7, 11))
    assertFalse(draft.stillEditing(0, 0, 7, 11))
    assertFalse(draft.stillEditing(11, 11, -1, -1))
    draft.finish("שלום עולם")
    assertEquals("Before שלום עולם after", connection.editable.toString())
    assertEquals(-1, BaseInputConnection.getComposingSpanStart(requireNotNull(connection.editable)))
  }

  @Test fun cancellationPreservesSurroundingAndSelectedText() {
    val connection = BaseInputConnection(View(RuntimeEnvironment.getApplication()), true)
    connection.commitText("original", 1)
    val draft = DictationDraft(connection, 8, 8)
    draft.preview(" words")
    draft.finish("")
    assertEquals("original", connection.editable.toString())
    connection.setSelection(0, 8)
    val replacement = DictationDraft(connection, 0, 8)
    replacement.preview("tentative")
    replacement.finish("")
    assertEquals("original", connection.editable.toString())
    replacement.finish("final")
    assertEquals("final", connection.editable.toString())
  }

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
      assertTrue(editor.asksForPassword())
    }
    editor.inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
    assertFalse(app.acceptsDictation(editor))
    assertTrue(editor.asksForPassword())
    // The same bits mean another variation in another class of field.
    editor.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_NUMBER_VARIATION_PASSWORD
    assertFalse(editor.asksForPassword())
    editor.inputType = InputType.TYPE_NULL
    assertFalse(app.acceptsDictation(editor))
  }
}
