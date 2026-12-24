package expo.modules.t3camera

import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLExt
import android.opengl.EGLSurface
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.os.SystemClock
import android.view.Surface
import java.nio.ByteBuffer
import java.nio.FloatBuffer
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import kotlin.concurrent.thread
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * An effect that somebody wrote in a conversation, as `vec3 effect(vec2 uv)` in GLSL ES 3.00. What
 * the code can use is told on the Filter card of the studio (`camera-live.ts`), and has to match.
 */
class OwnEffect(val code: String) {
  /** How the picture lies in the target, and what the effect hears and knows about it. */
  class Look(
    val position: FloatArray,
    /** From the drawn corner to the upright picture, as people see it. */
    val upright: FloatArray,
    /** From the upright picture to the camera's texture, and to the mask. */
    val camera: FloatArray,
    val mask: FloatArray,
    val width: Int,
    val height: Int,
    val hasMask: Boolean,
    val strength: Float,
    val seconds: Float,
    val sound: Float,
  )

  private val program = link(VERTEX, "$BEFORE$code\n$AFTER")
  private val places = HashMap<String, Int>()
  private fun place(name: String) = places.getOrPut(name) { GLES20.glGetUniformLocation(program, name) }

  fun draw(look: Look, quad: FloatBuffer, tex: FloatBuffer, cameraTexture: Int, maskTexture: Int) {
    GLES20.glUseProgram(program)
    GLES20.glUniformMatrix4fv(place("t3Position"), 1, false, look.position, 0)
    GLES20.glUniformMatrix4fv(place("t3Upright"), 1, false, look.upright, 0)
    GLES20.glUniformMatrix4fv(place("t3ToCamera"), 1, false, look.camera, 0)
    GLES20.glUniformMatrix4fv(place("t3ToMask"), 1, false, look.mask, 0)
    GLES20.glUniform1i(place("t3HasMask"), if (look.hasMask) 1 else 0)
    GLES20.glUniform1f(place("strength"), look.strength)
    GLES20.glUniform1f(place("time"), look.seconds)
    GLES20.glUniform1f(place("sound"), look.sound)
    GLES20.glUniform1f(place("aspect"), look.width.toFloat() / look.height)
    // A step as wide in the file as in the viewfinder and in a small preview.
    val step = min(look.width, look.height) / 1080f
    GLES20.glUniform2f(place("pixel"), step / look.width, step / look.height)
    GLES20.glEnableVertexAttribArray(POS)
    GLES20.glVertexAttribPointer(POS, 2, GLES20.GL_FLOAT, false, 0, quad)
    GLES20.glEnableVertexAttribArray(TEX)
    GLES20.glVertexAttribPointer(TEX, 2, GLES20.GL_FLOAT, false, 0, tex)
    GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
    GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, cameraTexture)
    GLES20.glUniform1i(place("t3Camera"), 0)
    GLES20.glActiveTexture(GLES20.GL_TEXTURE1)
    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, maskTexture)
    GLES20.glUniform1i(place("t3Mask"), 1)
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
  }

  fun release() = GLES20.glDeleteProgram(program)

  companion object {
    /** Fixed places: a compiler may drop an input that the code does not use. */
    private const val POS = 0
    private const val TEX = 1
    private const val TRIAL_SIDE = 256
    private const val TRIAL_LIMIT_MS = 6_000L
    /** The driver ends the whole app, and the take with it, after a drawing of about three seconds. */
    private const val FRAME_LIMIT_MS = 1_000.0
    private const val WARM_UP_MS = 250.0
    private const val LARGEST_FRAME = 3840 * 2160
    private const val ENDLESS = "The effect does not come to an end, or is far too heavy."

    @Volatile private var lastGood: String? = null

    /**
     * Answers why this phone cannot run the code, or null when it can. It is tried away from the
     * camera's picture: a compiler takes its time, and code that never ends takes its GPU context
     * down with it. An effect that is only slow passes.
     */
    @Synchronized
    fun problemOf(code: String): String? {
      if (code == lastGood) return null
      val answer = CompletableFuture<String?>()
      thread(name = "t3camera-effect-trial", isDaemon = true) {
        answer.complete(runCatching { tryOut(code) }.getOrElse { readable(it.message ?: "$it") })
      }
      val problem = try {
        answer.get(TRIAL_LIMIT_MS, TimeUnit.MILLISECONDS)
      } catch (_: TimeoutException) {
        ENDLESS
      }
      if (problem == null) lastGood = code
      return problem
    }

    /** What the compiler says, without its own talk. */
    private fun readable(log: String): String =
      log.lines()
        .filter { it.isNotBlank() && "compilation errors" !in it }
        .joinToString("\n") { it.trim().replace(Regex("""^ERROR: \d+:(\d+):"""), "Line $1:") }
        .ifEmpty { "The code does not compile." }

    private fun tryOut(code: String): String? = onOwnContext {
      if (!Regex("""\beffect\s*\(""").containsMatchIn(code)) {
        return@onOwnContext "The code has no `vec3 effect(vec2 uv)`."
      }
      val effect = OwnEffect(code)
      val still = GlRenderer.unturned()
      val look = OwnEffect.Look(
        still, still, still, still, TRIAL_SIDE, TRIAL_SIDE,
        hasMask = true, strength = 1f, seconds = 1f, sound = 0.5f,
      )
      val textures = IntArray(2)
      GLES20.glGenTextures(2, textures, 0)
      fillTrial(textures[0], textures[1])
      GLES20.glViewport(0, 0, TRIAL_SIDE, TRIAL_SIDE)
      // A GPU that was asleep is several times slower at first.
      var fastestMs = Double.MAX_VALUE
      var allMs = 0.0
      while (allMs < WARM_UP_MS) {
        val startedNs = SystemClock.elapsedRealtimeNanos()
        effect.draw(look, GlRenderer.QUAD, GlRenderer.TEX, textures[0], textures[1])
        GLES20.glFinish()
        val tookMs = (SystemClock.elapsedRealtimeNanos() - startedNs) / 1e6
        if (tookMs > FRAME_LIMIT_MS) return@onOwnContext ENDLESS
        fastestMs = min(fastestMs, tookMs)
        allMs += tookMs
      }
      val error = GLES20.glGetError()
      val frameMs = fastestMs * LARGEST_FRAME / (TRIAL_SIDE * TRIAL_SIDE)
      when {
        error != GLES20.GL_NO_ERROR -> "The GPU gave up on the effect (0x${error.toString(16)})."
        frameMs > FRAME_LIMIT_MS ->
          "The effect is too heavy: one 4K picture would take about ${(frameMs / 100).roundToInt() / 10.0} seconds."
        else -> null
      }
    }

    /** A picture and a mask that go from black to white, so every branch of the code has its turn. */
    private fun fillTrial(cameraTexture: Int, maskTexture: Int) {
      GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, maskTexture)
      for (filter in listOf(GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_TEXTURE_MAG_FILTER)) {
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, filter, GLES20.GL_LINEAR)
      }
      GLES20.glPixelStorei(GLES20.GL_UNPACK_ALIGNMENT, 1)
      val ends = ByteBuffer.wrap(byteArrayOf(0, -1))
      GLES20.glTexImage2D(
        GLES20.GL_TEXTURE_2D, 0, GLES20.GL_LUMINANCE, 2, 1, 0, GLES20.GL_LUMINANCE, GLES20.GL_UNSIGNED_BYTE, ends,
      )
      val picture = SurfaceTexture(cameraTexture)
      picture.setDefaultBufferSize(TRIAL_SIDE, TRIAL_SIDE)
      val surface = Surface(picture)
      val canvas = surface.lockCanvas(null)
      val side = TRIAL_SIDE.toFloat()
      canvas.drawPaint(Paint().apply { shader = LinearGradient(0f, 0f, 0f, side, Color.BLACK, Color.WHITE, Shader.TileMode.CLAMP) })
      surface.unlockCanvasAndPost(canvas)
      picture.updateTexImage()
    }

    private fun <T> onOwnContext(block: () -> T): T {
      val display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
      check(EGL14.eglInitialize(display, IntArray(1), 0, IntArray(1), 0)) { "eglInitialize failed" }
      val configs = arrayOfNulls<EGLConfig>(1)
      val wanted = intArrayOf(
        EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8,
        EGL14.EGL_RENDERABLE_TYPE, EGLExt.EGL_OPENGL_ES3_BIT_KHR,
        EGL14.EGL_SURFACE_TYPE, EGL14.EGL_PBUFFER_BIT,
        EGL14.EGL_NONE,
      )
      var context: EGLContext = EGL14.EGL_NO_CONTEXT
      var surface: EGLSurface = EGL14.EGL_NO_SURFACE
      try {
        check(EGL14.eglChooseConfig(display, wanted, 0, configs, 0, 1, IntArray(1), 0) && configs[0] != null) { "No EGL config" }
        context = EGL14.eglCreateContext(
          display, configs[0], EGL14.EGL_NO_CONTEXT,
          intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 3, EGL14.EGL_NONE), 0,
        )
        surface = EGL14.eglCreatePbufferSurface(
          display, configs[0],
          intArrayOf(EGL14.EGL_WIDTH, TRIAL_SIDE, EGL14.EGL_HEIGHT, TRIAL_SIDE, EGL14.EGL_NONE), 0,
        )
        check(EGL14.eglMakeCurrent(display, surface, surface, context)) { "eglMakeCurrent failed" }
        return block()
      } finally {
        EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
        if (surface != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(display, surface)
        if (context != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(display, context)
        EGL14.eglReleaseThread()
      }
    }

    private fun link(vertex: String, fragment: String): Int {
      val program = GLES20.glCreateProgram()
      for ((type, source) in listOf(GLES20.GL_VERTEX_SHADER to vertex, GLES20.GL_FRAGMENT_SHADER to fragment)) {
        val shader = GLES20.glCreateShader(type)
        GLES20.glShaderSource(shader, source)
        GLES20.glCompileShader(shader)
        val status = IntArray(1)
        GLES20.glGetShaderiv(shader, GLES20.GL_COMPILE_STATUS, status, 0)
        check(status[0] == GLES20.GL_TRUE) { GLES20.glGetShaderInfoLog(shader) }
        GLES20.glAttachShader(program, shader)
        GLES20.glDeleteShader(shader)
      }
      GLES20.glLinkProgram(program)
      val status = IntArray(1)
      GLES20.glGetProgramiv(program, GLES20.GL_LINK_STATUS, status, 0)
      check(status[0] == GLES20.GL_TRUE) { GLES20.glGetProgramInfoLog(program) }
      return program
    }

    private val VERTEX = """
      #version 300 es
      uniform mat4 t3Position;
      uniform mat4 t3Upright;
      layout(location = 0) in vec4 t3Pos;
      layout(location = 1) in vec4 t3Tex;
      out highp vec2 t3Uv;
      void main() {
        gl_Position = t3Position * t3Pos;
        t3Uv = (t3Upright * t3Tex).xy;
      }
    """.trimIndent()

    /** The numbers of the lines in an error are those of the code itself. */
    private val BEFORE = """
      #version 300 es
      #extension GL_OES_EGL_image_external_essl3 : require
      precision highp float;
      precision highp int;
      in highp vec2 t3Uv;
      out vec4 t3Out;
      uniform samplerExternalOES t3Camera;
      uniform sampler2D t3Mask;
      uniform mat4 t3ToCamera;
      uniform mat4 t3ToMask;
      uniform int t3HasMask;
      uniform float strength;
      uniform float time;
      uniform float sound;
      uniform float aspect;
      uniform vec2 pixel;
      vec3 camera(vec2 uv) {
        return texture(t3Camera, (t3ToCamera * vec4(uv, 0.0, 1.0)).xy).rgb;
      }
      float mask(vec2 uv) {
        vec2 at = (t3ToMask * vec4(uv, 0.0, 1.0)).xy;
        return t3HasMask == 1 ? texture(t3Mask, vec2(at.x, 1.0 - at.y)).r : 1.0;
      }
      vec3 effect(vec2 uv);
      #line 1

    """.trimIndent()

    private val AFTER = """
      void main() {
        t3Out = vec4(clamp(effect(t3Uv), 0.0, 1.0), 1.0);
      }
    """.trimIndent()
  }
}
