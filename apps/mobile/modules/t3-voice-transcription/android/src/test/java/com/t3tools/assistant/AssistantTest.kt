package com.t3tools.assistant

import android.app.KeyguardManager
import android.content.Intent
import android.os.Looper
import android.os.SystemClock
import android.service.voice.VoiceInteractionSession
import com.t3tools.dictation.AssistField
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSystemClock
import java.time.Duration

@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, sdk = [33])
class AssistantTest {
  private val microphone = setOf(AssistRoute.DICTATE, AssistRoute.LISTEN)

  private fun states() = sequence {
    for (trusted in listOf(true, false)) for (locked in listOf(true, false)) {
      for (dictating in listOf(true, false)) for (field in AssistField.entries) {
        yield(AssistState(trusted, locked, dictating, field))
      }
    }
  }

  @Test fun theMicrophoneOpensOnlyForTheSystemOnAnUnlockedPhoneOutsidePasswords() {
    for (state in states()) {
      val allowed = state.trusted && !state.locked && !state.dictating && state.field != AssistField.PASSWORD
      assertEquals("$state", allowed, routeAssist(state) in microphone)
    }
  }

  @Test fun eachStateHasOneRoute() {
    val open = AssistState(trusted = true, locked = false, dictating = false, field = AssistField.NONE)
    assertEquals(AssistRoute.LISTEN, routeAssist(open))
    assertEquals(AssistRoute.DICTATE, routeAssist(open.copy(field = AssistField.TEXT)))
    assertEquals(AssistRoute.REFUSE_PASSWORD, routeAssist(open.copy(field = AssistField.PASSWORD)))
    assertEquals(AssistRoute.UNLOCK, routeAssist(open.copy(locked = true, field = AssistField.TEXT)))
    assertEquals(AssistRoute.STOP_DICTATION, routeAssist(open.copy(dictating = true, field = AssistField.TEXT)))
    assertEquals(AssistRoute.STOP_DICTATION, routeAssist(open.copy(dictating = true, locked = true)))
    assertEquals(AssistRoute.WAIT_FOR_TAP, routeAssist(open.copy(trusted = false, field = AssistField.TEXT)))
    assertEquals(AssistRoute.IGNORE, routeAssist(open.copy(trusted = false, dictating = true)))
    assertEquals(AssistRoute.IGNORE, routeAssist(open.copy(trusted = false, locked = true)))
  }

  @Test fun anAppThatShowsTheAssistantIsNotTheSystem() {
    val gesture = VoiceInteractionSession.SHOW_SOURCE_ASSIST_GESTURE
    assertTrue(startedBySystem(gesture))
    assertTrue(startedBySystem(gesture or VoiceInteractionSession.SHOW_WITH_ASSIST))
    assertTrue(startedBySystem(VoiceInteractionSession.SHOW_SOURCE_PUSH_TO_TALK))
    assertFalse(startedBySystem(VoiceInteractionSession.SHOW_SOURCE_APPLICATION))
    assertFalse(startedBySystem(gesture or VoiceInteractionSession.SHOW_SOURCE_APPLICATION))
    assertFalse(startedBySystem(gesture or VoiceInteractionSession.SHOW_SOURCE_ACTIVITY))
    assertFalse(startedBySystem(0))
  }

  @Test fun aPressListensOnceAndOnlySoonAfterIt() {
    val at = SystemClock.elapsedRealtime()
    val press = AssistPress.pass(at)
    assertEquals(at, AssistPress.take(press))
    assertNull(AssistPress.take(press))
    val replaced = AssistPress.pass(at)
    AssistPress.pass(at)
    assertNull(AssistPress.take(replaced))
    assertNull(AssistPress.take(null))
    val late = AssistPress.pass(at)
    ShadowSystemClock.advanceBy(Duration.ofMillis(AssistPress.LIMIT_MS + 1))
    assertNull(AssistPress.take(late))
  }

  private fun unlockWindow() = Robolectric.buildActivity(
    AssistantUnlockActivity::class.java,
    AssistantUnlockActivity.intent(RuntimeEnvironment.getApplication(), SystemClock.elapsedRealtime()),
  )

  private fun keyguard() = shadowOf(
    requireNotNull(RuntimeEnvironment.getApplication().getSystemService(KeyguardManager::class.java)),
  )

  /** Whether the press of this window was passed on, which takes its id. */
  private fun answered(window: AssistantUnlockActivity) =
    AssistPress.take(window.intent.getStringExtra(AssistPress.ID)) == null

  @Test fun unlockingAnswersThePressOnce() {
    keyguard().setKeyguardLocked(true)
    val window = unlockWindow().setup().get()
    assertFalse(window.isFinishing)
    keyguard().setKeyguardLocked(false)
    assertTrue(window.isFinishing)
    assertTrue(answered(window))
  }

  @Test fun aPhoneUnlockedBeforeTheWindowIsUpAnswersToo() {
    val window = unlockWindow().setup().get()
    assertTrue(window.isFinishing)
    assertTrue(answered(window))
  }

  @Test fun theUnlockWindowDoesNotWaitForALaterUnlock() {
    keyguard().setKeyguardLocked(true)
    val window = unlockWindow().setup().get()
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(AssistPress.LIMIT_MS))
    assertTrue(window.isFinishing)
  }

  @Test fun closingAWindowOfTheAssistantIsNotClosingT3() {
    val app = RuntimeEnvironment.getApplication()
    assertTrue(isAssistantWindow(AssistantActivity.intent(app, null)))
    assertTrue(isAssistantWindow(AssistantUnlockActivity.intent(app, 0)))
    assertFalse(isAssistantWindow(Intent().setClassName(app.packageName, "${app.packageName}.MainActivity")))
    assertFalse(isAssistantWindow(null))
  }

  @Test fun aLockedPhoneCountsAsLocked() {
    val app = RuntimeEnvironment.getApplication()
    assertFalse(app.isPhoneLocked())
    keyguard().setKeyguardLocked(true)
    assertTrue(app.isPhoneLocked())
  }
}
