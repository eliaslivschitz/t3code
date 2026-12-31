package com.t3tools.t3code.plus.control

import android.text.InputType
import expo.modules.t3voicetranscription.isPasswordInputType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [34])
class FloatingDictationOverlayTest {
    @Test
    fun insertsAtCursorWithSmartSpaceAndPreservesSuffix() {
        val draft = AccessibilityDictationDraft(
            initialText = "שלום עולם",
            selectionStart = 4,
            selectionEnd = 4,
        )
        val (text, cursor) = draft.compose("חבר")
        assertEquals("שלום חבר עולם", text)
        assertEquals(8, cursor)
    }

    @Test
    fun doesNotInsertExtraSpaceBeforePunctuationOrAfterWhitespace() {
        val afterSpace = AccessibilityDictationDraft("Hello ", 6, 6)
        assertEquals("Hello world" to 11, afterSpace.compose("world"))

        val beforeComma = AccessibilityDictationDraft("Hello", 5, 5)
        assertEquals("Hello, world" to 12, beforeComma.compose(", world"))
    }

    @Test
    fun batchCommitPreservesTextTypedDuringRecordingAndDoesNotResurrectSentDraft() {
        val draft = AccessibilityDictationDraft("Hi", 2, 2)
        // User typed " Dana" while recording (no preview written yet).
        assertFalse(draft.canStillWrite("Hi Dana"))
        assertEquals(
            CommitPlan.Write("Hi Dana how are you", 19, " how are you"),
            draft.planCommit("Hi Dana", 7, 7, "how are you"),
        )

        // User sent the message while recording so the field became empty.
        val sentDraft = AccessibilityDictationDraft("Old draft", 9, 9)
        assertEquals(
            CommitPlan.Write("New message", 11, "New message"),
            sentDraft.planCommit("", 0, 0, "New message"),
        )
    }

    @Test
    fun previewAbortsVisiblyOnManualEditAndDoesNotRestoreStaleText() {
        val draft = AccessibilityDictationDraft("old  here", 4, 4)
        val preview = draft.planPreview("old  here", 4, 4, "new")
        assertEquals(PreviewPlan.Write("old new here", 7), preview)
        draft.markWritten("old new here", preview = true)

        // Delayed accessibility update still reporting pre-write text is skipped, not aborted.
        assertEquals(
            PreviewPlan.Unchanged,
            draft.planPreview("old  here", 4, 4, "newer"),
        )
        // Cancel during that brief lag still restores initialText.
        assertEquals(
            CommitPlan.Write("old  here", 4, ""),
            draft.planCommit("old  here", 4, 4, ""),
        )
        // Commit during that lag still writes the final wording.
        assertEquals(
            CommitPlan.Write("old final here", 9, "final"),
            draft.planCommit("old  here", 4, 4, "final"),
        )

        assertTrue(draft.canStillWrite("old new here"))
        assertFalse(draft.canStillWrite("old new! here"))
        assertEquals(
            PreviewPlan.AbortFieldChanged,
            draft.planPreview("old new! here", 8, 8, "newer"),
        )
        assertEquals(
            CommitPlan.FieldChangedAfterPreview,
            draft.planCommit("old new! here", 8, 8, "newer"),
        )
        // Cancel after external edit must not overwrite user's edited field.
        assertEquals(CommitPlan.NoOp, draft.planCommit("old new! here", 8, 8, ""))
    }

    @Test
    fun selectedTextIsHeldDuringPreviewAndReplacedOnCommit() {
        val draft = AccessibilityDictationDraft("old text here", 4, 8)
        assertEquals(
            PreviewPlan.Unchanged,
            draft.planPreview("old text here", 4, 8, "tentative"),
        )
        assertEquals(
            CommitPlan.Write("old final here", 9, "final"),
            draft.planCommit("old text here", 4, 8, "final"),
        )
    }

    @Test
    fun cancelAfterUnmodifiedPreviewRestoresInitialText() {
        val draft = AccessibilityDictationDraft("original", 8, 8)
        val preview = draft.planPreview("original", 8, 8, "spoken")
        assertEquals(PreviewPlan.Write("original spoken", 15), preview)
        draft.markWritten("original spoken", preview = true)
        assertEquals(
            CommitPlan.Write("original", 8, ""),
            draft.planCommit("original spoken", 15, 15, ""),
        )
    }

    @Test
    fun rejectsPasswordAndRevealedPasswordInputTypesAndOwnPackage() {
        val own = "com.t3tools.t3code"
        val other = "com.whatsapp"
        assertTrue(isSafeEditableInput(true, false, InputType.TYPE_CLASS_TEXT, other, own))
        assertFalse(isSafeEditableInput(true, false, InputType.TYPE_CLASS_TEXT, own, own))
        assertFalse(isSafeEditableInput(false, false, InputType.TYPE_CLASS_TEXT, other, own))
        assertFalse(isSafeEditableInput(true, true, InputType.TYPE_CLASS_TEXT, other, own))
        for (inputType in listOf(
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD,
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD,
            InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD,
        )) {
            assertTrue(isPasswordInputType(inputType))
            // Even when Android clears isPassword because "show password" is on.
            assertFalse(isSafeEditableInput(true, false, inputType, other, own))
        }
    }

    @Test
    fun appendsWhenSelectionIsUnknown() {
        val draft = AccessibilityDictationDraft("Note", -1, -1)
        assertEquals("Note added" to 10, draft.compose("added"))
    }

    @Test
    fun persistsEnabledFlagAndSeparatePositionsPerDisplaySize() {
        val app = RuntimeEnvironment.getApplication()
        assertFalse(FloatingDictationStore.isEnabled(app))
        FloatingDictationStore.setEnabled(app, true)
        assertTrue(FloatingDictationStore.isEnabled(app))

        assertNull(FloatingDictationStore.loadPosition(app, "1080x2520"))
        FloatingDictationStore.savePosition(app, "1080x2520", 900, 1100)
        FloatingDictationStore.savePosition(app, "1812x2176", 1600, 950)
        assertEquals(900 to 1100, FloatingDictationStore.loadPosition(app, "1080x2520"))
        assertEquals(1600 to 950, FloatingDictationStore.loadPosition(app, "1812x2176"))
    }

    @Test
    fun onlyAFullyBlackMiddleCountsAsAProtectedApp() {
        val statusBar = { _: Int, y: Int -> if (y < 80) 0xffffffff.toInt() else 0xff000000.toInt() }
        assertTrue(isBlackedOut(1080, 2400, statusBar))
        // A dark app still draws its text.
        assertFalse(isBlackedOut(1080, 2400) { _, y -> if (y in 1100..1200) 0xff101010.toInt() else 0xff000000.toInt() })
        // One short word is enough.
        assertFalse(isBlackedOut(1080, 2400) { x, y -> if (x in 500..560 && y in 1201..1214) 0xff101010.toInt() else 0xff000000.toInt() })
    }
}
