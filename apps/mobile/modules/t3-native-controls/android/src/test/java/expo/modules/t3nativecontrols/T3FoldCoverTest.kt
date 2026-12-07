package expo.modules.t3nativecontrols

import android.view.Display
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class T3FoldCoverTest {
  @Test
  fun closedPhoneMovesToDexAndBackThenUnfolds() {
    assertTrue(isPhoneCover(Display.DEFAULT_DISPLAY, false, 0f))
    assertFalse(isPhoneCover(2, true, 0f))
    assertFalse(isPhoneCover(2, false, 0f))
    assertFalse(isPhoneCover(Display.DEFAULT_DISPLAY, true, 0f))
    assertTrue(isPhoneCover(Display.DEFAULT_DISPLAY, false, 0f))
    assertFalse(isPhoneCover(Display.DEFAULT_DISPLAY, false, 90f))
    assertFalse(isPhoneCover(Display.DEFAULT_DISPLAY, false, 180f))
  }

  @Test
  fun unknownSignalsKeepFullWorkspace() {
    assertFalse(isPhoneCover(null, false, 0f))
    assertFalse(isPhoneCover(Display.DEFAULT_DISPLAY, null, 0f))
    assertFalse(isPhoneCover(Display.DEFAULT_DISPLAY, false, null))
    assertFalse(isPhoneCover(Display.DEFAULT_DISPLAY, false, Float.NaN))
  }
}
