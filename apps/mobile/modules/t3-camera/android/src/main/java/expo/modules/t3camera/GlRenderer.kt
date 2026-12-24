package expo.modules.t3camera

import android.graphics.Bitmap
import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLExt
import android.opengl.EGLSurface
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.opengl.Matrix
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.view.Surface
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlin.math.sqrt
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.completeWith

enum class CameraAiEffect(val wire: String, val id: Int) {
  NONE("none", 0),
  NIGHT("night", 1),
  FILM("film", 2),
  EDGE("edge", 3),
  SUBJECT_BLUR("subjectBlur", 4),
  SUBJECT_POP("subjectPop", 5),
  SUBJECT_STUDIO("subjectStudio", 6),
  DEPTH_BOKEH("depthBokeh", 7),
  DEPTH_SPOTLIGHT("depthSpotlight", 8),
  DEPTH_MAP("depthMap", 9),
  /** Comes as code, and is drawn by [OwnEffect]. */
  OWN("own", 10);

  val needsMask: Boolean
    get() = id >= SUBJECT_BLUR.id

  companion object {
    fun fromWire(value: String?): CameraAiEffect =
      entries.firstOrNull { it.wire == value } ?: NONE
  }
}

/** A face in the upright, unmirrored picture: its middle and its size, all as a share of the picture. */
class FaceBox(val x: Float, val y: Float, val width: Float, val height: Float, val seenAtMs: Long)

/** A small live picture outside the viewfinder, with or without the effect. */
data class LiveView(val effect: Boolean, val width: Int)

class LiveFrame(val rgba: ByteArray, val width: Int, val height: Int)

/**
 * Camera frames land in one OES texture and are drawn to the preview and, while recording,
 * to the encoder. The camera session never sees the preview surface, so fold, unfold and
 * rotation only swap an EGL surface and never interrupt a take.
 * AI effects run in the shader pass using optional async mask textures from the NPU worker.
 */
class GlRenderer(
  /** How loud it is right now, from 0 to 1, for an effect that listens. */
  private val sound: () -> Float,
  private val onFrame: (timestampNs: Long) -> Unit,
) {
  private val thread = HandlerThread("t3camera-gl").apply { start() }
  private val handler = Handler(thread.looper)

  private var display: EGLDisplay = EGL14.EGL_NO_DISPLAY
  private var context: EGLContext = EGL14.EGL_NO_CONTEXT
  private var config: EGLConfig? = null
  private var pbuffer: EGLSurface = EGL14.EGL_NO_SURFACE
  private var program = 0
  private var textureId = 0
  private var maskTextureId = 0
  private var maskWidth = 0
  private var maskHeight = 0
  @Volatile private var hasMask = false
  @Volatile private var pendingMask: PendingMask? = null

  /** Frames the middle that a still with this zoom would take; 0 for no frame. */
  @Volatile var zoomFrame = 0f
  @Volatile private var faces: List<FaceBox> = emptyList()
  /** The frames on the viewfinder, on their way to [faces]. */
  private var faceFrames: List<FaceBox> = emptyList()

  private var uPosLoc = -1
  private var uTexLoc = -1
  private var uMaskLoc = -1
  private var uEffectLoc = -1
  private var uStrengthLoc = -1
  private var uHasMaskLoc = -1
  private var uTexelLoc = -1
  private var uNightDenoiseLoc = -1
  private var uMaskFeatherLoc = -1
  private var uBlurRadiusLoc = -1
  private var uInvertMaskLoc = -1
  private var sTexLoc = -1
  private var sMaskLoc = -1
  private var aPosLoc = -1
  private var aTexLoc = -1

  private var tapReadback: Readback? = null
  private var lastTapMs = 0L

  private class LiveRequest(val views: List<LiveView>) {
    val frames = CompletableDeferred<List<LiveFrame>>()
  }
  private val liveRequests = ConcurrentLinkedQueue<LiveRequest>()
  /** Apart from the tap's: the two differ in size, and each would throw the other's away. */
  private var liveReadback: Readback? = null

  @Volatile private var tapSpec: FrameTapSpec? = null
  @Volatile var effect: CameraAiEffect = CameraAiEffect.NONE
  @Volatile var effectStrength: Float = 0.8f
  @Volatile var nightDenoise: Float = 0.5f
  @Volatile var maskFeather: Float = 0.5f
  @Volatile var blurRadius: Float = 0.65f
  @Volatile var invertMask: Boolean = false
  /** The code of [CameraAiEffect.OWN]. */
  @Volatile var effectCode: String? = null
  /** How far the phone is turned clockwise, by its sensor: an effect stands upright by it. */
  @Volatile var heldDegrees = 0
  private var ownEffect: OwnEffect? = null
  /** Code that did not become an effect; it is not tried again with every frame. */
  private var brokenCode: String? = null
  private var ownStartedNs = 0L
  private var frameNs = 0L

  private class PendingMask(val data: ByteArray, val width: Int, val height: Int, val rotationDegrees: Int)
  /** How the viewfinder was turned when the model saw the picture its mask belongs to. */
  private var maskRotationDegrees = 0
  private class FrameTapSpec(
    val width: Int,
    val height: Int,
    val intervalMs: Long,
    val listener: (rgba: ByteArray, width: Int, height: Int, rotationDegrees: Int) -> Unit,
  )

  private lateinit var surfaceTexture: SurfaceTexture
  lateinit var inputSurface: Surface
    private set

  private val stMatrix = FloatArray(16)
  private val identityMatrix = FloatArray(16).also { Matrix.setIdentityM(it, 0) }

  private class Target(val surface: Surface, val egl: EGLSurface, var width: Int, var height: Int)

  @Volatile private var preview: Target? = null
  private var encoder: Target? = null
  @Volatile private var released = false

  /** Texture coordinates arrive upright for the device's natural orientation. */
  @Volatile var contentWidth = 1920
  @Volatile var contentHeight = 1080
  private var bufferWidth = 1920
  private var bufferHeight = 1080
  @Volatile var displayRotationDegrees = 0
  /** Left-right flip of the viewfinder. Applied in screen space, not sensor space. */
  @Volatile var mirrorPreview = false
  private var encoderRotationDegrees = 0
  /** How far a player turns the stored picture clockwise. */
  private var encoderPlaybackDegrees = 0
  /** Left-right mirror of the played-back file, expressed in the encoder buffer's axes. */
  @Volatile private var encoderMirrorX = false
  @Volatile private var encoderMirrorY = false
  private var encoderFrameNs = 33_333_333L
  private var encoderFirstNs = -1L
  private var encoderLastIndex = -1L
  private var encoderPaused = false
  @Volatile var droppedFrames = 0L
    private set

  init {
    runBlocking { setUp() }
  }

  private fun setUp() {
    display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
    val version = IntArray(2)
    check(EGL14.eglInitialize(display, version, 0, version, 1)) { "eglInitialize failed" }
    val attributes = intArrayOf(
      EGL14.EGL_RED_SIZE, 8,
      EGL14.EGL_GREEN_SIZE, 8,
      EGL14.EGL_BLUE_SIZE, 8,
      EGL14.EGL_ALPHA_SIZE, 8,
      EGL14.EGL_RENDERABLE_TYPE, EGLExt.EGL_OPENGL_ES3_BIT_KHR,
      EGL_RECORDABLE_ANDROID, 1,
      EGL14.EGL_NONE,
    )
    val configs = arrayOfNulls<EGLConfig>(1)
    val count = IntArray(1)
    check(EGL14.eglChooseConfig(display, attributes, 0, configs, 0, 1, count, 0) && count[0] > 0) {
      "No recordable EGL config"
    }
    config = configs[0]
    context = EGL14.eglCreateContext(
      display,
      config,
      EGL14.EGL_NO_CONTEXT,
      intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 3, EGL14.EGL_NONE),
      0,
    )
    pbuffer = EGL14.eglCreatePbufferSurface(
      display,
      config,
      intArrayOf(EGL14.EGL_WIDTH, 1, EGL14.EGL_HEIGHT, 1, EGL14.EGL_NONE),
      0,
    )
    EGL14.eglMakeCurrent(display, pbuffer, pbuffer, context)
    program = buildProgram()
    uPosLoc = GLES20.glGetUniformLocation(program, "uPos")
    uTexLoc = GLES20.glGetUniformLocation(program, "uTex")
    uMaskLoc = GLES20.glGetUniformLocation(program, "uMask")
    uEffectLoc = GLES20.glGetUniformLocation(program, "uEffect")
    uStrengthLoc = GLES20.glGetUniformLocation(program, "uStrength")
    uHasMaskLoc = GLES20.glGetUniformLocation(program, "uHasMask")
    uTexelLoc = GLES20.glGetUniformLocation(program, "uTexel")
    uNightDenoiseLoc = GLES20.glGetUniformLocation(program, "uNightDenoise")
    uMaskFeatherLoc = GLES20.glGetUniformLocation(program, "uMaskFeather")
    uBlurRadiusLoc = GLES20.glGetUniformLocation(program, "uBlurRadius")
    uInvertMaskLoc = GLES20.glGetUniformLocation(program, "uInvertMask")
    sTexLoc = GLES20.glGetUniformLocation(program, "sTex")
    sMaskLoc = GLES20.glGetUniformLocation(program, "sMask")
    aPosLoc = GLES20.glGetAttribLocation(program, "aPos")
    aTexLoc = GLES20.glGetAttribLocation(program, "aTex")

    val textures = IntArray(2)
    GLES20.glGenTextures(2, textures, 0)
    textureId = textures[0]
    GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId)
    GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
    GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
    GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
    GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)

    maskTextureId = textures[1]
    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, maskTextureId)
    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
    GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
    val zero = ByteBuffer.allocateDirect(1).apply { put(255.toByte()); position(0) }
    GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_LUMINANCE, 1, 1, 0, GLES20.GL_LUMINANCE, GLES20.GL_UNSIGNED_BYTE, zero)
    maskWidth = 1
    maskHeight = 1

    surfaceTexture = SurfaceTexture(textureId)
    surfaceTexture.setOnFrameAvailableListener({ drawFrame() }, handler)
    inputSurface = Surface(surfaceTexture)
  }

  /** Publishes a normalized 0..255 single-channel mask (top-down row order) from the AI worker thread. */
  fun uploadMask(data: ByteArray, width: Int, height: Int, rotationDegrees: Int) {
    if (width <= 0 || height <= 0 || data.size < width * height) return
    pendingMask = PendingMask(data, width, height, rotationDegrees)
  }

  fun clearMask() {
    pendingMask = null
    hasMask = false
  }

  /** Frames these faces on the viewfinder, and only there: the recording stays clean. */
  fun showFaces(found: List<FaceBox>) {
    faces = found
  }

  /** Registers an async downscaled upright RGBA frame tap; null disables readbacks with zero overhead. */
  fun setFrameTap(
    width: Int,
    height: Int,
    intervalMs: Long,
    listener: ((rgba: ByteArray, width: Int, height: Int, rotationDegrees: Int) -> Unit)?,
  ) {
    tapSpec = if (listener == null || width <= 0 || height <= 0) {
      null
    } else {
      FrameTapSpec(width, height, intervalMs.coerceAtLeast(33L), listener)
    }
  }

  /**
   * Captures an upright RGBA Bitmap from the live camera texture without interrupting recording.
   * A [zoom] above 1 takes only the middle of the picture, with all the pixels the camera gave there.
   */
  fun captureStill(maxSide: Int = 1024, zoom: Float = 1f): Bitmap? {
    var bitmap: Bitmap? = null
    runBlocking {
      if (released) return@runBlocking
      val (fullWidth, fullHeight) = uprightSize()
      val srcW = fullWidth / zoom
      val srcH = fullHeight / zoom
      val scale = (maxSide / max(srcW, srcH).coerceAtLeast(1f)).coerceAtMost(1f)
      val outW = (srcW * scale).roundToInt().coerceAtLeast(1)
      val outH = (srcH * scale).roundToInt().coerceAtLeast(1)
      val target = readbackOf(tapReadback, outW, outH).also { tapReadback = it }
      val bytes = readUprightRgba(target, applyCurrentEffect = true, mirror = mirrorPreview, zoom = zoom)
      val bmp = Bitmap.createBitmap(outW, outH, Bitmap.Config.ARGB_8888)
      bmp.copyPixelsFromBuffer(ByteBuffer.wrap(bytes))
      bitmap = bmp
    }
    return bitmap
  }

  fun setInputSize(width: Int, height: Int, sensorOrientation: Int) {
    runBlocking {
      if (released) return@runBlocking
      surfaceTexture.setDefaultBufferSize(width, height)
      bufferWidth = width
      bufferHeight = height
      val swapped = sensorOrientation % 180 == 90
      contentWidth = if (swapped) height else width
      contentHeight = if (swapped) width else height
    }
  }

  fun setPreview(surface: Surface?, width: Int, height: Int) {
    runBlocking {
      if (released) return@runBlocking
      val current = preview
      if (current != null && current.surface === surface) {
        current.width = width
        current.height = height
        return@runBlocking
      }
      current?.let { releaseTarget(it) }
      // Cleared first so a failed createTarget cannot leave the released target behind.
      preview = null
      preview = if (surface != null && surface.isValid) createTarget(surface, width, height) else null
    }
  }

  fun startEncoding(
    surface: Surface,
    width: Int,
    height: Int,
    rotationDegrees: Int,
    fps: Int,
    mirror: Boolean,
    containerRotation: Int,
  ) {
    runBlocking {
      if (released) return@runBlocking
      encoder?.let { releaseTarget(it) }
      encoder = createTarget(surface, width, height)
      encoderRotationDegrees = rotationDegrees
      encoderPlaybackDegrees = containerRotation
      // The buffer is stored on its side whenever playback rotates by 90 or 270, so a
      // left-right mirror of the upright picture is a vertical flip of that buffer.
      val swapped = mirror && Math.floorMod(containerRotation, 180) == 90
      encoderMirrorX = mirror && !swapped
      encoderMirrorY = swapped
      encoderFrameNs = 1_000_000_000L / fps
      encoderFirstNs = -1L
      encoderLastIndex = -1L
      encoderPaused = false
      droppedFrames = 0L
    }
  }

  /** Until everything that was drawn so far is done. */
  fun awaitGpu() = runBlocking {
    if (released) return@runBlocking
    GLES20.glFinish()
  }

  /** Stops drawing into the encoder but keeps its EGL surface, so the encoder can still end its stream. */
  fun pauseEncoding() {
    runBlocking {
      if (released) return@runBlocking
      encoderPaused = true
    }
  }

  fun stopEncoding() {
    runBlocking {
      if (released) return@runBlocking
      encoderPaused = false
      encoder?.let { releaseTarget(it) }
      encoder = null
      encoderMirrorX = false
      encoderMirrorY = false
    }
  }

  fun release() {
    if (released) return
    runBlocking {
      if (released) return@runBlocking
      // Set before teardown because postAtFrontOfQueue can jump ahead of queued drawFrame callbacks.
      released = true
      surfaceTexture.setOnFrameAvailableListener(null)
      ownEffect?.release()
      ownEffect = null
      preview?.let { releaseTarget(it) }
      encoder?.let { releaseTarget(it) }
      preview = null
      encoder = null
      tapReadback?.release()
      tapReadback = null
      liveReadback?.release()
      liveReadback = null
      while (true) {
        val request = liveRequests.poll() ?: break
        request.frames.completeExceptionally(IllegalStateException("Camera closed"))
      }
      surfaceTexture.release()
      inputSurface.release()
      EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
      EGL14.eglDestroySurface(display, pbuffer)
      EGL14.eglDestroyContext(display, context)
      EGL14.eglTerminate(display)
    }
    thread.quitSafely()
  }

  /** Where the frame sits inside the preview surface, for mapping taps back to the image. */
  fun previewContentRect(): FloatArray {
    val target = preview ?: return floatArrayOf(0f, 0f, 1f, 1f)
    val (sx, sy) = fitScale(target.width, target.height, displayRotationDegrees)
    return floatArrayOf((1f - sx) / 2f, (1f - sy) / 2f, sx, sy)
  }

  private fun flushPendingMask() {
    val mask = pendingMask ?: return
    pendingMask = null
    GLES20.glActiveTexture(GLES20.GL_TEXTURE1)
    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, maskTextureId)
    val buffer = ByteBuffer.allocateDirect(mask.width * mask.height).apply {
      put(mask.data, 0, mask.width * mask.height)
      position(0)
    }
    GLES20.glPixelStorei(GLES20.GL_UNPACK_ALIGNMENT, 1)
    if (mask.width != maskWidth || mask.height != maskHeight) {
      GLES20.glTexImage2D(
        GLES20.GL_TEXTURE_2D,
        0,
        GLES20.GL_LUMINANCE,
        mask.width,
        mask.height,
        0,
        GLES20.GL_LUMINANCE,
        GLES20.GL_UNSIGNED_BYTE,
        buffer,
      )
      maskWidth = mask.width
      maskHeight = mask.height
    } else {
      GLES20.glTexSubImage2D(
        GLES20.GL_TEXTURE_2D,
        0,
        0,
        0,
        mask.width,
        mask.height,
        GLES20.GL_LUMINANCE,
        GLES20.GL_UNSIGNED_BYTE,
        buffer,
      )
    }
    maskRotationDegrees = mask.rotationDegrees
    hasMask = true
  }

  private fun drawFrame() {
    if (released) return
    surfaceTexture.updateTexImage()
    surfaceTexture.getTransformMatrix(stMatrix)
    val timestampNs = surfaceTexture.timestamp
    frameNs = timestampNs
    flushPendingMask()
    preview?.let { target ->
      if (!EGL14.eglMakeCurrent(display, target.egl, target.egl, context)) return@let
      val (sx, sy) = fitScale(target.width, target.height, displayRotationDegrees)
      draw(
        target.width,
        target.height,
        sx,
        sy,
        -displayRotationDegrees,
        mirrorPreview,
        false,
        effect,
        displayRotationDegrees + heldDegrees,
      )
      drawFrames(target.width * sx, target.height * sy, target.width / 2f, target.height / 2f)
      EGL14.eglSwapBuffers(display, target.egl)
    }
    encoder?.takeUnless { encoderPaused }?.let { target ->
      if (!EGL14.eglMakeCurrent(display, target.egl, target.egl, context)) return@let
      draw(
        target.width,
        target.height,
        1f,
        1f,
        -encoderRotationDegrees,
        encoderMirrorX,
        encoderMirrorY,
        effect,
        encoderPlaybackDegrees,
      )
      EGLExt.eglPresentationTimeANDROID(display, target.egl, constantRateTimestamp(timestampNs))
      EGL14.eglSwapBuffers(display, target.egl)
    }
    EGL14.eglMakeCurrent(display, pbuffer, pbuffer, context)
    maybeTapFrame()
    answerLiveRequests()
    onFrame(timestampNs)
  }

  /** The model looks a few times a second and misses a face now and then; the frames glide and wait. */
  private fun followFaces() {
    if (faces.isEmpty() && faceFrames.isEmpty()) return
    val now = SystemClock.elapsedRealtime()
    val before = faceFrames.toMutableList()
    val found = faces.filter { now - it.seenAtMs < 1_000 }.map { face ->
      val last = before.filter { abs(it.x - face.x) < face.width && abs(it.y - face.y) < face.height }
        .minByOrNull { abs(it.x - face.x) + abs(it.y - face.y) }
        ?: return@map face
      before.remove(last)
      FaceBox(
        x = last.x + (face.x - last.x) * 0.35f,
        y = last.y + (face.y - last.y) * 0.35f,
        width = last.width + (face.width - last.width) * 0.35f,
        height = last.height + (face.height - last.height) * 0.35f,
        seenAtMs = face.seenAtMs,
      )
    }
    faceFrames = found + before.filter { now - it.seenAtMs < FACE_WAIT_MS }
  }

  /** On a picture of [width] by [height] around [middleX] and [middleY], in pixels from the bottom left. */
  private fun drawFrames(width: Float, height: Float, middleX: Float, middleY: Float) {
    followFaces()
    val zoom = zoomFrame
    if (faceFrames.isEmpty() && zoom < 1f) return
    val line = max(2, (min(width, height) * 0.005f).roundToInt())
    GLES20.glEnable(GLES20.GL_SCISSOR_TEST)
    for (face in faceFrames) {
      // The model sees a squeezed picture and answers with squares, so only the area is right.
      val side = sqrt(width * face.width * height * face.height)
      val x = if (mirrorPreview) 0.5f - face.x else face.x - 0.5f
      drawCorners(middleX + width * x, middleY + height * (0.5f - face.y), side, side, line)
    }
    if (zoom >= 1f) drawCorners(middleX, middleY, width / zoom, height / zoom, line)
    GLES20.glDisable(GLES20.GL_SCISSOR_TEST)
  }

  private fun drawCorners(middleX: Float, middleY: Float, width: Float, height: Float, line: Int) {
    val left = (middleX - width / 2).roundToInt()
    val right = (middleX + width / 2).roundToInt()
    val bottom = (middleY - height / 2).roundToInt()
    val top = (middleY + height / 2).roundToInt()
    val arm = (min(width, height) / 4).roundToInt()
    // White on a thin dark edge shows on any picture.
    for ((edge, shade) in listOf(1 to 0f, 0 to 1f)) {
      GLES20.glClearColor(shade, shade, shade, 1f)
      for (x in listOf(left, right - arm)) for (y in listOf(bottom, top - line)) clearRect(x, y, arm, line, edge)
      for (x in listOf(left, right - line)) for (y in listOf(bottom, top - arm)) clearRect(x, y, line, arm, edge)
    }
  }

  private fun clearRect(x: Int, y: Int, width: Int, height: Int, edge: Int) {
    GLES20.glScissor(x - edge, y - edge, width + 2 * edge, height + 2 * edge)
    GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
  }

  private fun maybeTapFrame() {
    val spec = tapSpec ?: return
    val now = SystemClock.elapsedRealtime()
    if (now - lastTapMs < spec.intervalMs) return
    lastTapMs = now
    val rotation = displayRotationDegrees
    val target = readbackOf(tapReadback, spec.width, spec.height).also { tapReadback = it }
    val rgba = readUprightRgba(target, applyCurrentEffect = false, mirror = false)
    spec.listener(rgba, spec.width, spec.height, rotation)
  }

  /** Answers with the next camera frame, for as long as the caller waits. */
  suspend fun liveFrames(views: List<LiveView>): List<LiveFrame> {
    val request = LiveRequest(views)
    liveRequests.add(request)
    try {
      check(!released) { "Camera closed" }
      return request.frames.await()
    } finally {
      liveRequests.remove(request)
    }
  }

  private fun answerLiveRequests() {
    while (true) {
      val request = liveRequests.poll() ?: return
      request.frames.completeWith(runCatching { request.views.map { readLiveFrame(it) } })
    }
  }

  private fun readLiveFrame(view: LiveView): LiveFrame {
    val (fullWidth, fullHeight) = uprightSize()
    val width = view.width.coerceIn(16, fullWidth)
    val height = (width.toFloat() * fullHeight / fullWidth).roundToInt()
    val target = readbackOf(liveReadback, width, height).also { liveReadback = it }
    // Before and after the effect stand next to each other, so both face the same way.
    return LiveFrame(readUprightRgba(target, view.effect, mirrorPreview), width, height)
  }

  /** The size of the camera's picture as the display is held now. */
  fun uprightSize(): Pair<Int, Int> =
    if (Math.floorMod(displayRotationDegrees, 180) == 90) contentHeight to contentWidth
    else contentWidth to contentHeight

  private fun readbackOf(current: Readback?, width: Int, height: Int): Readback {
    if (current != null && current.width == width && current.height == height) return current
    current?.release()
    return Readback(width, height)
  }

  /** A picture off the screen that the CPU reads. Lives on the GL thread. */
  private class Readback(val width: Int, val height: Int) {
    private val texture = IntArray(1)
    private val framebuffer = IntArray(1)
    val fbo: Int get() = framebuffer[0]
    val buffer: ByteBuffer = ByteBuffer.allocateDirect(width * height * 4).order(ByteOrder.nativeOrder())

    init {
      GLES20.glGenTextures(1, texture, 0)
      GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, texture[0])
      GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
      GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
      GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_RGBA, width, height, 0, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, null)
      GLES20.glGenFramebuffers(1, framebuffer, 0)
      GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, fbo)
      GLES20.glFramebufferTexture2D(GLES20.GL_FRAMEBUFFER, GLES20.GL_COLOR_ATTACHMENT0, GLES20.GL_TEXTURE_2D, texture[0], 0)
      GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, 0)
    }

    fun release() {
      GLES20.glDeleteFramebuffers(1, framebuffer, 0)
      GLES20.glDeleteTextures(1, texture, 0)
    }
  }

  private fun readUprightRgba(
    target: Readback,
    applyCurrentEffect: Boolean,
    mirror: Boolean,
    zoom: Float = 1f,
  ): ByteArray {
    GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, target.fbo)
    draw(
      target.width,
      target.height,
      zoom,
      zoom,
      -displayRotationDegrees,
      mirror,
      false,
      if (applyCurrentEffect) effect else CameraAiEffect.NONE,
      displayRotationDegrees + heldDegrees,
      topDown = true,
    )
    val buf = target.buffer
    buf.position(0)
    GLES20.glReadPixels(0, 0, target.width, target.height, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, buf)
    GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, 0)
    val out = ByteArray(target.width * target.height * 4)
    buf.position(0)
    buf.get(out)
    return out
  }

  /** Snaps sensor timestamps to the frame grid so the file is constant frame rate. */
  private fun constantRateTimestamp(timestampNs: Long): Long {
    if (encoderFirstNs < 0) encoderFirstNs = timestampNs
    var index = ((timestampNs - encoderFirstNs).toDouble() / encoderFrameNs).roundToLong()
    if (index <= encoderLastIndex) index = encoderLastIndex + 1
    if (encoderLastIndex >= 0 && index > encoderLastIndex + 1) {
      droppedFrames += index - encoderLastIndex - 1
    }
    encoderLastIndex = index
    return encoderFirstNs + index * encoderFrameNs
  }

  private fun fitScale(width: Int, height: Int, rotationDegrees: Int): Pair<Float, Float> {
    val rotated = Math.floorMod(rotationDegrees, 180) == 90
    val contentAspect =
      if (rotated) contentHeight.toFloat() / contentWidth else contentWidth.toFloat() / contentHeight
    val targetAspect = width.toFloat() / height.coerceAtLeast(1)
    return if (contentAspect > targetAspect) 1f to targetAspect / contentAspect
    else contentAspect / targetAspect to 1f
  }

  private fun draw(
    width: Int,
    height: Int,
    sx: Float,
    sy: Float,
    rotationDegrees: Int,
    mirrorX: Boolean,
    mirrorY: Boolean,
    activeEffect: CameraAiEffect,
    /** How far clockwise the drawn picture has to be turned to stand upright. */
    leanDegrees: Int,
    /** Row by row from the top, as glReadPixels hands it to bitmaps and models. */
    topDown: Boolean = false,
  ) {
    GLES20.glViewport(0, 0, width, height)
    GLES20.glClearColor(0f, 0f, 0f, 1f)
    GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
    // Flip the finished picture. A scale inside the texture matrix is in sensor space, and the
    // stream transform turns that into a vertical flip, so the selfie never looks mirrored.
    val position = FloatArray(16).also {
      Matrix.setIdentityM(it, 0)
      Matrix.scaleM(it, 0, if (mirrorX) -sx else sx, if (mirrorY != topDown) -sy else sy, 1f)
    }
    val texMatrix = FloatArray(16)
    Matrix.multiplyMM(texMatrix, 0, stMatrix, 0, rotationAroundMiddle(rotationDegrees), 0)
    // The models saw the picture as the viewfinder has it, and the encoder's lies on its side.
    val maskMatrix = rotationAroundMiddle(rotationDegrees + maskRotationDegrees)
    val own = if (activeEffect == CameraAiEffect.OWN) currentOwnEffect() else null
    if (own != null) {
      val flip = flipAroundMiddle(mirrorX, mirrorY)
      val toDrawn = product(flip, rotationAroundMiddle(leanDegrees))
      val lies = Math.floorMod(rotationDegrees + leanDegrees, 180) == 90
      own.draw(
        OwnEffect.Look(
          position = position,
          upright = product(rotationAroundMiddle(-leanDegrees), flip),
          camera = product(texMatrix, toDrawn),
          mask = product(maskMatrix, toDrawn),
          width = if (lies) contentHeight else contentWidth,
          height = if (lies) contentWidth else contentHeight,
          hasMask = hasMask,
          strength = effectStrength.coerceIn(0f, 1f),
          seconds = (frameNs - ownStartedNs) / 1e9f,
          sound = sound().coerceIn(0f, 1f),
        ),
        QUAD,
        TEX,
        textureId,
        maskTextureId,
      )
      return
    }
    GLES20.glUseProgram(program)
    GLES20.glUniformMatrix4fv(uPosLoc, 1, false, position, 0)
    GLES20.glUniformMatrix4fv(uTexLoc, 1, false, texMatrix, 0)
    GLES20.glUniformMatrix4fv(uMaskLoc, 1, false, maskMatrix, 0)
    GLES20.glUniform1i(uEffectLoc, activeEffect.id)
    GLES20.glUniform1f(uStrengthLoc, effectStrength.coerceIn(0f, 1f))
    GLES20.glUniform1i(uHasMaskLoc, if (hasMask) 1 else 0)
    // Measured on the picture, not on the target: a blur is as wide in the file as in the viewfinder.
    val texel = min(bufferWidth, bufferHeight) / 1080f
    GLES20.glUniform2f(uTexelLoc, texel / bufferWidth, texel / bufferHeight)
    GLES20.glUniform1f(uNightDenoiseLoc, nightDenoise.coerceIn(0f, 1f))
    GLES20.glUniform1f(uMaskFeatherLoc, maskFeather.coerceIn(0f, 1f))
    GLES20.glUniform1f(uBlurRadiusLoc, blurRadius.coerceIn(0f, 1f))
    GLES20.glUniform1i(uInvertMaskLoc, if (invertMask) 1 else 0)
    GLES20.glEnableVertexAttribArray(aPosLoc)
    GLES20.glVertexAttribPointer(aPosLoc, 2, GLES20.GL_FLOAT, false, 0, QUAD)
    GLES20.glEnableVertexAttribArray(aTexLoc)
    GLES20.glVertexAttribPointer(aTexLoc, 2, GLES20.GL_FLOAT, false, 0, TEX)
    GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
    GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId)
    GLES20.glUniform1i(sTexLoc, 0)
    GLES20.glActiveTexture(GLES20.GL_TEXTURE1)
    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, maskTextureId)
    GLES20.glUniform1i(sMaskLoc, 1)
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
  }

  /** Its code was tried before it came here, so it compiles; if not, the picture stays as it is. */
  private fun currentOwnEffect(): OwnEffect? {
    val code = effectCode ?: return null
    ownEffect?.let { if (it.code == code) return it }
    if (code == brokenCode) return null
    val next = runCatching { OwnEffect(code) }.getOrNull()
    if (next == null) {
      brokenCode = code
      return null
    }
    ownEffect?.release()
    ownStartedNs = frameNs
    return next.also { ownEffect = it }
  }

  private fun product(left: FloatArray, right: FloatArray) =
    FloatArray(16).also { Matrix.multiplyMM(it, 0, left, 0, right, 0) }

  private fun flipAroundMiddle(x: Boolean, y: Boolean) = unturned().also {
    Matrix.translateM(it, 0, 0.5f, 0.5f, 0f)
    Matrix.scaleM(it, 0, if (x) -1f else 1f, if (y) -1f else 1f, 1f)
    Matrix.translateM(it, 0, -0.5f, -0.5f, 0f)
  }

  private fun rotationAroundMiddle(degrees: Int) = unturned().also {
    Matrix.translateM(it, 0, 0.5f, 0.5f, 0f)
    Matrix.rotateM(it, 0, degrees.toFloat(), 0f, 0f, 1f)
    Matrix.translateM(it, 0, -0.5f, -0.5f, 0f)
  }

  private fun createTarget(surface: Surface, width: Int, height: Int): Target {
    val egl = EGL14.eglCreateWindowSurface(display, config, surface, intArrayOf(EGL14.EGL_NONE), 0)
    check(egl != EGL14.EGL_NO_SURFACE) { "eglCreateWindowSurface failed" }
    return Target(surface, egl, width, height)
  }

  private fun releaseTarget(target: Target) {
    EGL14.eglMakeCurrent(display, pbuffer, pbuffer, context)
    EGL14.eglDestroySurface(display, target.egl)
  }

  private fun runBlocking(block: () -> Unit) {
    if (Thread.currentThread() == thread) {
      block()
      return
    }
    if (released) return
    val done = CountDownLatch(1)
    var failure: Throwable? = null
    // Before the frames that wait: a heavy effect takes long for each of them.
    if (!handler.postAtFrontOfQueue {
      try {
        block()
      } catch (error: Throwable) {
        failure = error
      } finally {
        done.countDown()
      }
    }) return
    check(done.await(5, TimeUnit.SECONDS)) { "GL thread did not respond" }
    failure?.let { throw it }
  }

  private fun buildProgram(): Int {
    val vertex = compile(
      GLES20.GL_VERTEX_SHADER,
      """
      uniform mat4 uPos;
      uniform mat4 uTex;
      uniform mat4 uMask;
      attribute vec4 aPos;
      attribute vec4 aTex;
      varying vec2 vTex;
      varying vec2 vMask;
      void main() {
        gl_Position = uPos * aPos;
        vTex = (uTex * aTex).xy;
        vec2 upright = (uMask * aTex).xy;
        vMask = vec2(upright.x, 1.0 - upright.y);
      }
      """.trimIndent(),
    )
    val fragment = compile(
      GLES20.GL_FRAGMENT_SHADER,
      """
      #extension GL_OES_EGL_image_external : require
      precision mediump float;
      varying vec2 vTex;
      varying vec2 vMask;
      uniform samplerExternalOES sTex;
      uniform sampler2D sMask;
      uniform int uEffect;
      uniform float uStrength;
      uniform int uHasMask;
      uniform vec2 uTexel;
      uniform float uNightDenoise;
      uniform float uMaskFeather;
      uniform float uBlurRadius;
      uniform int uInvertMask;

      float luma(vec3 c) {
        return dot(c, vec3(0.299, 0.587, 0.114));
      }

      // Zero-DCE inspired iterative curve lift with highlight protection and tunable denoising.
      vec3 nightBoost(vec3 c, float s) {
        vec3 n = (
          c * 4.0 +
          texture2D(sTex, vTex + vec2(uTexel.x, 0.0)).rgb +
          texture2D(sTex, vTex - vec2(uTexel.x, 0.0)).rgb +
          texture2D(sTex, vTex + vec2(0.0, uTexel.y)).rgb +
          texture2D(sTex, vTex - vec2(0.0, uTexel.y)).rgb
        ) / 8.0;
        vec3 base = mix(c, n, (0.2 + 0.7 * uNightDenoise) * s);
        float alpha = 0.72 * s;
        vec3 x = clamp(base, 0.0, 1.0);
        for (int i = 0; i < 3; i++) {
          x = x + alpha * x * (1.0 - x);
        }
        float y = luma(x);
        x = mix(x, x * (1.0 + 0.18 * (1.0 - y)), s);
        // Subtle chroma restore without amplifying dark noise.
        float sat = mix(1.0, 1.12, smoothstep(0.08, 0.45, y) * s);
        x = mix(vec3(y), x, sat);
        return clamp(x, 0.0, 1.0);
      }

      vec3 filmGrade(vec3 c, float s) {
        vec3 g = smoothstep(0.0, 1.0, c);
        g = mix(c, g, 0.55);
        g.r *= 1.06;
        g.g *= 1.01;
        g.b *= 0.94;
        float shadow = 1.0 - smoothstep(0.0, 0.5, luma(g));
        g += vec3(-0.02, 0.015, 0.04) * shadow;
        float vig = 1.0 - 0.35 * dot(vMask - 0.5, vMask - 0.5) * 2.2;
        g *= clamp(vig, 0.65, 1.0);
        return mix(c, clamp(g, 0.0, 1.0), s);
      }

      vec3 edgeSketch(vec3 c, float s) {
        vec2 dx = vec2(uTexel.x * 2.0, 0.0);
        vec2 dy = vec2(0.0, uTexel.y * 2.0);
        float tl = luma(texture2D(sTex, vTex - dx + dy).rgb);
        float tr = luma(texture2D(sTex, vTex + dx + dy).rgb);
        float bl = luma(texture2D(sTex, vTex - dx - dy).rgb);
        float br = luma(texture2D(sTex, vTex + dx - dy).rgb);
        float gx = tr + 2.0 * luma(texture2D(sTex, vTex + dx).rgb) + br - tl - 2.0 * luma(texture2D(sTex, vTex - dx).rgb) - bl;
        float gy = bl + 2.0 * luma(texture2D(sTex, vTex - dy).rgb) + br - tl - 2.0 * luma(texture2D(sTex, vTex + dy).rgb) - tr;
        float edge = smoothstep(0.08, 0.38, length(vec2(gx, gy)));
        float gray = luma(c);
        vec3 ink = mix(vec3(gray * 0.95 + 0.05), vec3(0.06, 0.08, 0.11), edge);
        return mix(c, ink, s);
      }

      vec3 softBlur(vec3 center, float radius) {
        vec2 r = uTexel * radius;
        vec3 acc = center * 2.0;
        acc += texture2D(sTex, vTex + vec2( r.x,  0.0)).rgb;
        acc += texture2D(sTex, vTex + vec2(-r.x,  0.0)).rgb;
        acc += texture2D(sTex, vTex + vec2( 0.0,  r.y)).rgb;
        acc += texture2D(sTex, vTex + vec2( 0.0, -r.y)).rgb;
        acc += texture2D(sTex, vTex + vec2( r.x * 0.7,  r.y * 0.7)).rgb;
        acc += texture2D(sTex, vTex + vec2(-r.x * 0.7,  r.y * 0.7)).rgb;
        acc += texture2D(sTex, vTex + vec2( r.x * 0.7, -r.y * 0.7)).rgb;
        acc += texture2D(sTex, vTex + vec2(-r.x * 0.7, -r.y * 0.7)).rgb;
        return acc / 10.0;
      }

      vec3 depthPalette(float d) {
        vec3 a = vec3(0.08, 0.04, 0.24);
        vec3 b = vec3(0.62, 0.14, 0.56);
        vec3 c = vec3(0.98, 0.55, 0.15);
        vec3 e = vec3(0.99, 0.98, 0.65);
        if (d < 0.33) return mix(a, b, d * 3.0);
        if (d < 0.66) return mix(b, c, (d - 0.33) * 3.0);
        return mix(c, e, (d - 0.66) * 3.0);
      }

      void main() {
        vec3 base = texture2D(sTex, vTex).rgb;
        if (uEffect == 0) {
          gl_FragColor = vec4(base, 1.0);
          return;
        }
        if (uEffect == 1) {
          gl_FragColor = vec4(nightBoost(base, uStrength), 1.0);
          return;
        }
        if (uEffect == 2) {
          gl_FragColor = vec4(filmGrade(base, uStrength), 1.0);
          return;
        }
        if (uEffect == 3) {
          gl_FragColor = vec4(edgeSketch(base, uStrength), 1.0);
          return;
        }
        float m = uHasMask == 1 ? texture2D(sMask, vMask).r : 1.0;
        if (uInvertMask == 1) m = 1.0 - m;
        float halfEdge = 0.04 + 0.24 * uMaskFeather;
        float lo = clamp(0.5 - halfEdge, 0.0, 0.49);
        float hi = clamp(0.5 + halfEdge, 0.51, 1.0);
        if (uEffect == 4 || uEffect == 7) {
          // Person blur / Depth bokeh: foreground crisp, background softly blurred.
          float keep = smoothstep(lo, hi, m);
          vec3 blurred = softBlur(base, 3.0 + 18.0 * uBlurRadius * uStrength);
          gl_FragColor = vec4(mix(blurred, base, keep), 1.0);
          return;
        }
        if (uEffect == 5) {
          // Subject pop: person in color, background crisp B&W.
          float keep = smoothstep(lo, hi, m);
          float g = luma(base);
          vec3 bw = mix(base, vec3(g * g * 0.25 + g * 0.78), uStrength);
          gl_FragColor = vec4(mix(bw, base, keep), 1.0);
          return;
        }
        if (uEffect == 6) {
          // Studio backdrop replacement.
          float keep = smoothstep(lo, hi, m);
          float dist = length(vMask - vec2(0.5, 0.42));
          vec3 studio = mix(vec3(0.16, 0.20, 0.28), vec3(0.03, 0.04, 0.06), smoothstep(0.1, 0.9, dist));
          vec3 bg = mix(base, studio, uStrength);
          gl_FragColor = vec4(mix(bg, base, keep), 1.0);
          return;
        }
        if (uEffect == 8) {
          // Depth spotlight: keep close foreground lit, dim & cool far background.
          float keep = smoothstep(lo, hi, m);
          vec3 far = base * vec3(0.28, 0.32, 0.44);
          vec3 bg = mix(base, far, uStrength);
          gl_FragColor = vec4(mix(bg, base * (1.0 + 0.08 * uStrength), keep), 1.0);
          return;
        }
        if (uEffect == 9) {
          // Depth / mask heatmap visualization.
          vec3 heat = depthPalette(m);
          gl_FragColor = vec4(mix(base, heat, 0.85 * uStrength), 1.0);
          return;
        }
        gl_FragColor = vec4(base, 1.0);
      }
      """.trimIndent(),
    )
    val program = GLES20.glCreateProgram()
    GLES20.glAttachShader(program, vertex)
    GLES20.glAttachShader(program, fragment)
    GLES20.glLinkProgram(program)
    val status = IntArray(1)
    GLES20.glGetProgramiv(program, GLES20.GL_LINK_STATUS, status, 0)
    check(status[0] == GLES20.GL_TRUE) { "Link failed: ${GLES20.glGetProgramInfoLog(program)}" }
    return program
  }

  private fun compile(type: Int, source: String): Int {
    val shader = GLES20.glCreateShader(type)
    GLES20.glShaderSource(shader, source)
    GLES20.glCompileShader(shader)
    val status = IntArray(1)
    GLES20.glGetShaderiv(shader, GLES20.GL_COMPILE_STATUS, status, 0)
    check(status[0] == GLES20.GL_TRUE) { "Shader failed: ${GLES20.glGetShaderInfoLog(shader)}" }
    return shader
  }

  companion object {
    private const val EGL_RECORDABLE_ANDROID = 0x3142
    private const val FACE_WAIT_MS = 350L

    /** The corners of a target, and those of the picture on it. */
    val QUAD: FloatBuffer = floatBuffer(floatArrayOf(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f))
    val TEX: FloatBuffer = floatBuffer(floatArrayOf(0f, 0f, 1f, 0f, 0f, 1f, 1f, 1f))

    fun unturned() = FloatArray(16).also { Matrix.setIdentityM(it, 0) }

    private fun floatBuffer(values: FloatArray): FloatBuffer =
      ByteBuffer.allocateDirect(values.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer().apply {
        put(values)
        position(0)
      }
  }
}
