package expo.modules.t3voicetranscription

import com.t3tools.assistant.AssistantActivity
import com.t3tools.assistant.DefaultAssistant
import com.t3tools.dictation.DictationService
import android.graphics.Bitmap
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import android.view.PixelCopy
import android.widget.Toast
import com.facebook.react.modules.websocket.WebSocketModule
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.modules.ModuleDefinitionBuilder
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine

class T3VoiceTranscriptionModule : Module() {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val hexRecorders = ConcurrentHashMap<String, HexPcmRecorder>()
  private var dictationStop: (() -> Unit)? = null
  private var pictures: ThreadPictures? = null
  private var picture: ThreadPictures.Picture? = null
  private val hangUp: () -> Unit = {
    duplex.value.hangUp {
      sendEvent("onLiveCallHangUp", emptyMap<String, Any>())
    }
  }
  private val duplex = lazy {
    LiveDuplexAudio(
      requireNotNull(appContext.reactContext),
      emitFrame = { frame, rate ->
        sendEvent("onLiveDuplexAudioFrame", mapOf("pcmBase64" to frame, "sampleRate" to rate))
      },
      emitEnded = { reason ->
        LiveCallService.stop(hangUp)
        sendEvent("onLiveDuplexAudioEnded", mapOf("reason" to reason))
      },
      emitPaused = { paused -> sendEvent("onLiveDuplexAudioPaused", mapOf("paused" to paused)) },
    )
  }

  private fun prepareDuplex(sampleRate: Int): Boolean {
    check(Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      "Live duplex audio requires Android 8.0 or later."
    }
    // A line can die without closing. It then answers no ping, and the call looks for a new one.
    WebSocketModule.setCustomClientBuilder { it.pingInterval(15, TimeUnit.SECONDS) }
    return duplex.value.prepare(sampleRate)
  }

  override fun definition() = ModuleDefinition {
    Name("T3VoiceTranscription")
    Events("onLiveDuplexAudioFrame", "onLiveDuplexAudioEnded", "onLiveDuplexAudioPaused", "onLiveCallHangUp", "onFloatingDictation", "onStopThreadRecording",
      "onThreadPicture", "onThreadPictureReleased", "onAssistantAgain")

    OnCreate {
      AssistantActivity.again = { sendEvent("onAssistantAgain") }
    }

    Function("takeAssistantPress") { AssistantActivity.takePress() }

    Function("defaultAssistant") { DefaultAssistant.state(requireNotNull(appContext.reactContext)) }

    AsyncFunction("openAssistantSettings") {
      DefaultAssistant.openSettings(requireNotNull(appContext.reactContext))
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("closeAssistant") { link: String? ->
      AssistantActivity.close(requireNotNull(appContext.reactContext), link)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("listenForDictation") { enabled: Boolean, ticket: String? ->
      DictationService.listen(if (enabled) { id, action ->
        sendEvent("onFloatingDictation", mapOf("id" to id, "action" to action))
      } else null, ticket)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("updateDictation") { id: String, phase: String, value: String ->
      DictationService.update(id, phase, value)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("startThreadRecordingService") { id: String, title: String, label: String, promise: Promise ->
      val activity = appContext.currentActivity
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || dictationStop != null ||
          (activity as? LifecycleOwner)?.lifecycle?.currentState != Lifecycle.State.RESUMED) {
        promise.resolve(false)
      } else {
        val stop: () -> Unit = {
          sendEvent("onStopThreadRecording", mapOf("id" to id))
        }
        dictationStop = stop
        LiveCallService.start(activity, title, "", label, stop, dictation = true) { started ->
          if (!started && dictationStop === stop) dictationStop = null
          promise.resolve(started)
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("saveThreadRecording") { label: String ->
      dictationStop?.let { LiveCallService.saving(it, label) }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("pauseThreadRecording") { label: String? ->
      dictationStop?.let { LiveCallService.paused(it, label) }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("offerThreadPictures") { id: String, directory: String, room: Int ->
      val stop = dictationStop ?: return@AsyncFunction
      val path = requireNotNull(android.net.Uri.parse(directory).path)
      val offered = ThreadPictures(File(path), room) { event, body ->
        sendEvent(event, body + ("id" to id))
      }
      pictures = offered
      LiveCallService.offerPictures(stop, offered)
    }.runOnQueue(Queues.MAIN)

    // Inside T3 the app draws the button, and no service is needed to see its own window.
    AsyncFunction("takeThreadPicture").Coroutine { atMillis: Double, held: Boolean ->
      withContext(Dispatchers.Main.immediate) {
        val view = appContext.currentActivity?.window?.decorView
        val target = pictures
        if (target == null || view == null) return@withContext tellPictureFailed(R.string.t3_picture_failed)
        if (!target.hasRoom) return@withContext tellPictureFailed(R.string.t3_picture_full)
        val taken = target.begin(atMillis.toLong(), held)
        picture = taken
        when (showsPassword(view)) {
          true -> return@withContext tellPictureFailed(R.string.t3_picture_password)
          null -> return@withContext tellPictureFailed(R.string.t3_picture_failed)
          false -> Unit
        }
        val saved = withContext(Dispatchers.IO) {
          copyForegroundWindow(maxOf(view.width, view.height))?.let { bitmap ->
            try {
              taken.save(bitmap)
            } finally {
              bitmap.recycle()
            }
          } ?: false
        }
        saved || tellPictureFailed(R.string.t3_picture_failed)
      }
    }

    AsyncFunction("releaseThreadPicture") { atMillis: Double ->
      picture?.release(atMillis.toLong())
      picture = null
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stopThreadRecordingService") {
      pictures?.close()
      pictures = null
      picture = null
      dictationStop?.let { LiveCallService.stop(it) }
      dictationStop = null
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
    AsyncFunction("prepareLiveDuplexAudio") { prepareDuplex(16_000) }
    AsyncFunction("prepareLiveDuplexAudioAtRate") { sampleRate: Int -> prepareDuplex(sampleRate) }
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

    defineHexPcmRecorder()

    OnActivityEntersBackground {
      setBackground(true)
    }

    OnActivityEntersForeground {
      setBackground(false)
    }

    OnDestroy {
      AssistantActivity.again = null
      WebSocketModule.setCustomClientBuilder(null)
      LiveCallService.stop(hangUp)
      dictationStop?.let { LiveCallService.stop(it) }
      pictures?.close()
      if (duplex.isInitialized()) duplex.value.stop()
      hexRecorders.values.toList().forEach { it.sharedObjectDidRelease() }
      scope.cancel()
    }
  }

  /** Only the active one listens. A call can start while a dictation still finishes. */
  private fun setBackground(background: Boolean) {
    dictationStop?.let { LiveCallService.setBackground(it, background) }
    LiveCallService.setBackground(hangUp, background)
  }

  private fun tellPictureFailed(message: Int): Boolean {
    appContext.reactContext?.let { Toast.makeText(it, message, Toast.LENGTH_LONG).show() }
    return false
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

  private suspend fun decode(uri: String, skipBytes: Long): ByteArray {
    val context = requireNotNull(appContext.reactContext)
    return withContext(Dispatchers.IO) {
      require(android.net.Uri.parse(uri).scheme == "file") { "Expected a local recording." }
      withRecordedPcm(context, uri) { pcm ->
        pcm.inputStream().use { stream ->
          stream.channel.position(minOf(skipBytes, pcm.length()))
          stream.readBytes()
        }
      }
    }
  }

  private fun ModuleDefinitionBuilder.defineDecodeRecording() {
    AsyncFunction("decodeRecording").Coroutine { uri: String -> decode(uri, 0) }
    AsyncFunction("decodeRecordingFrom").Coroutine { uri: String, fromMillis: Double ->
      decode(uri, fromMillis.toLong() * 32)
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
      Function("keepCopy") { recorder: HexPcmRecorder, uri: String -> recorder.keepCopy(uri) }
      Function("start") { recorder: HexPcmRecorder -> recorder.start() }
      AsyncFunction("reopen") Coroutine { recorder: HexPcmRecorder ->
        withContext(Dispatchers.IO) { recorder.reopen() }
      }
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
}
