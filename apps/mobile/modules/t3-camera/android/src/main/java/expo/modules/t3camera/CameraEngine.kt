package expo.modules.t3camera

import android.annotation.SuppressLint
import android.content.Context
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CameraMetadata
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.CaptureResult
import android.hardware.camera2.TotalCaptureResult
import android.hardware.camera2.params.MeteringRectangle
import android.hardware.camera2.params.OutputConfiguration
import android.hardware.camera2.params.SessionConfiguration
import android.hardware.display.DisplayManager
import android.media.AudioManager
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import android.os.StatFs
import android.os.SystemClock
import android.util.Base64
import android.util.Range
import android.view.Display
import android.view.OrientationEventListener
import android.view.Surface
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import androidx.annotation.RequiresApi
import org.json.JSONObject
import java.util.concurrent.Executor
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.math.abs
import kotlin.math.roundToInt

data class CameraControls(
  val zoom: Float = 1f,
  val ev: Int = 0,
  val aeLocked: Boolean = false,
  val manualIso: Int? = null,
  val manualExposureNs: Long? = null,
  val focusLocked: Boolean = false,
  val focusDistance: Float? = null,
  val awbMode: Int = CameraMetadata.CONTROL_AWB_MODE_AUTO,
  val awbLocked: Boolean = false,
  val stabilization: Boolean = true,
  /** Front lens only. Preview and file stay in step: both mirrored, or neither. */
  val mirrorFront: Boolean = true,
)

/**
 * Owns the camera, the GL hub, the audio input and the take being recorded. It is a process
 * singleton so a take survives the camera screen being unmounted, folded or backgrounded.
 */
@SuppressLint("StaticFieldLeak")
@RequiresApi(Build.VERSION_CODES.BAKLAVA)
object CameraEngine {
  private lateinit var context: Context
  private lateinit var manager: CameraManager
  lateinit var store: TakeStore
    private set
  var emit: (String, Map<String, Any?>) -> Unit = { _, _ -> }

  private val thread = HandlerThread("t3camera").apply { start() }
  private val handler = Handler(thread.looper)
  private val executor = Executor { handler.post(it) }

  @Volatile private var renderer: GlRenderer? = null
  private var device: CameraDevice? = null
  private var session: CameraCaptureSession? = null
  private var lenses: List<LensCapabilities> = emptyList()
  var lens: LensCapabilities? = null
    private set
  var mode: CaptureMode? = null
    private set
  private var controls = CameraControls()
  /** Pinch updates this immediately so consecutive gesture frames compound correctly. */
  @Volatile var zoom = 1f
  private var focusRegion: MeteringRectangle? = null
  private var lastResult: TotalCaptureResult? = null

  @Volatile private var audio: AudioCapture? = null
  private var audioChoice = "auto"
  private var audioRoutes = mutableListOf<String>()

  /** The vision models that run now, by model id. Replaced as a whole, under [aiVisionLock]. */
  @Volatile private var aiVisions: Map<String, CameraAiVision> = emptyMap()
  /** The ones that are still starting. */
  private var aiVisionStarts: Map<String, CameraAiVision> = emptyMap()
  private var aiVisionProblems: Map<String, String> = emptyMap()
  @Volatile private var aiVisionRequest: AiVisionRequest? = null
  private val aiVisionLock = Any()
  private val aiUpscaler = java.util.concurrent.atomic.AtomicReference<CameraAiVision?>()
  private var aiLive: CameraAiLive? = null
  private var aiSidecar: CameraAiSidecarStore? = null
  @Volatile private var aiEffect: CameraAiEffect = CameraAiEffect.NONE
  @Volatile private var aiEffectStrength: Float = 0.8f
  @Volatile private var aiEffectCode: String? = null
  @Volatile private var aiNightDenoise: Float = 0.5f
  @Volatile private var aiMaskFeather: Float = 0.5f
  @Volatile private var aiBlurRadius: Float = 0.65f
  @Volatile private var aiInvertMask: Boolean = false
  @Volatile private var aiZoomFrame: Float = 0f
  @Volatile private var aiVisionIntervalMs: Long = 100L
  @Volatile private var aiAutoNight: Boolean = false
  @Volatile private var aiSidecarEnabled: Boolean = true
  @Volatile private var aiLatestObservation: Map<String, Any?>? = null

  /** The models that should run, each on its processor, and the one whose mask the effect uses. */
  class AiVisionRequest(val wanted: Map<String, CameraAiProcessor>, val maskModelId: String?)

  private class Recording(
    val take: TakeStore.OpenTake,
    val writer: TakeWriter,
    val video: VideoEncoder,
    val startedAt: Long,
    val wakeLock: PowerManager.WakeLock,
  )

  @Volatile private var recording: Recording? = null
  private var orientationListener: OrientationEventListener? = null
  @Volatile private var deviceOrientation = 0
  private var statusRunning = false
  private var initialized = false

  @Synchronized
  fun initialize(appContext: Context) {
    if (initialized) return
    context = appContext.applicationContext
    manager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
    store = TakeStore(context)
    store.recover()
    aiSidecar = CameraAiSidecarStore(context)
    initialized = true
  }

  val isRecording get() = recording != null

  fun capabilities(): List<LensCapabilities> {
    if (lenses.isEmpty()) lenses = probeLenses(manager)
    return lenses
  }

  fun audioInputs(): List<AudioInput> =
    listAudioInputs(context.getSystemService(Context.AUDIO_SERVICE) as AudioManager)

  private class PreviewTarget(val surface: Surface, val width: Int, val height: Int, val rotation: Int)

  /**
   * The view's surface outlives any one renderer: a close() from the screen being left can
   * release the renderer after the next screen attached, and the new renderer must adopt it.
   */
  private var previewTarget: PreviewTarget? = null

  @Synchronized
  private fun ensureRenderer(): GlRenderer =
    renderer ?: GlRenderer(sound = { ((audio?.peakDb ?: -60f) + 60f) / 60f }) { onFrameDrawn(it) }.also { created ->
      renderer = created
      created.heldDegrees = deviceOrientation
      created.effectCode = aiEffectCode
      created.effect = aiEffect
      created.effectStrength = aiEffectStrength
      created.nightDenoise = aiNightDenoise
      created.maskFeather = aiMaskFeather
      created.blurRadius = aiBlurRadius
      created.invertMask = aiInvertMask
      created.zoomFrame = aiZoomFrame
      syncFrameTap(created)
      previewTarget?.let { target ->
        created.displayRotationDegrees = target.rotation
        // A surface that died before adoption is dropped; its view attaches again when recreated.
        runCatching { created.setPreview(target.surface, target.width, target.height) }
          .onFailure { previewTarget = null }
      }
    }

  private fun ensureAiLive(): CameraAiLive =
    aiLive ?: CameraAiLive(
      context = context,
      captureFrame = { renderer?.captureStill(512) },
      onState = { state -> emit("onAiLiveState", state) },
      onObservation = { obs -> handleAiObservation(obs) },
    ).also { aiLive = it }

  private fun handleAiObservation(observation: Map<String, Any?>) {
    aiLatestObservation = observation
    if (aiAutoNight && aiEffect == CameraAiEffect.NONE && observation["lowLight"] == true) {
      setAiEffect("night", aiEffectStrength)
    }
    if (aiSidecarEnabled && isRecording) {
      aiSidecar?.record(observation)
    }
    emit("onAiObservation", observation)
  }

  private fun syncFrameTap(target: GlRenderer? = renderer): Unit = synchronized(aiVisionLock) {
    val visions = aiVisions.values.toList()
    if (visions.isEmpty()) {
      target?.setFrameTap(0, 0, 0, null)
      return
    }
    target?.setFrameTap(
      width = visions.maxOf { it.inputWidth }.coerceIn(128, 384),
      height = visions.maxOf { it.inputHeight }.coerceIn(128, 384),
      intervalMs = aiVisionIntervalMs.coerceIn(50L, 500L),
    ) { rgba, w, h, rotation -> visions.forEach { it.submitFrame(rgba, w, h, rotation) } }
  }

  /**
   * Why this phone cannot run the code of an effect, or null when it can. Beside a heavy effect a
   * light one looks heavy too, so before it is refused it gets the GPU for itself.
   */
  fun problemOfAiEffect(code: String): String? {
    val problem = OwnEffect.problemOf(code)
    if (problem == null || aiEffect != CameraAiEffect.OWN) return problem
    setAiEffect(CameraAiEffect.NONE.wire, aiEffectStrength)
    runCatching { renderer?.awaitGpu() }
    return OwnEffect.problemOf(code)
  }

  /** The [code] is that of the effect `own`, after [problemOfAiEffect] had nothing against it. */
  fun setAiEffect(wire: String, strength: Float, code: String? = null): Map<String, Any?> {
    aiEffect = CameraAiEffect.fromWire(wire)
    aiEffectStrength = strength.coerceIn(0f, 1f)
    aiEffectCode = code
    renderer?.let {
      it.effectCode = code
      it.effect = aiEffect
      it.effectStrength = aiEffectStrength
      if (!aiEffect.needsMask) it.clearMask()
    }
    return aiState()
  }

  fun setAiEffectOptions(
    nightDenoise: Float,
    maskFeather: Float,
    blurRadius: Float,
    invertMask: Boolean,
    autoNight: Boolean,
    visionIntervalMs: Long,
  ): Map<String, Any?> {
    aiNightDenoise = nightDenoise.coerceIn(0f, 1f)
    aiMaskFeather = maskFeather.coerceIn(0f, 1f)
    aiBlurRadius = blurRadius.coerceIn(0f, 1f)
    aiInvertMask = invertMask
    aiAutoNight = autoNight
    aiVisionIntervalMs = visionIntervalMs.coerceIn(50L, 500L)
    renderer?.let {
      it.nightDenoise = aiNightDenoise
      it.maskFeather = aiMaskFeather
      it.blurRadius = aiBlurRadius
      it.invertMask = aiInvertMask
    }
    syncFrameTap()
    return aiState()
  }

  /** Replaces what was asked for before, and lets go of the models that are no longer in it. */
  fun requestAiVision(request: AiVisionRequest) {
    synchronized(aiVisionLock) {
      aiVisionRequest = request
      aiVisionProblems = emptyMap()
      aiVisions = aiVisions.closeUnless { it.modelId in request.wanted }
      aiVisionStarts = aiVisionStarts.closeUnless { it.wanted == request.wanted[it.modelId] }
      if (request.maskModelId !in aiVisions) renderer?.clearMask()
      if ("face" !in aiVisions) renderer?.showFaces(emptyList())
      syncFrameTap()
    }
  }

  private fun Map<String, CameraAiVision>.closeUnless(keep: (CameraAiVision) -> Boolean) =
    filterValues { vision -> keep(vision).also { if (!it) vision.close() } }

  /**
   * Blocks until each model of the request runs or failed; [close] or a newer request ends it. A
   * model that is already on its processor is left alone, one that is starting there is waited for,
   * and one that moves to another keeps working until the new start is ready.
   */
  fun loadAiVision(request: AiVisionRequest): Map<String, Any?> {
    for ((modelId, processor) in request.wanted) {
      val vision = synchronized(aiVisionLock) {
        if (request !== aiVisionRequest) return aiState()
        if (aiVisions[modelId]?.wanted == processor) return@synchronized null
        aiVisionStarts[modelId]?.takeIf { it.wanted == processor }
          ?: createAiVision(modelId, processor).also { aiVisionStarts = aiVisionStarts + (modelId to it) }
      } ?: continue
      val failure = runCatching { vision.load() }.exceptionOrNull()
      synchronized(aiVisionLock) {
        if (aiVisionStarts[modelId] === vision) aiVisionStarts = aiVisionStarts - modelId
        if (failure != null) {
          vision.close()
          if (request === aiVisionRequest) {
            aiVisionProblems = aiVisionProblems + (modelId to (failure.message ?: "$failure"))
          }
        } else if (aiVisionRequest?.wanted?.get(modelId) != processor) {
          vision.close()
        } else if (aiVisions[modelId] !== vision) {
          aiVisions[modelId]?.close()
          aiVisions = aiVisions + (modelId to vision)
        }
      }
      syncFrameTap()
    }
    return aiState()
  }

  private fun createAiVision(modelId: String, processor: CameraAiProcessor): CameraAiVision {
    lateinit var vision: CameraAiVision
    vision = CameraAiVision(
      context = context,
      modelId = modelId,
      wanted = processor,
      onMask = { data, w, h, rotation ->
        // The last mask of a model that was let go must not land after the picture was cleared.
        synchronized(aiVisionLock) {
          if (modelId == aiVisionRequest?.maskModelId && aiVisions[modelId] === vision) {
            renderer?.uploadMask(data, w, h, rotation)
          }
        }
      },
      onFaces = { found ->
        synchronized(aiVisionLock) { if (aiVisions[modelId] === vision) renderer?.showFaces(found) }
      },
      onObservation = { obs -> handleAiObservation(obs) },
    )
    return vision
  }

  /** Before its file goes; the other models keep running. */
  fun stopAiVisionModel(modelId: String): Unit = synchronized(aiVisionLock) {
    val request = aiVisionRequest ?: return
    if (modelId !in request.wanted) return
    requestAiVision(AiVisionRequest(request.wanted - modelId, request.maskModelId.takeIf { it != modelId }))
  }

  private fun aiVisionState(): List<Map<String, Any?>> = synchronized(aiVisionLock) {
    val running = aiVisions.values.map {
      mapOf(
        "id" to it.modelId,
        "wanted" to it.wanted.wire,
        "backend" to it.processor?.wire,
        "problem" to (aiVisionProblems[it.modelId] ?: it.refusal),
        "latencyMs" to it.latencyMs.toDouble(),
      )
    }
    running + (aiVisionRequest?.wanted.orEmpty() - aiVisions.keys).map { (id, processor) ->
      val problem = aiVisionProblems[id]
      mapOf(
        "id" to id,
        "wanted" to if (problem == null) processor.wire else null,
        "backend" to null,
        "problem" to problem,
        "latencyMs" to 0.0,
      )
    }
  }

  fun setAiLiveMode(wire: String) {
    ensureAiLive().setMode(CameraAiLiveMode.fromWire(wire))
  }

  fun setAiSpeakReplies(enabled: Boolean) {
    val live = ensureAiLive()
    live.updateSettings(
      live.settings.copy(
        outputMode = if (enabled) CameraAiOutputMode.BOTH else CameraAiOutputMode.BUBBLE,
      ),
    )
  }

  fun setAiLiveSettings(
    outputMode: String,
    language: String,
    customPrompt: String,
    maxOutputTokens: Int,
    scoutIntervalMs: Long,
    keepMemory: Boolean,
    fastVlmBackend: String,
    gemmaBackend: String,
  ): Map<String, Any?> {
    val live = ensureAiLive()
    live.updateSettings(
      CameraAiLiveSettings(
        outputMode = CameraAiOutputMode.fromWire(outputMode),
        language = language,
        customPrompt = customPrompt.take(500),
        maxOutputTokens = maxOutputTokens.coerceIn(32, 512),
        scoutIntervalMs = scoutIntervalMs.coerceIn(1_500L, 15_000L),
        keepMemory = keepMemory,
        fastVlmBackend = if (fastVlmBackend in setOf("npu", "gpu", "cpu")) fastVlmBackend else "npu",
        gemmaBackend = if (gemmaBackend in setOf("gpu", "cpu")) gemmaBackend else "gpu",
      ),
    )
    return aiState()
  }

  fun resetAiLiveConversation() {
    aiLive?.resetConversation()
  }

  fun stopAiLiveListening() {
    aiLive?.stopListening()
  }

  fun setAiSidecarEnabled(enabled: Boolean) {
    aiSidecarEnabled = enabled
  }

  fun askAiLive(prompt: String?, audioSeconds: Int) {
    // Avoid fighting CameraEngine's active AudioRecord during video recording.
    val safeAudio = if (isRecording) 0 else audioSeconds
    ensureAiLive().ask(prompt, safeAudio)
  }

  /** Shows on the viewfinder what [captureAiStill] would take with this [zoom]; 0 takes it away. */
  fun setAiZoomFrame(zoom: Float) {
    aiZoomFrame = zoom
    renderer?.zoomFrame = zoom
  }

  /** A [zoom] above 1 takes only the middle of the picture. */
  fun captureAiStill(zoom: Float): Map<String, Any?> {
    val bitmap = renderer?.captureStill(1024, zoom) ?: error("Camera preview is not ready.")
    stopAiUpscale()
    // The newest one may still be on its way to the gallery.
    aiStillFiles.listFiles().orEmpty().sortedBy { it.lastModified() }.dropLast(1).forEach { it.delete() }
    // The upscaler would redraw what a JPEG leaves out.
    return saveAiStill(bitmap, "still", android.graphics.Bitmap.CompressFormat.PNG)
  }

  /** Enlarges a captured still on [processor], or on another one when that does not take the model. */
  fun upscaleAiStill(uri: String, processor: CameraAiProcessor): Map<String, Any?> {
    val still = android.graphics.BitmapFactory.decodeFile(android.net.Uri.parse(uri).path)
      ?: error("The still is gone.")
    val startedMs = SystemClock.elapsedRealtime()
    val upscaler = CameraAiVision(context, "esrgan", processor)
    aiUpscaler.getAndSet(upscaler)?.close()
    var toldMs = 0L
    try {
      val enlarged = upscaler.upscale(still) { done, total ->
        val now = SystemClock.elapsedRealtime()
        // A stopped one still ends the tile it is at, when the next one may already run.
        if (now - toldMs >= 100 && aiUpscaler.get() === upscaler) {
          toldMs = now
          emit("onAiStillProgress", mapOf("done" to done, "total" to total))
        }
      }
      val tookMs = SystemClock.elapsedRealtime() - startedMs
      return saveAiStill(enlarged, "x4", android.graphics.Bitmap.CompressFormat.JPEG) +
        mapOf("backend" to upscaler.processor?.wire, "tookMs" to tookMs.toDouble())
    } finally {
      still.recycle()
      aiUpscaler.compareAndSet(upscaler, null)
      upscaler.close()
    }
  }

  fun stopAiUpscale() {
    aiUpscaler.getAndSet(null)?.close()
  }

  private val aiStillFiles get() = java.io.File(context.cacheDir, "camera-ai/stills")

  private fun saveAiStill(
    bitmap: android.graphics.Bitmap,
    name: String,
    format: android.graphics.Bitmap.CompressFormat,
  ): Map<String, Any?> {
    val file = java.io.File(aiStillFiles.apply { mkdirs() }, "$name-${System.currentTimeMillis()}.${format.name.lowercase()}")
    java.io.FileOutputStream(file).use { out -> bitmap.compress(format, 97, out) }
    val still = mapOf(
      "uri" to android.net.Uri.fromFile(file).toString(),
      "width" to bitmap.width,
      "height" to bitmap.height,
    )
    bitmap.recycle()
    return still
  }

  fun readTakeAiSidecar(takeId: String): String? = aiSidecar?.read(takeId)

  fun aiState(): Map<String, Any?> {
    val liveSettings = aiLive?.settings ?: CameraAiLiveSettings()
    return mapOf(
      "effect" to aiEffect.wire,
      "strength" to aiEffectStrength.toDouble(),
      "nightDenoise" to aiNightDenoise.toDouble(),
      "maskFeather" to aiMaskFeather.toDouble(),
      "blurRadius" to aiBlurRadius.toDouble(),
      "invertMask" to aiInvertMask,
      "autoNight" to aiAutoNight,
      "visionIntervalMs" to aiVisionIntervalMs.toDouble(),
      "visionModels" to aiVisionState(),
      "luma" to (aiVisions.values.firstOrNull()?.luma ?: 0.5f).toDouble(),
      "faces" to (aiVisions["face"]?.faces ?: 0),
      "liveMode" to (aiLive?.mode?.wire ?: "off"),
      "liveState" to (aiLive?.stateLabel ?: "idle"),
      "outputMode" to liveSettings.outputMode.wire,
      "speakReplies" to liveSettings.outputMode.speakAloud,
      "language" to liveSettings.language,
      "keepMemory" to liveSettings.keepMemory,
      "sidecarEnabled" to aiSidecarEnabled,
      "latestText" to (aiLatestObservation?.get("text") as? String ?: ""),
    )
  }

  @Synchronized
  fun attachPreview(surface: Surface, width: Int, height: Int, displayRotation: Int) {
    previewTarget = PreviewTarget(surface, width, height, displayRotation)
    val target = ensureRenderer()
    target.displayRotationDegrees = displayRotation
    // Runs on the main thread from a surface callback; a dying surface must not crash the app.
    runCatching { target.setPreview(surface, width, height) }
  }

  /** Only the view that owns the current surface may clear it; a late detach of a previous view is ignored. */
  @Synchronized
  fun detachPreview(surface: Surface) {
    if (previewTarget?.surface !== surface) return
    previewTarget = null
    runCatching { renderer?.setPreview(null, 0, 0) }
  }

  @Synchronized
  private fun releaseRenderer() {
    renderer?.release()
    renderer = null
  }

  fun previewContentRect(): FloatArray = renderer?.previewContentRect() ?: floatArrayOf(0f, 0f, 1f, 1f)

  @SuppressLint("MissingPermission")
  suspend fun open(lensId: String, width: Int, height: Int, fps: Int, withAudio: Boolean = true) {
    val target = capabilities().firstOrNull { it.id == lensId } ?: error("Unknown camera $lensId")
    val requestedMode = target.modes.firstOrNull { it.width == width && it.height == height && it.fps == fps }
      ?: target.modes.first()
    // A device without a session is a half-failed open and must be redone, not kept.
    if (device != null && session != null && lens?.id == lensId && mode == requestedMode) return
    check(recording == null) { "Stop recording before changing the camera." }
    closeCamera()
    lens = target
    mode = requestedMode
    controls = controls.copy(
      zoom = controls.zoom.coerceIn(target.zoomMin, target.zoomMax),
      focusLocked = false,
      focusDistance = null,
      manualIso = null,
      manualExposureNs = null,
    )
    focusRegion = null
    val gl = ensureRenderer()
    gl.setInputSize(requestedMode.width, requestedMode.height, target.sensorOrientation)
    gl.mirrorPreview = target.facing == "front" && controls.mirrorFront
    frameClockBoot = null
    val opened = suspendCancellableCoroutine { continuation ->
      manager.openCamera(lensId, executor, object : CameraDevice.StateCallback() {
        override fun onOpened(camera: CameraDevice) {
          if (continuation.isActive) continuation.resume(camera) else camera.close()
        }

        override fun onDisconnected(camera: CameraDevice) {
          camera.close()
          if (continuation.isActive) {
            continuation.resumeWithException(IllegalStateException("Camera disconnected"))
          } else {
            onCameraLost("disconnected")
          }
        }

        override fun onError(camera: CameraDevice, error: Int) {
          camera.close()
          if (continuation.isActive) {
            continuation.resumeWithException(IllegalStateException("Camera error $error"))
          } else {
            onCameraLost("error $error")
          }
        }
      })
    }
    device = opened
    session = suspendCancellableCoroutine { continuation ->
      val outputs = listOf(OutputConfiguration(gl.inputSurface))
      opened.createCaptureSession(
        SessionConfiguration(
          SessionConfiguration.SESSION_REGULAR,
          outputs,
          executor,
          object : CameraCaptureSession.StateCallback() {
            override fun onConfigured(configured: CameraCaptureSession) {
              if (continuation.isActive) continuation.resume(configured) else configured.close()
            }
            override fun onConfigureFailed(failed: CameraCaptureSession) {
              if (continuation.isActive) {
                continuation.resumeWithException(IllegalStateException("This camera mode is not supported"))
              }
            }
          },
        ),
      )
    }
    applyRequest()
    startOrientationListener()
    startStatusLoop()
    if (withAudio) startAudio()
  }

  /** Opens the camera for [liveFrames] alone, without the microphone. Answers the size of the picture. */
  suspend fun openLive(lensId: String, width: Int, height: Int, fps: Int): Map<String, Any?> {
    check(recording == null) { "A take is being recorded." }
    audio?.stop()
    audio = null
    open(lensId, width, height, fps, withAudio = false)
    val gl = ensureRenderer()
    followDisplay(gl)
    val (uprightWidth, uprightHeight) = gl.uprightSize()
    return mapOf("width" to uprightWidth, "height" to uprightHeight)
  }

  /** The next picture of each view as a JPEG in base64, or null when the camera gives none in time. */
  suspend fun liveFrames(views: List<LiveView>): List<String>? {
    val gl = renderer ?: return null
    followDisplay(gl)
    val wanted = views.distinct()
    val frames = withTimeoutOrNull(LIVE_FRAME_LIMIT_MS) { gl.liveFrames(wanted) } ?: return null
    val pictures = wanted.zip(frames.map { liveJpeg(it) }).toMap()
    return views.map { pictures.getValue(it) }
  }

  /** The viewfinder tells how it is turned; without one the display does. */
  private fun followDisplay(gl: GlRenderer) {
    if (previewTarget != null) return
    val display = context.getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY)
    gl.displayRotationDegrees = when (display?.rotation) {
      Surface.ROTATION_90 -> 90
      Surface.ROTATION_180 -> 180
      Surface.ROTATION_270 -> 270
      else -> 0
    }
  }

  private fun liveJpeg(frame: LiveFrame): String {
    val bitmap = android.graphics.Bitmap.createBitmap(
      frame.width,
      frame.height,
      android.graphics.Bitmap.Config.ARGB_8888,
    )
    bitmap.copyPixelsFromBuffer(java.nio.ByteBuffer.wrap(frame.rgba))
    val jpeg = java.io.ByteArrayOutputStream()
    bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG, 80, jpeg)
    bitmap.recycle()
    return Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP)
  }

  private fun onCameraLost(reason: String) {
    device = null
    session = null
    // Without the camera no frames arrive, so the take ends here and keeps what it has.
    val saved = recording != null && runCatching { stopRecording() }.isSuccess
    val message = if (saved) "Camera $reason. The take was saved." else "Camera $reason"
    emit("onCameraError", mapOf("message" to message, "recording" to false))
  }

  private fun buildRequest(trigger: Boolean = false): CaptureRequest? {
    val camera = device ?: return null
    val lens = lens ?: return null
    val mode = mode ?: return null
    val gl = renderer ?: return null
    return camera.createCaptureRequest(CameraDevice.TEMPLATE_RECORD).apply {
      addTarget(gl.inputSurface)
      set(CaptureRequest.CONTROL_MODE, CameraMetadata.CONTROL_MODE_AUTO)
      set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, Range(mode.fps, mode.fps))
      set(CaptureRequest.CONTROL_ZOOM_RATIO, controls.zoom)
      val videoStabilization = when {
        !controls.stabilization -> CameraMetadata.CONTROL_VIDEO_STABILIZATION_MODE_OFF
        lens.previewStabilization -> CameraMetadata.CONTROL_VIDEO_STABILIZATION_MODE_PREVIEW_STABILIZATION
        lens.videoStabilization -> CameraMetadata.CONTROL_VIDEO_STABILIZATION_MODE_ON
        else -> CameraMetadata.CONTROL_VIDEO_STABILIZATION_MODE_OFF
      }
      set(CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE, videoStabilization)
      if (lens.opticalStabilization) {
        // Android advises against optical and video stabilization together; OIS only fills in.
        val optical = controls.stabilization && videoStabilization == CameraMetadata.CONTROL_VIDEO_STABILIZATION_MODE_OFF
        set(
          CaptureRequest.LENS_OPTICAL_STABILIZATION_MODE,
          if (optical) CameraMetadata.LENS_OPTICAL_STABILIZATION_MODE_ON
          else CameraMetadata.LENS_OPTICAL_STABILIZATION_MODE_OFF,
        )
      }
      val frameNs = 1_000_000_000L / mode.fps
      val iso = controls.manualIso
      val exposure = controls.manualExposureNs
      if (iso != null && exposure != null && lens.manualSensor) {
        set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_OFF)
        set(CaptureRequest.SENSOR_SENSITIVITY, iso.coerceIn(lens.isoMin, lens.isoMax))
        // A shutter slower than one frame cannot hold a constant frame rate.
        set(CaptureRequest.SENSOR_EXPOSURE_TIME, exposure.coerceIn(lens.exposureMinNs, frameNs))
        set(CaptureRequest.SENSOR_FRAME_DURATION, frameNs)
      } else {
        set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_ON)
        set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, controls.ev.coerceIn(lens.evMin, lens.evMax))
        set(CaptureRequest.CONTROL_AE_LOCK, controls.aeLocked)
        focusRegion?.let { set(CaptureRequest.CONTROL_AE_REGIONS, arrayOf(it)) }
      }
      val distance = controls.focusDistance
      when {
        !lens.focusable -> Unit
        controls.focusLocked && distance != null -> {
          set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_OFF)
          set(CaptureRequest.LENS_FOCUS_DISTANCE, distance)
        }
        focusRegion != null -> {
          set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_AUTO)
          set(CaptureRequest.CONTROL_AF_REGIONS, arrayOf(focusRegion))
          if (trigger) set(CaptureRequest.CONTROL_AF_TRIGGER, CameraMetadata.CONTROL_AF_TRIGGER_START)
        }
        else -> set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_CONTINUOUS_VIDEO)
      }
      set(CaptureRequest.CONTROL_AWB_MODE, controls.awbMode)
      set(CaptureRequest.CONTROL_AWB_LOCK, controls.awbLocked)
    }.build()
  }

  private val resultCallback = object : CameraCaptureSession.CaptureCallback() {
    override fun onCaptureCompleted(session: CameraCaptureSession, request: CaptureRequest, result: TotalCaptureResult) {
      lastResult = result
    }
  }

  private fun applyRequest(trigger: Boolean = false) {
    val current = session ?: return
    val repeating = buildRequest() ?: return
    runCatching {
      if (trigger) buildRequest(trigger = true)?.let { current.capture(it, resultCallback, handler) }
      current.setRepeatingRequest(repeating, resultCallback, handler)
    }.onFailure { emit("onCameraError", mapOf("message" to (it.message ?: "Camera request failed"), "recording" to isRecording)) }
  }

  fun updateControls(update: (CameraControls) -> CameraControls) {
    handler.post {
      val previous = controls
      controls = update(controls)
      zoom = controls.zoom
      if (controls.focusLocked && !previous.focusLocked && controls.focusDistance == null) {
        controls = controls.copy(focusDistance = lastResult?.get(CaptureResult.LENS_FOCUS_DISTANCE))
      }
      if (!controls.focusLocked) controls = controls.copy(focusDistance = null)
      renderer?.mirrorPreview = lens?.facing == "front" && controls.mirrorFront
      applyRequest()
    }
  }

  /** [x] and [y] are 0..1 inside the image as it is shown on screen. */
  fun focusAt(x: Float, y: Float) {
    handler.post {
      val lens = lens ?: return@post
      val camera = device ?: return@post
      val chars = manager.getCameraCharacteristics(camera.id)
      val active = chars.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE) ?: return@post
      val displayRotation = renderer?.displayRotationDegrees ?: 0
      val rotation = Math.floorMod(
        if (lens.facing == "front") lens.sensorOrientation + displayRotation else lens.sensorOrientation - displayRotation,
        360,
      )
      var sx = if (lens.facing == "front" && controls.mirrorFront) 1f - x else x
      var sy = y
      repeat(rotation / 90) {
        val nextX = sy
        sy = 1f - sx
        sx = nextX
      }
      val mode = mode ?: return@post
      // The 16:9 stream is a centre crop of the sensor's active array.
      val streamAspect = mode.width.toFloat() / mode.height
      val activeAspect = active.width().toFloat() / active.height()
      val cropWidth = if (streamAspect > activeAspect) active.width().toFloat() else active.height() * streamAspect
      val cropHeight = if (streamAspect > activeAspect) active.width() / streamAspect else active.height().toFloat()
      val left = active.left + (active.width() - cropWidth) / 2 + sx * cropWidth
      val top = active.top + (active.height() - cropHeight) / 2 + sy * cropHeight
      val half = (minOf(active.width(), active.height()) * 0.06f).roundToInt()
      val rectLeft = (left.roundToInt() - half).coerceIn(active.left, active.right - 2 * half)
      val rectTop = (top.roundToInt() - half).coerceIn(active.top, active.bottom - 2 * half)
      focusRegion = MeteringRectangle(rectLeft, rectTop, 2 * half, 2 * half, MeteringRectangle.METERING_WEIGHT_MAX - 1)
      controls = controls.copy(focusLocked = false, focusDistance = null, aeLocked = false)
      applyRequest(trigger = true)
    }
  }

  fun resetFocus() {
    handler.post {
      focusRegion = null
      controls = controls.copy(focusLocked = false, focusDistance = null)
      applyRequest()
    }
  }

  fun selectAudio(choice: String) {
    audioChoice = choice
    handler.post {
      if (recording != null) return@post
      if (device != null) startAudio()
    }
  }

  private fun startAudio() {
    audio?.stop()
    audio = null
    val inputs = audioInputs()
    val selected = inputs.firstOrNull { it.uid == audioChoice } ?: defaultAudioInput(inputs)
    val capture = AudioCapture(context, selected, frameClockBoot ?: lens?.timestampRealtime ?: true) { route ->
      audioRoutes.add("${SystemClock.elapsedRealtime()}:${route.routedKind}:${route.routedName}")
    }
    audio = runCatching { capture.start(); capture }.getOrElse { error ->
      emit("onCameraError", mapOf("message" to "Microphone: ${error.message}", "recording" to false))
      null
    }
  }

  private val takeLock = Any()

  /** A [groupId] makes the take a clip of that group, recorded at [clipIndex] in shooting order. */
  fun startRecording(
    projectId: String,
    projectTitle: String,
    takeId: String,
    hevc: Boolean,
    groupId: String?,
    clipIndex: Int,
  ): Map<String, Any?> =
    synchronized(takeLock) { beginTake(projectId, projectTitle, takeId, hevc, groupId, clipIndex) }

  private fun beginTake(
    projectId: String,
    projectTitle: String,
    takeId: String,
    hevc: Boolean,
    groupId: String?,
    clipIndex: Int,
  ): Map<String, Any?> {
    check(recording == null) { "Already recording" }
    val gl = renderer ?: error("Camera is not open")
    val lens = lens ?: error("Camera is not open")
    val mode = mode ?: error("Camera is not open")
    check(session != null) { "Camera is not ready" }
    check(freeBytes() > MIN_FREE_BYTES) { "Phone storage is almost full." }
    // Frames are stored landscape at the probed size, like the stock camera, and the file says
    // how to turn them upright for how the phone was held when the take started.
    val portraitContent = gl.contentWidth < gl.contentHeight
    val drawRotation = if (portraitContent) 90 else 0
    val width = maxOf(gl.contentWidth, gl.contentHeight)
    val height = minOf(gl.contentWidth, gl.contentHeight)
    val turned = deviceOrientation
    val held = if (lens.facing == "front") Math.floorMod(360 - turned, 360) else turned
    val rotation = Math.floorMod(held + drawRotation, 360)
    val bitrate = targetBitrate(mode.width, mode.height, mode.fps, hevc)
    val route = audio?.route
    val capturedAt = System.currentTimeMillis()
    audioRoutes = mutableListOf()
    route?.let { audioRoutes.add("${SystemClock.elapsedRealtime()}:${it.routedKind}:${it.routedName}") }
    val upright = rotation % 180 == 90
    val capture = JSONObject()
      .put("lens", lens.label)
      .put("width", if (upright) height else width)
      .put("height", if (upright) width else height)
      .put("fps", mode.fps)
      .put("rotation", rotation)
      .put("dynamicRange", "sdr")
      .put("audioDevice", route?.let { takeAudioLabel(it) } ?: "none")
      .put("audioKind", route?.routedKind ?: "none")
      .put("audioSampleRate", audio?.sampleRate ?: 0)
      .put("audioChannels", audio?.channelCount ?: 0)
      .put("durationMs", 0)
    val take = store.create(takeId, projectId, projectTitle, capturedAt, capture, groupId, clipIndex)
    val writer = TakeWriter(take.output, expectsAudio = audio != null, rotationDegrees = rotation)
    var video: VideoEncoder? = null
    try {
      video = VideoEncoder(VideoEncoderConfig(width, height, mode.fps, bitrate, hevc), writer)
      capture.put("videoCodec", if (video.mimeType.endsWith("hevc")) "hevc" else "h264")
      capture.put("videoBitrate", video.bitrate)
      store.save(take.json)
      gl.startEncoding(
        video.inputSurface,
        width,
        height,
        drawRotation,
        mode.fps,
        lens.facing == "front" && controls.mirrorFront,
        rotation,
      )
      audio?.attachEncoder(writer)
    } catch (error: Throwable) {
      runCatching { gl.stopEncoding() }
      runCatching { audio?.detachEncoder() }
      video?.let { runCatching { it.finish() }; runCatching { it.releaseSurface() } }
      runCatching { writer.close() }
      runCatching { take.descriptor.close() }
      store.delete(takeId)
      throw error
    }
    val wakeLock = (context.getSystemService(Context.POWER_SERVICE) as PowerManager)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "t3camera:take")
      .apply { acquire(4 * 60 * 60 * 1000L) }
    recording = Recording(take, writer, checkNotNull(video), SystemClock.elapsedRealtime(), wakeLock)
    gl.heldDegrees = turned
    CameraRecordingService.start(context)
    if (aiSidecarEnabled) {
      aiSidecar?.begin(
        take.json.optString("takeId"),
        aiEffect.wire,
        aiVisions.keys.joinToString("+").ifEmpty { null },
        aiLive?.mode?.wire ?: "off",
      )
    }
    return jsonToMap(take.json)
  }

  /** Safe to call twice or from any thread; only the first call ends the take. */
  fun stopRecording(): Map<String, Any?>? {
    val current = synchronized(takeLock) {
      val running = recording ?: return null
      recording = null
      running
    }
    renderer?.heldDegrees = deviceOrientation
    try {
      // End the video stream while its EGL surface still exists, then tear the surface down.
      runCatching { renderer?.pauseEncoding() }
      runCatching { current.video.finish() }
      runCatching { renderer?.stopEncoding() }
      runCatching { current.video.releaseSurface() }
      runCatching { audio?.detachEncoder() }
    } finally {
      runCatching { current.writer.close() }
      store.finish(current.take, current.writer.durationUs / 1_000, renderer?.droppedFrames ?: 0, audioRoutes)
      if (aiSidecarEnabled) {
        aiSidecar?.finish(current.take.json.optString("takeId"))
      }
      if (current.wakeLock.isHeld) current.wakeLock.release()
      CameraRecordingService.stop(context)
    }
    val result = jsonToMap(current.take.json)
    emit("onTakeFinished", result)
    return result
  }

  private var lastStorageCheck = 0L

  /** The clock camera timestamps follow; Samsung often reports an unknown source, so measure it. */
  @Volatile private var frameClockBoot: Boolean? = null

  private fun onFrameDrawn(timestampNs: Long) {
    if (frameClockBoot == null) {
      val boot = abs(timestampNs - SystemClock.elapsedRealtimeNanos()) < abs(timestampNs - System.nanoTime())
      frameClockBoot = boot
      audio?.bootTimeClock = boot
    }
    val current = recording ?: return
    val now = SystemClock.elapsedRealtime()
    if (now - lastStorageCheck < 2_000) return
    lastStorageCheck = now
    if (freeBytes() < STOP_FREE_BYTES) {
      handler.post {
        if (recording === current) {
          stopRecording()
          emit("onCameraError", mapOf("message" to "Storage is full. The take was saved.", "recording" to false))
        }
      }
    }
  }

  private fun startStatusLoop() {
    if (statusRunning) return
    statusRunning = true
    handler.post(object : Runnable {
      override fun run() {
        if (device == null && recording == null) {
          statusRunning = false
          return
        }
        emit("onCameraStatus", status())
        handler.postDelayed(this, 200)
      }
    })
  }

  private fun status(): Map<String, Any?> {
    val result = lastResult
    val current = recording
    val route = audio?.route
    val thermal = (context.getSystemService(Context.POWER_SERVICE) as PowerManager).currentThermalStatus
    return mapOf(
      "open" to (device != null),
      "recording" to (current != null),
      "durationMs" to (current?.let { SystemClock.elapsedRealtime() - it.startedAt } ?: 0L).toDouble(),
      "bytesWritten" to (current?.writer?.bytesWritten ?: 0L).toDouble(),
      "droppedFrames" to (renderer?.droppedFrames ?: 0L).toDouble(),
      "peakDb" to (audio?.peakDb ?: -120f),
      "audioRoutedKind" to route?.routedKind,
      "audioRoutedName" to route?.routedName,
      "audioRequestedKind" to route?.requested,
      "audioSampleRate" to route?.sampleRate,
      "audioChannels" to route?.channels,
      "audioSilenced" to (route?.silenced ?: false),
      "iso" to result?.get(CaptureResult.SENSOR_SENSITIVITY),
      "exposureNs" to result?.get(CaptureResult.SENSOR_EXPOSURE_TIME)?.toDouble(),
      "focusDistance" to result?.get(CaptureResult.LENS_FOCUS_DISTANCE),
      "zoom" to controls.zoom,
      "ev" to controls.ev,
      "aeLocked" to controls.aeLocked,
      "focusLocked" to controls.focusLocked,
      "awbLocked" to controls.awbLocked,
      "manual" to (controls.manualIso != null),
      "stabilization" to controls.stabilization,
      "mirrorFront" to controls.mirrorFront,
      "thermal" to thermal,
      "freeBytes" to freeBytes().toDouble(),
      "width" to mode?.width,
      "height" to mode?.height,
      "fps" to mode?.fps,
    )
  }

  private fun startOrientationListener() {
    if (orientationListener != null) return
    orientationListener = object : OrientationEventListener(context) {
      override fun onOrientationChanged(orientation: Int) {
        if (orientation == ORIENTATION_UNKNOWN) return
        deviceOrientation = ((orientation + 45) / 90 % 4) * 90
        // A take keeps the way up that it began with, and the viewfinder shows it like that.
        if (recording == null) renderer?.heldDegrees = deviceOrientation
      }
    }.also { if (it.canDetectOrientation()) it.enable() }
  }

  private fun freeBytes(): Long = runCatching {
    StatFs(Environment.getExternalStorageDirectory().path).availableBytes
  }.getOrDefault(Long.MAX_VALUE)

  private fun closeCamera() {
    runCatching { session?.close() }
    runCatching { device?.close() }
    session = null
    device = null
    lastResult = null
  }

  /** Closes the camera unless a take is running; the take keeps the camera until it stops. */
  fun close() {
    if (recording != null) return
    closeCamera()
    audio?.stop()
    audio = null
    orientationListener?.disable()
    orientationListener = null
    synchronized(aiVisionLock) {
      aiVisionRequest = null
      aiVisionProblems = emptyMap()
      aiVisions = aiVisions.closeUnless { false }
      aiVisionStarts = aiVisionStarts.closeUnless { false }
    }
    stopAiUpscale()
    aiLive?.close()
    aiLive = null
    releaseRenderer()
  }

  private const val LIVE_FRAME_LIMIT_MS = 2_000L
  private const val MIN_FREE_BYTES = 1_000_000_000L
  private const val STOP_FREE_BYTES = 250_000_000L
}

fun jsonToMap(json: JSONObject): Map<String, Any?> =
  json.keys().asSequence().associateWith { key ->
    when (val value = json.get(key)) {
      is JSONObject -> jsonToMap(value)
      is org.json.JSONArray -> (0 until value.length()).map { value.get(it) }
      JSONObject.NULL -> null
      is Long -> value.toDouble()
      else -> value
    }
  }

private fun takeAudioLabel(route: AudioRoute): String = when {
  route.routedKind == "builtin" || route.routedKind == "unknown" -> "Phone mic"
  route.routedName.isNotBlank() -> route.routedName
  else -> route.routedKind
}
