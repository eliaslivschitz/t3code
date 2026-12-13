package expo.modules.t3camera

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
import android.view.Surface
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.roundToLong

/**
 * Camera frames land in one OES texture and are drawn to the preview and, while recording,
 * to the encoder. The camera session never sees the preview surface, so fold, unfold and
 * rotation only swap an EGL surface and never interrupt a take.
 * Later layers (filters, split screen, backgrounds) belong in [drawFrame]'s shader pass.
 */
class GlRenderer(private val onFrame: (timestampNs: Long) -> Unit) {
  private val thread = HandlerThread("t3camera-gl").apply { start() }
  private val handler = Handler(thread.looper)

  private var display: EGLDisplay = EGL14.EGL_NO_DISPLAY
  private var context: EGLContext = EGL14.EGL_NO_CONTEXT
  private var config: EGLConfig? = null
  private var pbuffer: EGLSurface = EGL14.EGL_NO_SURFACE
  private var program = 0
  private var textureId = 0
  private lateinit var surfaceTexture: SurfaceTexture
  lateinit var inputSurface: Surface
    private set

  private val stMatrix = FloatArray(16)
  private val quad: FloatBuffer = floatBuffer(floatArrayOf(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f))
  private val tex: FloatBuffer = floatBuffer(floatArrayOf(0f, 0f, 1f, 0f, 0f, 1f, 1f, 1f))

  private class Target(val surface: Surface, val egl: EGLSurface, var width: Int, var height: Int)

  private var preview: Target? = null
  private var encoder: Target? = null

  /** Texture coordinates arrive upright for the device's natural orientation. */
  @Volatile var contentWidth = 1920
  @Volatile var contentHeight = 1080
  @Volatile var displayRotationDegrees = 0
  /** Left-right flip of the viewfinder. Applied in screen space, not sensor space. */
  @Volatile var mirrorPreview = false
  private var encoderRotationDegrees = 0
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
    val textures = IntArray(1)
    GLES20.glGenTextures(1, textures, 0)
    textureId = textures[0]
    GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId)
    GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
    GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
    GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
    GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
    surfaceTexture = SurfaceTexture(textureId)
    surfaceTexture.setOnFrameAvailableListener({ drawFrame() }, handler)
    inputSurface = Surface(surfaceTexture)
  }

  fun setInputSize(width: Int, height: Int, sensorOrientation: Int) {
    runBlocking {
      surfaceTexture.setDefaultBufferSize(width, height)
      val swapped = sensorOrientation % 180 == 90
      contentWidth = if (swapped) height else width
      contentHeight = if (swapped) width else height
    }
  }

  fun setPreview(surface: Surface?, width: Int, height: Int) {
    runBlocking {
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
      encoder?.let { releaseTarget(it) }
      encoder = createTarget(surface, width, height)
      encoderRotationDegrees = rotationDegrees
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

  /** Stops drawing into the encoder but keeps its EGL surface, so the encoder can still end its stream. */
  fun pauseEncoding() {
    runBlocking { encoderPaused = true }
  }

  fun stopEncoding() {
    runBlocking {
      encoderPaused = false
      encoder?.let { releaseTarget(it) }
      encoder = null
      encoderMirrorX = false
      encoderMirrorY = false
    }
  }

  fun release() {
    runBlocking {
      preview?.let { releaseTarget(it) }
      encoder?.let { releaseTarget(it) }
      preview = null
      encoder = null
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

  private fun drawFrame() {
    surfaceTexture.updateTexImage()
    surfaceTexture.getTransformMatrix(stMatrix)
    val timestampNs = surfaceTexture.timestamp
    preview?.let { target ->
      if (!EGL14.eglMakeCurrent(display, target.egl, target.egl, context)) return@let
      val (sx, sy) = fitScale(target.width, target.height, displayRotationDegrees)
      draw(target.width, target.height, sx, sy, -displayRotationDegrees, mirrorPreview, false)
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
      )
      EGLExt.eglPresentationTimeANDROID(display, target.egl, constantRateTimestamp(timestampNs))
      EGL14.eglSwapBuffers(display, target.egl)
    }
    EGL14.eglMakeCurrent(display, pbuffer, pbuffer, context)
    onFrame(timestampNs)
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
  ) {
    GLES20.glViewport(0, 0, width, height)
    GLES20.glClearColor(0f, 0f, 0f, 1f)
    GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
    GLES20.glUseProgram(program)
    // Flip the finished picture. A scale inside the texture matrix is in sensor space, and the
    // stream transform turns that into a vertical flip, so the selfie never looks mirrored.
    val position = FloatArray(16).also {
      Matrix.setIdentityM(it, 0)
      Matrix.scaleM(it, 0, if (mirrorX) -sx else sx, if (mirrorY) -sy else sy, 1f)
    }
    val rotate = FloatArray(16).also {
      Matrix.setIdentityM(it, 0)
      Matrix.translateM(it, 0, 0.5f, 0.5f, 0f)
      Matrix.rotateM(it, 0, rotationDegrees.toFloat(), 0f, 0f, 1f)
      Matrix.translateM(it, 0, -0.5f, -0.5f, 0f)
    }
    val texMatrix = FloatArray(16)
    Matrix.multiplyMM(texMatrix, 0, stMatrix, 0, rotate, 0)
    GLES20.glUniformMatrix4fv(GLES20.glGetUniformLocation(program, "uPos"), 1, false, position, 0)
    GLES20.glUniformMatrix4fv(GLES20.glGetUniformLocation(program, "uTex"), 1, false, texMatrix, 0)
    val aPos = GLES20.glGetAttribLocation(program, "aPos")
    val aTex = GLES20.glGetAttribLocation(program, "aTex")
    GLES20.glEnableVertexAttribArray(aPos)
    GLES20.glVertexAttribPointer(aPos, 2, GLES20.GL_FLOAT, false, 0, quad)
    GLES20.glEnableVertexAttribArray(aTex)
    GLES20.glVertexAttribPointer(aTex, 2, GLES20.GL_FLOAT, false, 0, tex)
    GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
    GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId)
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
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
    val done = CountDownLatch(1)
    var failure: Throwable? = null
    handler.post {
      try {
        block()
      } catch (error: Throwable) {
        failure = error
      } finally {
        done.countDown()
      }
    }
    check(done.await(5, TimeUnit.SECONDS)) { "GL thread did not respond" }
    failure?.let { throw it }
  }

  private fun buildProgram(): Int {
    val vertex = compile(
      GLES20.GL_VERTEX_SHADER,
      """
      uniform mat4 uPos;
      uniform mat4 uTex;
      attribute vec4 aPos;
      attribute vec4 aTex;
      varying vec2 vTex;
      void main() {
        gl_Position = uPos * aPos;
        vTex = (uTex * aTex).xy;
      }
      """.trimIndent(),
    )
    val fragment = compile(
      GLES20.GL_FRAGMENT_SHADER,
      """
      #extension GL_OES_EGL_image_external : require
      precision mediump float;
      varying vec2 vTex;
      uniform samplerExternalOES sTex;
      void main() {
        gl_FragColor = texture2D(sTex, vTex);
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

  private companion object {
    const val EGL_RECORDABLE_ANDROID = 0x3142

    fun floatBuffer(values: FloatArray): FloatBuffer =
      ByteBuffer.allocateDirect(values.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer().apply {
        put(values)
        position(0)
      }
  }
}
