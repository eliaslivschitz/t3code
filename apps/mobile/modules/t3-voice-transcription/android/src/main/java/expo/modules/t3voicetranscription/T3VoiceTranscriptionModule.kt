package expo.modules.t3voicetranscription

import android.content.res.Resources
import com.t3tools.dictation.DictationService
import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import android.view.PixelCopy
import com.facebook.react.modules.websocket.WebSocketModule
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.modules.ModuleDefinitionBuilder
import java.io.ByteArrayOutputStream
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine

class T3VoiceTranscriptionModule : Module() {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val lock = Any()
  private var operation: Pair<Int, Job>? = null
  private val recorders = ConcurrentHashMap<String, LiveVoiceRecorder>()
  private val hexRecorders = ConcurrentHashMap<String, HexPcmRecorder>()
  private val hangUp: () -> Unit = {
    duplex.value.hangUp {
      sendEvent("onLiveCallHangUp", emptyMap<String, Any>())
    }
  }
  private val duplex = lazy {
    LiveDuplexAudio(
      requireNotNull(appContext.reactContext),
      emitFrame = { frame -> sendEvent("onLiveDuplexAudioFrame", mapOf("pcmBase64" to frame)) },
      emitEnded = { reason ->
        LiveCallService.stop(hangUp)
        sendEvent("onLiveDuplexAudioEnded", mapOf("reason" to reason))
      },
      emitPaused = { paused -> sendEvent("onLiveDuplexAudioPaused", mapOf("paused" to paused)) },
    )
  }

  override fun definition() = ModuleDefinition {
    Name("T3VoiceTranscription")
    Events("onLiveDuplexAudioFrame", "onLiveDuplexAudioEnded", "onLiveDuplexAudioPaused", "onLiveCallHangUp", "onFloatingDictation")

    AsyncFunction("listenForDictation") { enabled: Boolean, ticket: String? ->
      if (Build.VERSION.SDK_INT >= 33) {
        DictationService.listen(if (enabled) { id, action ->
          sendEvent("onFloatingDictation", mapOf("id" to id, "action" to action))
        } else null, ticket)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("updateDictation") { id: String, phase: String, value: String ->
      if (Build.VERSION.SDK_INT >= 33) DictationService.update(id, phase, value)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("startLiveCallService") { title: String, text: String, label: String, promise: Promise ->
      val activity = appContext.currentActivity
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
          !duplex.isInitialized() || !duplex.value.isRunning ||
          (activity as? LifecycleOwner)?.lifecycle?.currentState != Lifecycle.State.RESUMED) {
        promise.resolve(false)
      } else {
        LiveCallService.start(activity, title, text, label, hangUp) { promise.resolve(it) }
      }
    }.runOnQueue(Queues.MAIN)

    defineDecodeRecording()
    Function("isLiveDuplexAudioAvailable") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.O }
    AsyncFunction("prepareLiveDuplexAudio") {
      check(Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        "Live duplex audio requires Android 8.0 or later."
      }
      // A line can die without closing. It then answers no ping, and the call looks for a new one.
      WebSocketModule.setCustomClientBuilder { it.pingInterval(15, TimeUnit.SECONDS) }
      duplex.value.prepare()
    }
    AsyncFunction("startLiveDuplexAudio") {
      check(Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        "Live duplex audio requires Android 8.0 or later."
      }
      duplex.value.start()
    }
    AsyncFunction("writeLiveDuplexAudio") { pcm: String -> duplex.value.write(pcm) }
    AsyncFunction("flushLiveDuplexAudio") { duplex.value.flush() }
    AsyncFunction("stopLiveDuplexAudio").Coroutine<Unit> {
      WebSocketModule.setCustomClientBuilder(null)
      try {
        if (duplex.isInitialized()) duplex.value.stop()
      } finally {
        withContext(Dispatchers.Main.immediate) { LiveCallService.stop(hangUp) }
      }
    }
    AsyncFunction("captureLiveScreenFrameAsync").Coroutine { maxDimension: Int, quality: Int ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return@Coroutine null
      withContext(Dispatchers.IO) {
        val bitmap = copyForegroundWindow(maxDimension) ?: return@withContext null
        try {
          val jpeg = ByteArrayOutputStream()
          if (bitmap.compress(Bitmap.CompressFormat.JPEG, quality.coerceIn(0, 100), jpeg)) {
            Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP)
          } else null
        } finally {
          bitmap.recycle()
        }
      }
    }

    AsyncFunction("checkAvailability").Coroutine<Boolean> {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
        false
      } else {
        withContext(Dispatchers.IO) {
          val context = requireNotNull(appContext.reactContext)
          val locale = speechLocale(Resources.getSystem().configuration.locales[0])
          isGoogleVoiceTranscriptionSupported { MlKitSpeechClient(context, locale, it) }
        }
      }
    }

    AsyncFunction("prepare") { id: Int, promise: Promise ->
      runOperation(id, promise, "preparation-failed") {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
          throw VoiceTranscriptionException(
            "unavailable",
            "Voice transcription requires Android 12 or later."
          )
        }
        val context = requireNotNull(appContext.reactContext)
        val locale = speechLocale(Resources.getSystem().configuration.locales[0])
        val mode = prepareGoogleVoiceTranscription { MlKitSpeechClient(context, locale, it) }
        mapOf("locale" to locale.toLanguageTag(), "mode" to mode)
      }
    }

    AsyncFunction("transcribe") {
        id: Int,
        uri: String,
        language: String,
        mode: Int,
        promise: Promise
      ->
      runOperation(id, promise, "transcription-failed") {
        val context = requireNotNull(appContext.reactContext)
        MlKitSpeechClient(context, Locale.forLanguageTag(language), mode).use { it.transcribe(uri) }
      }
    }

    AsyncFunction("startLive") {
        id: Int,
        uri: String,
        language: String,
        mode: Int,
        promise: Promise
      ->
      runOperation(id, promise, "transcription-failed") {
        val recorder = recorders.values.firstOrNull { it.uri == uri }
          ?: error("The voice recording is no longer available.")
        val context = requireNotNull(appContext.reactContext)
        MlKitSpeechClient(context, Locale.forLanguageTag(language), mode).use {
          recorder.transcribe(uri, it)
        }
      }
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      defineLiveRecorder()
    }
    defineHexPcmRecorder()

    AsyncFunction("cancel") { id: Int, promise: Promise ->
      scope.launch {
        val job = synchronized(lock) { operation?.takeIf { it.first == id }?.second }
        job?.cancelAndJoin()
        promise.resolve(null)
      }
    }

    OnDestroy {
      WebSocketModule.setCustomClientBuilder(null)
      LiveCallService.stop(hangUp)
      if (duplex.isInitialized()) duplex.value.stop()
      recorders.values.toList().forEach { it.sharedObjectDidRelease() }
      hexRecorders.values.toList().forEach { it.sharedObjectDidRelease() }
      scope.cancel()
    }
  }

  private suspend fun copyForegroundWindow(maxDimension: Int): Bitmap? = suspendCoroutine { result ->
    val main = Handler(Looper.getMainLooper())
    main.post {
      val activity = appContext.currentActivity
      val view = activity?.window?.decorView
      // The share menu briefly owns window focus while the activity is still resumed.
      fun foreground() = (activity as? LifecycleOwner)?.lifecycle?.currentState == Lifecycle.State.RESUMED
      if (activity == null || view == null || !foreground() || !view.isShown || activity.isFinishing ||
          activity.isDestroyed || view.width <= 0 || view.height <= 0 || maxDimension <= 0) {
        result.resume(null)
        return@post
      }
      val scale = minOf(1.0, maxDimension.toDouble() / maxOf(view.width, view.height))
      val bitmap = Bitmap.createBitmap(maxOf(1, (view.width * scale).toInt()),
        maxOf(1, (view.height * scale).toInt()), Bitmap.Config.ARGB_8888)
      try {
        PixelCopy.request(activity.window, bitmap, { status ->
          if (status == PixelCopy.SUCCESS && foreground() && view.isShown && !activity.isDestroyed) {
            result.resume(bitmap)
          } else {
            bitmap.recycle()
            result.resume(null)
          }
        }, main)
      } catch (_: IllegalArgumentException) {
        bitmap.recycle()
        result.resume(null)
      }
    }
  }

  private fun ModuleDefinitionBuilder.defineDecodeRecording() {
    AsyncFunction("decodeRecording").Coroutine { uri: String ->
      val context = requireNotNull(appContext.reactContext)
      withContext(Dispatchers.IO) {
        require(android.net.Uri.parse(uri).scheme == "file") { "Expected a local recording." }
        withRecordedPcm(context, uri) { pcm -> pcm.readBytes() }
      }
    }
  }

  private fun ModuleDefinitionBuilder.defineLiveRecorder() {
    Class(LiveVoiceRecorder::class) {
      Constructor {
        check(Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
        LiveVoiceRecorder(requireNotNull(appContext.reactContext), appContext, scope) {
          recorders.remove(it)
        }.also { recorders[it.id] = it }
      }
      Property("uri") { recorder -> recorder.uri }
      AsyncFunction("prepareToRecordAsync") Coroutine { recorder: LiveVoiceRecorder ->
        withContext(Dispatchers.IO) { recorder.prepare() }
      }
      Function("record") { recorder: LiveVoiceRecorder -> recorder.record() }
      AsyncFunction("stop") Coroutine { recorder: LiveVoiceRecorder -> recorder.stop() }
      Function("getStatus") { recorder: LiveVoiceRecorder -> recorder.status() }
      Function("getAvailableInputs") { recorder: LiveVoiceRecorder -> recorder.inputs() }
      AsyncFunction("setInput") Coroutine { recorder: LiveVoiceRecorder, uid: String ->
        recorder.setInput(uid)
      }
      Function("cancelInputSelection") { recorder: LiveVoiceRecorder ->
        recorder.cancelInputSelection()
      }
    }
  }

  private fun ModuleDefinitionBuilder.defineHexPcmRecorder() {
    Class(HexPcmRecorder::class) {
      Constructor {
        HexPcmRecorder(requireNotNull(appContext.reactContext), appContext, scope) {
          hexRecorders.remove(it)
        }.also { hexRecorders[it.id] = it }
      }
      AsyncFunction("prepareToRecordAsync") Coroutine { recorder: HexPcmRecorder ->
        withContext(Dispatchers.IO) { recorder.prepare() }
      }
      AsyncFunction("prepareVoiceMessageAsync") Coroutine { recorder: HexPcmRecorder ->
        withContext(Dispatchers.IO) { recorder.prepareVoiceMessage() }
      }
      Function("start") { recorder: HexPcmRecorder -> recorder.start() }
      AsyncFunction("readFrame") Coroutine { recorder: HexPcmRecorder -> recorder.readFrame() }
      AsyncFunction("stop") Coroutine { recorder: HexPcmRecorder -> recorder.stop() }
      AsyncFunction("cancel") Coroutine { recorder: HexPcmRecorder -> recorder.cancel() }
      Function("getStatus") { recorder: HexPcmRecorder -> recorder.status() }
      Function("getAvailableInputs") { recorder: HexPcmRecorder -> recorder.inputs() }
      AsyncFunction("setInput") Coroutine { recorder: HexPcmRecorder, uid: String ->
        recorder.setInput(uid)
      }
      Function("cancelInputSelection") { recorder: HexPcmRecorder ->
        recorder.cancelInputSelection()
      }
    }
  }

  private fun runOperation(
    id: Int,
    promise: Promise,
    errorCode: String,
    block: suspend () -> Any?
  ) {
    var result: Result<Any?>? = null
    val job = scope.launch(start = CoroutineStart.LAZY) {
      result = runCatching { block() }
    }
    synchronized(lock) {
      if (operation != null) {
        job.cancel()
        promise.reject("busy", "Another voice transcription is already active.", null)
        return
      }
      operation = id to job
    }
    job.invokeOnCompletion { cause ->
      synchronized(lock) { if (operation?.first == id) operation = null }
      val outcome = cause?.let { Result.failure<Any?>(it) } ?: result
        ?: Result.failure(CancellationException("Voice transcription was cancelled."))
      outcome.fold(
        onSuccess = { promise.resolve(it) },
        onFailure = { error ->
          val code = voiceTranscriptionErrorCode(error, errorCode)
          promise.reject(code, error.message, error)
        }
      )
    }
    job.start()
  }
}
