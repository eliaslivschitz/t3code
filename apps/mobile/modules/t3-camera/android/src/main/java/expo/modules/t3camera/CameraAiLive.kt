package expo.modules.t3camera

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.util.Log
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Content
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Conversation
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.Message
import com.google.ai.edge.litertlm.MessageCallback
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONArray
import org.json.JSONObject

private const val TAG = "CameraAiLive"
private const val AUDIO_SAMPLE_RATE = 16_000

enum class CameraAiLiveMode(val wire: String) {
  OFF("off"),
  FASTVLM("fastvlm"),
  GEMMA4("gemma4"),
  COMBO("combo");

  companion object {
    fun fromWire(value: String?): CameraAiLiveMode =
      entries.firstOrNull { it.wire == value } ?: OFF
  }
}

enum class CameraAiOutputMode(val wire: String) {
  BUBBLE("bubble"),
  TTS("tts"),
  BOTH("both");

  val showBubble: Boolean get() = this == BUBBLE || this == BOTH
  val speakAloud: Boolean get() = this == TTS || this == BOTH

  companion object {
    fun fromWire(value: String?): CameraAiOutputMode =
      entries.firstOrNull { it.wire == value } ?: BUBBLE
  }
}

data class CameraAiLiveSettings(
  val outputMode: CameraAiOutputMode = CameraAiOutputMode.BUBBLE,
  val language: String = "auto",
  val customPrompt: String = "",
  val maxOutputTokens: Int = 160,
  val scoutIntervalMs: Long = 3_500L,
  val keepMemory: Boolean = false,
  val fastVlmBackend: String = "npu",
  val gemmaBackend: String = "gpu",
)

/**
 * Orchestrates live multimodal camera AI using LiteRT-LM 0.21:
 * - `fastvlm`: continuous low-latency scene scout on the chosen processor.
 * - `gemma4`: camera frame + 16kHz PCM mic audio -> Gemma 4 E2B -> live streaming bubble and/or Android TTS.
 * - `combo`: FastVLM provides fast scene context while Gemma 4 handles spoken Q&A and reasoning.
 */
class CameraAiLive(
  private val context: Context,
  private val captureFrame: () -> Bitmap?,
  private val onState: (Map<String, Any?>) -> Unit,
  private val onObservation: (Map<String, Any?>) -> Unit,
) : Closeable {
  private val executor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "t3camera-ai-live").apply { priority = Thread.NORM_PRIORITY - 1 }
  }
  private val busy = AtomicBoolean(false)
  private val micActive = AtomicBoolean(false)

  @Volatile var mode: CameraAiLiveMode = CameraAiLiveMode.OFF
    private set
  @Volatile var settings: CameraAiLiveSettings = CameraAiLiveSettings()
    private set
  @Volatile var latestSceneContext: String = ""
    private set
  @Volatile var stateLabel: String = "idle"
    private set

  private var fastEngine: Engine? = null
  private var fastEngineBackend: String = ""
  private var gemmaEngine: Engine? = null
  private var gemmaEngineBackend: String = ""
  private var persistentConversation: Conversation? = null
  private var tts: TextToSpeech? = null
  private var ttsReady = false
  private var lastScoutMs = 0L

  @Volatile private var scoutLoopRunning = false
  private var scoutThread: Thread? = null

  private fun ensureTts() {
    if (!settings.outputMode.speakAloud) return
    if (tts != null) return
    tts = TextToSpeech(context) { status ->
      ttsReady = status == TextToSpeech.SUCCESS
      if (ttsReady) applyTtsLanguage()
    }
  }

  private fun applyTtsLanguage() {
    val engine = tts ?: return
    val locale = when (settings.language) {
      "he" -> Locale.forLanguageTag("he-IL")
      "en" -> Locale.US
      else -> Locale.getDefault()
    }
    val chosen = if (engine.isLanguageAvailable(locale) >= TextToSpeech.LANG_AVAILABLE) {
      locale
    } else {
      Locale.US
    }
    engine.language = chosen
  }

  private fun speak(text: String) {
    if (!settings.outputMode.speakAloud || !ttsReady || text.isBlank()) return
    applyTtsLanguage()
    tts?.speak(text.take(400), TextToSpeech.QUEUE_FLUSH, null, "t3camera-live")
  }

  fun updateSettings(next: CameraAiLiveSettings) {
    val prev = settings
    settings = next
    if (next.outputMode.speakAloud) ensureTts() else tts?.stop()
    if (!next.keepMemory) {
      executor.execute {
        runCatching { persistentConversation?.close() }
        persistentConversation = null
      }
    }
    if (mode != CameraAiLiveMode.OFF && (
        prev.fastVlmBackend != next.fastVlmBackend ||
        prev.gemmaBackend != next.gemmaBackend
      )
    ) {
      val current = mode
      mode = CameraAiLiveMode.OFF
      setMode(current)
      return
    }
    emitState(stateLabel, "")
  }

  fun resetConversation() {
    executor.execute {
      runCatching { persistentConversation?.close() }
      persistentConversation = null
      latestSceneContext = ""
      emitState(stateLabel, "Conversation cleared")
    }
  }

  fun stopListening() {
    micActive.set(false)
  }

  fun setMode(next: CameraAiLiveMode) {
    if (next == mode) return
    mode = next
    emitState("loading", "Switching to ${next.wire}...")
    executor.execute {
      try {
        stopScoutLoop()
        runCatching { persistentConversation?.close() }
        persistentConversation = null
        if (next == CameraAiLiveMode.OFF) {
          releaseEngines()
          emitState("idle", "")
          return@execute
        }
        if (settings.outputMode.speakAloud) ensureTts()
        if (next == CameraAiLiveMode.FASTVLM || next == CameraAiLiveMode.COMBO) {
          if (fastEngine == null || fastEngineBackend != settings.fastVlmBackend) {
            closeEngine(fastEngine)
            fastEngine = null
            fastEngine = initEngine(
              modelId = CameraAiModels.fastVlmId(settings.fastVlmBackend),
              backendChoice = settings.fastVlmBackend,
              withAudio = false,
            )
            fastEngineBackend = settings.fastVlmBackend
          }
          startScoutLoop()
        } else {
          closeEngine(fastEngine)
          fastEngine = null
          fastEngineBackend = ""
        }
        if (next == CameraAiLiveMode.GEMMA4 || next == CameraAiLiveMode.COMBO) {
          if (gemmaEngine == null || gemmaEngineBackend != settings.gemmaBackend) {
            closeEngine(gemmaEngine)
            gemmaEngine = null
            gemmaEngine = initEngine(
              modelId = "gemma4",
              backendChoice = settings.gemmaBackend,
              withAudio = true,
            )
            gemmaEngineBackend = settings.gemmaBackend
          }
        } else {
          closeEngine(gemmaEngine)
          gemmaEngine = null
          gemmaEngineBackend = ""
        }
        emitState("ready", "Live mode ready: ${next.wire}")
      } catch (error: Throwable) {
        Log.e(TAG, "Failed to initialize live mode $next", error)
        mode = CameraAiLiveMode.OFF
        stopScoutLoop()
        releaseEngines()
        emitState("error", error.message ?: "Live model failed to load")
      }
    }
  }

  /** Runs a single live question on the current camera frame, optionally recording [audioSeconds] of mic input. */
  fun ask(prompt: String?, audioSeconds: Int = 0) {
    if (mode == CameraAiLiveMode.OFF) {
      emitState("error", "Enable FastVLM or Gemma 4 first.")
      return
    }
    if (!busy.compareAndSet(false, true)) return
    executor.execute {
      try {
        val pcm = if (audioSeconds > 0 && (mode == CameraAiLiveMode.GEMMA4 || mode == CameraAiLiveMode.COMBO)) {
          emitState("listening", "Listening...")
          recordMicPcm(audioSeconds.coerceIn(1, 8))
        } else {
          null
        }
        val frame = captureFrame() ?: error("No camera frame available.")
        val jpeg = encodeJpeg(frame)
        frame.recycle()

        val engine = when (mode) {
          CameraAiLiveMode.FASTVLM -> fastEngine ?: error("FastVLM is not loaded.")
          CameraAiLiveMode.GEMMA4, CameraAiLiveMode.COMBO -> gemmaEngine ?: error("Gemma 4 is not loaded.")
          CameraAiLiveMode.OFF -> error("Live AI is off.")
        }
        val source = if (mode == CameraAiLiveMode.FASTVLM) "fastvlm" else "gemma4"
        val backendLabel = if (source == "fastvlm") {
          "LiteRT-LM ${settings.fastVlmBackend.uppercase(Locale.US)}"
        } else {
          "LiteRT-LM ${settings.gemmaBackend.uppercase(Locale.US)}"
        }
        val questionText = buildPromptText(prompt, hasAudio = pcm != null && pcm.isNotEmpty())
        val contents = buildList {
          add(Content.ImageBytes(jpeg))
          if (pcm != null && pcm.isNotEmpty()) add(Content.AudioBytes(encodeMicWav(pcm)))
          add(Content.Text(questionText))
        }
        emitState("thinking", "Analyzing frame...")
        val started = SystemClock.elapsedRealtime()
        val answer = runStreamingConversation(
          engine = engine,
          contents = contents,
          reuseConversation = settings.keepMemory && source == "gemma4",
          source = source,
          backendLabel = backendLabel,
        )
        val elapsed = SystemClock.elapsedRealtime() - started
        if (answer.isNotBlank()) {
          latestSceneContext = answer
          onObservation(
            mapOf(
              "source" to source,
              "backend" to backendLabel,
              "text" to answer,
              "streaming" to false,
              "latencyMs" to elapsed.toDouble(),
              "timestampMs" to System.currentTimeMillis().toDouble(),
            ),
          )
          speak(answer)
        }
        emitState("ready", "")
      } catch (error: Throwable) {
        Log.e(TAG, "Live ask failed", error)
        emitState("error", error.message ?: "Live inference failed")
      } finally {
        busy.set(false)
      }
    }
  }

  private fun buildPromptText(overridePrompt: String?, hasAudio: Boolean): String = buildString {
    val chosen = overridePrompt?.takeIf { it.isNotBlank() } ?: settings.customPrompt.takeIf { it.isNotBlank() }
    if (chosen != null) {
      append(chosen)
    } else if (hasAudio) {
      append("Answer the user's spoken question concisely about what you see in the camera.")
    } else {
      append("Briefly describe what is in view right now (one short sentence).")
    }
    when (settings.language) {
      "he" -> append(" Respond in concise Hebrew.")
      "en" -> append(" Respond in concise English.")
    }
    if (mode == CameraAiLiveMode.COMBO && latestSceneContext.isNotBlank()) {
      append(" Latest NPU scout note: ")
      append(latestSceneContext)
    }
  }

  private fun initEngine(modelId: String, backendChoice: String, withAudio: Boolean): Engine {
    val file = CameraAiModels.primaryFile(context, modelId)
      ?: error("Download ${CameraAiModels.spec(modelId)?.name ?: modelId} first.")
    val backend = when (backendChoice) {
      "npu" -> Backend.NPU(nativeLibraryDir = context.applicationInfo.nativeLibraryDir)
      "cpu" -> Backend.CPU()
      else -> Backend.GPU()
    }
    val config = EngineConfig(
      modelPath = file.absolutePath,
      backend = backend,
      visionBackend = backend,
      audioBackend = if (withAudio) Backend.CPU() else null,
      cacheDir = context.cacheDir.path,
    )
    val engine = Engine(config)
    engine.initialize()
    return engine
  }

  private fun runStreamingConversation(
    engine: Engine,
    contents: List<Content>,
    reuseConversation: Boolean,
    source: String,
    backendLabel: String,
  ): String {
    val conversation = if (reuseConversation) {
      persistentConversation ?: engine.createConversation().also { persistentConversation = it }
    } else {
      engine.createConversation()
    }
    val builder = StringBuilder()
    val done = CountDownLatch(1)
    var failure: Throwable? = null
    var lastStreamEmitMs = 0L
    try {
      val message = Message.user(Contents.of(contents))
      conversation.sendMessageStream(
        message = message,
        callback = object : MessageCallback {
          override fun onMessage(message: Message) {
            val piece = message.toString()
            if (piece.isEmpty()) return
            builder.append(piece)
            val now = SystemClock.elapsedRealtime()
            if (settings.outputMode.showBubble && now - lastStreamEmitMs >= 110L) {
              lastStreamEmitMs = now
              onObservation(
                mapOf(
                  "source" to source,
                  "backend" to backendLabel,
                  "text" to builder.toString().trim(),
                  "streaming" to true,
                  "timestampMs" to System.currentTimeMillis().toDouble(),
                ),
              )
            }
          }

          override fun onDone() {
            done.countDown()
          }

          override fun onError(throwable: Throwable) {
            failure = throwable
            done.countDown()
          }
        },
        maxOutputToken = settings.maxOutputTokens.coerceIn(32, 512),
      )
      done.await(45, TimeUnit.SECONDS)
      failure?.let { throw it }
      return builder.toString().trim()
    } finally {
      if (!reuseConversation) {
        runCatching { conversation.close() }
      }
    }
  }

  private fun startScoutLoop() {
    if (scoutLoopRunning) return
    scoutLoopRunning = true
    scoutThread = Thread({
      while (scoutLoopRunning && (mode == CameraAiLiveMode.FASTVLM || mode == CameraAiLiveMode.COMBO)) {
        val now = SystemClock.elapsedRealtime()
        val interval = settings.scoutIntervalMs.coerceIn(1_500L, 15_000L)
        if (now - lastScoutMs >= interval && busy.compareAndSet(false, true)) {
          lastScoutMs = now
          try {
            val engine = fastEngine ?: continue
            val frame = captureFrame() ?: continue
            val jpeg = encodeJpeg(frame)
            frame.recycle()
            val started = SystemClock.elapsedRealtime()
            val prompt = when (settings.language) {
              "he" -> "Describe the main subject and scene in 10 words or fewer in Hebrew."
              else -> "Describe the main subject and scene in 10 words or fewer."
            }
            val note = runStreamingConversation(
              engine = engine,
              contents = listOf(Content.ImageBytes(jpeg), Content.Text(prompt)),
              reuseConversation = false,
              source = "fastvlm",
              backendLabel = "LiteRT-LM ${settings.fastVlmBackend.uppercase(Locale.US)}",
            )
            val elapsed = SystemClock.elapsedRealtime() - started
            if (note.isNotBlank()) {
              latestSceneContext = note
              onObservation(
                mapOf(
                  "source" to "fastvlm",
                  "backend" to "LiteRT-LM ${settings.fastVlmBackend.uppercase(Locale.US)}",
                  "text" to note,
                  "streaming" to false,
                  "latencyMs" to elapsed.toDouble(),
                  "timestampMs" to System.currentTimeMillis().toDouble(),
                ),
              )
            }
          } catch (error: Throwable) {
            Log.w(TAG, "FastVLM scout pass skipped: ${error.message}")
          } finally {
            busy.set(false)
          }
        }
        try {
          Thread.sleep(250L)
        } catch (_: InterruptedException) {
          break
        }
      }
    }, "t3camera-fastvlm-scout").apply { start() }
  }

  private fun stopScoutLoop() {
    scoutLoopRunning = false
    scoutThread?.interrupt()
    scoutThread = null
  }

  @SuppressLint("MissingPermission")
  private fun recordMicPcm(seconds: Int): ByteArray {
    val minBuf = AudioRecord.getMinBufferSize(
      AUDIO_SAMPLE_RATE,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
    ).coerceAtLeast(AUDIO_SAMPLE_RATE / 2)
    val recorder = AudioRecord(
      MediaRecorder.AudioSource.MIC,
      AUDIO_SAMPLE_RATE,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
      minBuf,
    )
    val targetBytes = AUDIO_SAMPLE_RATE * 2 * seconds
    val out = ByteArrayOutputStream(targetBytes)
    val chunk = ByteArray(4096)
    micActive.set(true)
    try {
      recorder.startRecording()
      while (out.size() < targetBytes && micActive.get()) {
        val read = recorder.read(chunk, 0, chunk.size)
        // An error comes back at once, so asking again would spin until listening stops.
        if (read < 0) break
        out.write(chunk, 0, read)
      }
    } finally {
      micActive.set(false)
      runCatching { recorder.stop() }
      runCatching { recorder.release() }
    }
    return out.toByteArray()
  }

  // LiteRT-LM decodes AudioBytes as an audio file. AudioRecord supplies headerless mono PCM16.
  private fun encodeMicWav(pcm: ByteArray): ByteArray =
    ByteBuffer.allocate(44 + pcm.size).order(ByteOrder.LITTLE_ENDIAN).apply {
      put("RIFF".toByteArray())
      putInt(36 + pcm.size)
      put("WAVEfmt ".toByteArray())
      putInt(16)
      putShort(1) // PCM
      putShort(1) // mono
      putInt(AUDIO_SAMPLE_RATE)
      putInt(AUDIO_SAMPLE_RATE * 2)
      putShort(2) // bytes per frame
      putShort(16) // bits per sample
      put("data".toByteArray())
      putInt(pcm.size)
      put(pcm)
    }.array()

  private fun encodeJpeg(bitmap: Bitmap): ByteArray {
    val maxSide = 512
    val scale = maxSide.toFloat() / maxOf(bitmap.width, bitmap.height).coerceAtLeast(1)
    val scaled = if (scale < 1f) {
      Bitmap.createScaledBitmap(
        bitmap,
        (bitmap.width * scale).toInt().coerceAtLeast(1),
        (bitmap.height * scale).toInt().coerceAtLeast(1),
        true,
      )
    } else {
      bitmap
    }
    return ByteArrayOutputStream().use { out ->
      scaled.compress(Bitmap.CompressFormat.JPEG, 82, out)
      if (scaled !== bitmap) scaled.recycle()
      out.toByteArray()
    }
  }

  private fun emitState(state: String, detail: String) {
    stateLabel = state
    onState(
      mapOf(
        "mode" to mode.wire,
        "state" to state,
        "detail" to detail,
        "sceneContext" to latestSceneContext,
        "outputMode" to settings.outputMode.wire,
        "speakReplies" to settings.outputMode.speakAloud,
        "language" to settings.language,
        "keepMemory" to settings.keepMemory,
      ),
    )
  }

  private fun closeEngine(engine: Engine?) {
    if (engine == null) return
    runCatching { engine.close() }
  }

  private fun releaseEngines() {
    runCatching { persistentConversation?.close() }
    persistentConversation = null
    closeEngine(fastEngine)
    closeEngine(gemmaEngine)
    fastEngine = null
    gemmaEngine = null
    fastEngineBackend = ""
    gemmaEngineBackend = ""
  }

  override fun close() {
    stopScoutLoop()
    micActive.set(false)
    executor.execute {
      releaseEngines()
      runCatching { tts?.stop() }
      runCatching { tts?.shutdown() }
      tts = null
    }
    executor.shutdown()
  }
}

/** Records timestamped AI observations alongside each camera take for T3 desktop handoff. */
class CameraAiSidecarStore(private val context: Context) {
  private val dir: File
    get() = File(context.filesDir, "camera-ai/sidecars").apply { mkdirs() }

  private var activeTakeId: String? = null
  private var activeEffect: String = "none"
  private var activeVisionModel: String? = null
  private var activeLiveMode: String = "off"
  private val entries = mutableListOf<JSONObject>()

  @Synchronized
  fun begin(takeId: String, effect: String, visionModel: String?, liveMode: String) {
    activeTakeId = takeId
    activeEffect = effect
    activeVisionModel = visionModel
    activeLiveMode = liveMode
    entries.clear()
  }

  @Synchronized
  fun record(observation: Map<String, Any?>) {
    // A vision model answers more than once a second and would leave no room for the others.
    val source = observation["source"]
    if (activeTakeId == null || entries.count { it.opt("source") == source } >= 120) return
    val obj = JSONObject()
    for ((key, value) in observation) {
      if (value != null) obj.put(key, value)
    }
    entries.add(obj)
  }

  @Synchronized
  fun finish(takeId: String) {
    if (activeTakeId != takeId) return
    val payload = JSONObject().apply {
      put("takeId", takeId)
      put("effect", activeEffect)
      put("visionModel", activeVisionModel ?: JSONObject.NULL)
      put("liveMode", activeLiveMode)
      put("observations", JSONArray(entries))
    }
    runCatching { File(dir, "$takeId.json").writeText(payload.toString(2)) }
    activeTakeId = null
    entries.clear()
  }

  fun read(takeId: String): String? {
    val file = File(dir, "$takeId.json")
    return if (file.isFile) file.readText() else null
  }
}
