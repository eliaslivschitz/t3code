package com.t3tools.assistant

import android.annotation.TargetApi
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.RemoteException
import android.os.SystemClock
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService
import android.speech.RecognitionService
import android.speech.SpeechRecognizer

/** Android keeps this bound while T3 is the default assistant. It listens for nothing by itself. */
@TargetApi(31)
class AssistantService : VoiceInteractionService() {
  override fun onReady() {
    super.onReady()
    setDisabledShowContext(
      VoiceInteractionSession.SHOW_WITH_ASSIST or VoiceInteractionSession.SHOW_WITH_SCREENSHOT,
    )
    ready = this
  }

  override fun onShutdown() {
    if (ready === this) ready = null
    super.onShutdown()
  }

  companion object {
    private var ready: AssistantService? = null

    /** Looks at the phone anew for a press whose answer had to wait until it was unlocked. */
    internal fun answerAgain(press: Long) {
      ready?.showSession(Bundle().apply { putString(AssistPress.ID, AssistPress.pass(press)) }, 0)
    }
  }
}

class AssistantSessionService : VoiceInteractionSessionService() {
  override fun onNewSession(args: Bundle?): VoiceInteractionSession = AssistantGesture(this)
}

private const val TRUSTED_SOURCES =
  VoiceInteractionSession.SHOW_SOURCE_ASSIST_GESTURE or VoiceInteractionSession.SHOW_SOURCE_PUSH_TO_TALK
private const val APP_SOURCES =
  VoiceInteractionSession.SHOW_SOURCE_APPLICATION or VoiceInteractionSession.SHOW_SOURCE_ACTIVITY

/** An app that calls Activity.showAssist always carries its own flag, which Android adds. */
internal fun startedBySystem(showFlags: Int) =
  showFlags and TRUSTED_SOURCES != 0 && showFlags and APP_SOURCES == 0

/** Sends the gesture on and hides at once. It draws no window, which would take the text field's focus. */
@TargetApi(31)
internal class AssistantGesture(context: Context) : VoiceInteractionSession(context) {
  override fun onPrepareShow(args: Bundle?, showFlags: Int) {
    super.onPrepareShow(args, showFlags)
    setUiEnabled(false)
  }

  override fun onShow(args: Bundle?, showFlags: Int) {
    super.onShow(args, showFlags)
    val press = if (startedBySystem(showFlags)) SystemClock.elapsedRealtime()
    else AssistPress.take(args?.getString(AssistPress.ID))
    context.answerAssist("flags=0x${showFlags.toString(16)}", press, ::startAssistantActivity)
    hide()
  }
}

/** The older way to start an assistant. Only Android's own interface may use it, and it gets the same answer. */
class AssistIntentActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (savedInstanceState == null && intent.action == Intent.ACTION_ASSIST && DefaultAssistant.state(this) == "chosen") {
      answerAssist("ACTION_ASSIST", SystemClock.elapsedRealtime(), ::startActivity)
    }
    finish()
  }
}

/**
 * Android wants a recognizer next to an assistant. T3 dictates only where the user sees it, so this
 * one refuses. It has no intent filter, because Android can make any recognizer it finds the default.
 */
class AssistantRecognitionService : RecognitionService() {
  override fun onStartListening(recognizerIntent: Intent?, listener: Callback) {
    try {
      listener.error(SpeechRecognizer.ERROR_CLIENT)
    } catch (_: RemoteException) {
      // The app that asked is gone.
    }
  }

  override fun onCancel(listener: Callback) = Unit

  override fun onStopListening(listener: Callback) = Unit
}
