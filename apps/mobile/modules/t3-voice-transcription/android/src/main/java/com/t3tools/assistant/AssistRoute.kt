package com.t3tools.assistant

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.util.Log
import android.widget.Toast
import com.t3tools.dictation.AssistField
import com.t3tools.dictation.DictationService
import expo.modules.t3voicetranscription.LiveCallService
import expo.modules.t3voicetranscription.R
import java.util.UUID

internal data class AssistState(
  /** The system started it, from a button or a gesture. Any app can ask Android to show the assistant. */
  val trusted: Boolean,
  val locked: Boolean,
  val dictating: Boolean,
  val field: AssistField,
)

internal enum class AssistRoute { IGNORE, WAIT_FOR_TAP, STOP_DICTATION, UNLOCK, REFUSE_PASSWORD, DICTATE, LISTEN }

/** What the assist gesture does. Only DICTATE and LISTEN open the microphone. */
internal fun routeAssist(state: AssistState): AssistRoute = when {
  !state.trusted -> if (state.locked || state.dictating) AssistRoute.IGNORE else AssistRoute.WAIT_FOR_TAP
  // Before the lock: stopping shows nothing, and the notification stops it on a locked phone too.
  state.dictating -> AssistRoute.STOP_DICTATION
  state.locked -> AssistRoute.UNLOCK
  state.field == AssistField.PASSWORD -> AssistRoute.REFUSE_PASSWORD
  state.field == AssistField.TEXT -> AssistRoute.DICTATE
  else -> AssistRoute.LISTEN
}

/** One press of the assistant button. It opens the microphone at most once, and only soon after it. */
internal object AssistPress {
  const val ID = "press"
  /** Long enough to type a PIN. The same limit as in AssistantSession.tsx. */
  const val LIMIT_MS = 30_000L
  private var id: String? = null
  private var pressedAt = 0L

  /** A new id for the press, to pass on to the next window. An older id stops working. */
  fun pass(at: Long): String = UUID.randomUUID().toString().also {
    id = it
    pressedAt = at
  }

  /** When it was pressed, the first time its id comes back in time. Otherwise null. */
  fun take(given: String?): Long? {
    if (given == null || given != id) return null
    id = null
    return pressedAt.takeIf { SystemClock.elapsedRealtime() - it <= LIMIT_MS }
  }
}

internal fun Context.isPhoneLocked(): Boolean {
  val keyguard = getSystemService(KeyguardManager::class.java) ?: return true
  return keyguard.isDeviceLocked || keyguard.isKeyguardLocked
}

/** Answers a start of the assistant. `press` is when the user pressed the button, or null for an app's start. */
internal fun Context.answerAssist(source: String, press: Long?, open: (Intent) -> Unit) {
  val state = AssistState(
    trusted = press != null,
    locked = isPhoneLocked(),
    dictating = DictationService.dictating || LiveCallService.dictating,
    field = DictationService.assistField(),
  )
  val route = routeAssist(state)
  // How this phone's button arrives. Never any text, app name or thread.
  Log.i("T3Assistant", "$source $state -> $route")
  fun listen() = open(AssistantActivity.intent(this, press))
  when (route) {
    AssistRoute.IGNORE -> Unit
    AssistRoute.STOP_DICTATION ->
      if (DictationService.dictating) DictationService.stopFromAssist() else LiveCallService.stopDictation()
    AssistRoute.UNLOCK -> if (press != null) open(AssistantUnlockActivity.intent(this, press))
    AssistRoute.REFUSE_PASSWORD -> Toast.makeText(this, R.string.t3_assistant_password, Toast.LENGTH_LONG).show()
    AssistRoute.DICTATE -> if (!DictationService.startFromAssist()) listen()
    AssistRoute.WAIT_FOR_TAP, AssistRoute.LISTEN -> listen()
  }
}
