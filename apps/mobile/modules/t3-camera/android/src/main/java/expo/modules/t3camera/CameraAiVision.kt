package expo.modules.t3camera

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.os.SystemClock
import android.util.Log
import com.google.ai.edge.litert.Accelerator
import com.google.ai.edge.litert.CompiledModel
import com.google.ai.edge.litert.Environment
import com.google.ai.edge.litert.TensorBuffer
import java.io.Closeable
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import org.tensorflow.lite.DataType
import org.tensorflow.lite.Interpreter
import org.tensorflow.lite.Tensor

private const val TAG = "CameraAiVision"

/** The first start on the NPU compiles the model on the phone: 11 s for Depth Anything on an S24. */
private const val LOAD_LIMIT_SECONDS = 90L

/** Sigmoid of 0.65 probability. */
private const val FACE_LOGIT = 0.62f

/** A part of the phone that can run a model, as the user picks it. */
enum class CameraAiProcessor(val wire: String, val accelerator: Accelerator) {
  NPU("npu", Accelerator.NPU),
  GPU("gpu", Accelerator.GPU),
  CPU("cpu", Accelerator.CPU);

  companion object {
    fun fromWire(value: String?): CameraAiProcessor = entries.firstOrNull { it.wire == value } ?: NPU
  }
}

/** Runs one vision model (MediaPipe Selfie or Face, Depth Anything V2 or V3) off the GL thread. */
class CameraAiVision(
  private val context: Context,
  val modelId: String,
  val wanted: CameraAiProcessor,
  private val onMask: (data: ByteArray, width: Int, height: Int) -> Unit,
  private val onObservation: (Map<String, Any?>) -> Unit,
) : Closeable {
  /** One input or output, with the numbers that turn its bytes into values. */
  private class Port(tensor: Tensor) {
    val shape: IntArray = tensor.shape()
    val type: DataType = tensor.dataType()
    val scale = tensor.quantizationParams().scale.let { if (it == 0f) 1f else it }
    val zeroPoint = tensor.quantizationParams().zeroPoint
    val count = tensor.numElements()
    val bytes: ByteBuffer = ByteBuffer.allocateDirect(tensor.numBytes()).order(ByteOrder.nativeOrder())

    fun value(index: Int): Float = when (type) {
      DataType.FLOAT32 -> bytes.getFloat(index * 4)
      DataType.UINT8 -> ((bytes.get(index).toInt() and 0xFF) - zeroPoint) * scale
      DataType.INT8 -> (bytes.get(index).toInt() - zeroPoint) * scale
      else -> 0f
    }
  }

  private val executor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "t3camera-ai-$modelId").apply { priority = Thread.NORM_PRIORITY - 1 }
  }
  private val busy = AtomicBoolean(false)
  private val closed = AtomicBoolean(false)

  private var environment: Environment? = null
  private var model: CompiledModel? = null
  private var inputBuffers: List<TensorBuffer> = emptyList()
  private var outputBuffers: List<TensorBuffer> = emptyList()
  private lateinit var input: Port
  private lateinit var outputs: List<Port>
  private var lastObservationMs = 0L

  /** Where the model really runs; null until it is loaded. */
  @Volatile var processor: CameraAiProcessor? = null
    private set
  /** Why [wanted] did not take the model. */
  @Volatile var refusal: String? = null
    private set
  @Volatile var luma = 0.5f
    private set
  @Volatile var faces = 0
    private set
  @Volatile var latencyMs = 0L
    private set

  val inputHeight: Int get() = input.shape[1]
  val inputWidth: Int get() = input.shape[2]

  private val loading by lazy {
    executor.submit {
      val file = CameraAiModels.primaryFile(context, modelId) ?: error("The $modelId model is not on the phone.")
      Interpreter(file, Interpreter.Options().apply { useXNNPACK = false }).use { header ->
        input = Port(header.getInputTensor(0))
        outputs = List(header.outputTensorCount) { Port(header.getOutputTensor(it)) }
      }
      val libraries = context.applicationInfo.nativeLibraryDir
      environment = Environment.create(
        context,
        mapOf(
          Environment.Option.DispatchLibraryDir to libraries,
          Environment.Option.CompilerPluginLibraryDir to libraries,
        ),
      )
      for (candidate in listOf(wanted) + (CameraAiProcessor.entries - wanted)) {
        if (closed.get()) break
        val failure = runCatching { start(file, candidate) }.exceptionOrNull() ?: break
        Log.w(TAG, "$modelId does not run on ${candidate.wire}", failure)
        releaseModel()
        if (candidate == wanted) refusal = failure.message ?: failure.toString()
      }
      checkNotNull(processor) { refusal ?: "The $modelId model did not start." }
      Log.i(TAG, "$modelId runs on ${processor?.wire}")
    }
  }

  /**
   * Blocks until the model runs on [wanted], or on another processor when that one does not take it.
   * It loads once, however many callers wait for it.
   */
  fun load() {
    try {
      loading.get(LOAD_LIMIT_SECONDS, TimeUnit.SECONDS)
    } catch (error: ExecutionException) {
      throw error.cause ?: error
    } catch (_: TimeoutException) {
      error("The $modelId model did not load in $LOAD_LIMIT_SECONDS seconds.")
    }
    check(!closed.get()) { "The $modelId model was stopped while it was starting." }
  }

  private fun start(file: File, candidate: CameraAiProcessor) {
    val created = CompiledModel.create(
      file.absolutePath,
      CompiledModel.Options(candidate.accelerator),
      checkNotNull(environment),
    )
    model = created
    // LiteRT quietly runs on the CPU what the chosen processor does not take.
    check(candidate == CameraAiProcessor.CPU || created.isNonCpuFullyAccelerated()) {
      "The ${candidate.wire.uppercase()} does not take the $modelId model."
    }
    inputBuffers = created.createInputBuffers()
    outputBuffers = created.createOutputBuffers()
    infer()
    processor = candidate
  }

  private fun infer() {
    input.bytes.rewind()
    inputBuffers[0].write(input.bytes)
    checkNotNull(model).run(inputBuffers, outputBuffers)
    for ((buffer, output) in outputBuffers.zip(outputs)) {
      output.bytes.clear()
      buffer.read(output.bytes)
    }
  }

  /** Takes an upright top-down RGBA frame, or drops it while the last one is still being looked at. */
  fun submitFrame(rgba: ByteArray, width: Int, height: Int) {
    if (processor == null || closed.get() || !busy.compareAndSet(false, true)) return
    val task = Runnable {
      try {
        val startMs = SystemClock.elapsedRealtime()
        fillInput(rgba, width, height)
        infer()
        latencyMs = SystemClock.elapsedRealtime() - startMs
        when (modelId) {
          "face" -> {
            faces = countFaces()
            observe("faces=$faces")
          }
          "selfie" -> {
            emitMask(isDepth = false)
            observe("person")
          }
          else -> {
            emitMask(isDepth = true)
            observe("depth")
          }
        }
      } catch (error: Throwable) {
        Log.w(TAG, "Vision pass failed for $modelId", error)
      } finally {
        busy.set(false)
      }
    }
    // The GL thread may still hold a model that was closed a moment ago.
    runCatching { executor.execute(task) }.onFailure { busy.set(false) }
  }

  private fun fillInput(rgba: ByteArray, sourceWidth: Int, sourceHeight: Int) {
    val target = input.bytes
    target.clear()
    var lumaSum = 0.0
    var samples = 0
    for (y in 0 until inputHeight) {
      val row = (y * sourceHeight) / inputHeight * sourceWidth
      for (x in 0 until inputWidth) {
        val index = (row + (x * sourceWidth) / inputWidth) * 4
        val r = rgba[index].toInt() and 0xFF
        val g = rgba[index + 1].toInt() and 0xFF
        val b = rgba[index + 2].toInt() and 0xFF
        if ((x and 3) == 0 && (y and 3) == 0) {
          lumaSum += (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
          samples++
        }
        putChannel(r)
        putChannel(g)
        putChannel(b)
      }
    }
    if (samples > 0) luma = (lumaSum / samples).toFloat()
  }

  private fun putChannel(value: Int) {
    when (input.type) {
      DataType.UINT8 -> input.bytes.put(value.toByte())
      DataType.INT8 -> input.bytes.put(
        (value / 255f / input.scale + input.zeroPoint).toInt().coerceIn(-128, 127).toByte(),
      )
      else -> input.bytes.putFloat(value / 255f)
    }
  }

  private fun emitMask(isDepth: Boolean) {
    val output = outputs[0]
    val height = output.shape[1]
    val width = output.shape[2]
    val count = width * height
    val channels = output.count / count
    // The renderer reads the last mask from its own thread, so it is never written over.
    val out = ByteArray(count)
    if (isDepth) {
      var low = Float.POSITIVE_INFINITY
      var high = Float.NEGATIVE_INFINITY
      for (i in 0 until count) {
        val value = output.value(i * channels)
        if (value.isFinite()) {
          low = min(low, value)
          high = max(high, value)
        }
      }
      val span = max(1e-4f, high - low)
      for (i in 0 until count) {
        val value = output.value(i * channels)
        val share = if (value.isFinite()) ((value - low) / span).coerceIn(0f, 1f) else 0f
        // V2 answers how near a point is, V3 how far.
        val near = if (modelId == "depth_v3") 1f - share else share
        out[i] = (near * 255f).toInt().toByte()
      }
    } else {
      for (i in 0 until count) {
        val raw = output.value(i * channels + if (channels >= 2) 1 else 0)
        val person = if (raw in 0f..1f) raw else 1f / (1f + exp(-raw))
        out[i] = (person * 255f).toInt().coerceIn(0, 255).toByte()
      }
    }
    onMask(out, width, height)
  }

  private class Face(val score: Float, val x: Float, val y: Float, val size: Float)

  /**
   * BlazeFace answers for two anchors in each cell of a 16x16 grid, then for six in each cell of an
   * 8x8 grid. One face lights up several of them, so only the best of those that overlap counts.
   */
  private fun countFaces(): Int {
    val found = mutableListOf<Face>()
    for ((boxes, scores, grid) in listOf(Triple(outputs[0], outputs[2], 16), Triple(outputs[1], outputs[3], 8))) {
      val anchors = scores.count / (grid * grid)
      for (i in 0 until scores.count) {
        val score = scores.value(i)
        if (score < FACE_LOGIT) continue
        val cell = i / anchors
        found += Face(
          score,
          x = (cell % grid + 0.5f) / grid + boxes.value(i * 16) / inputWidth,
          y = (cell / grid + 0.5f) / grid + boxes.value(i * 16 + 1) / inputHeight,
          size = boxes.value(i * 16 + 2) / inputWidth,
        )
      }
    }
    val kept = mutableListOf<Face>()
    for (face in found.sortedByDescending { it.score }) {
      if (kept.none { abs(it.x - face.x) < it.size / 2 && abs(it.y - face.y) < it.size / 2 }) kept += face
    }
    return kept.size
  }

  private fun observe(what: String) {
    val now = SystemClock.elapsedRealtime()
    if (now - lastObservationMs < 650L) return
    lastObservationMs = now
    val lowLight = luma < 0.19f
    onObservation(
      buildMap {
        put("source", modelId)
        put("backend", processor?.wire?.uppercase())
        put("text", "${if (lowLight) "Low light detected · " else ""}$what · ${latencyMs}ms")
        put("latencyMs", latencyMs.toDouble())
        put("luma", luma.toDouble())
        if (modelId == "face") put("faces", faces)
        put("lowLight", lowLight)
        put("timestampMs", System.currentTimeMillis().toDouble())
      },
    )
  }

  private fun releaseModel() {
    (inputBuffers + outputBuffers).forEach { runCatching { it.close() } }
    inputBuffers = emptyList()
    outputBuffers = emptyList()
    runCatching { model?.close() }
    model = null
  }

  /** Returns at once; the model goes when the work it is in the middle of ends. */
  override fun close() {
    if (closed.getAndSet(true)) return
    executor.execute {
      processor = null
      releaseModel()
      runCatching { environment?.close() }
      environment = null
    }
    executor.shutdown()
  }

  companion object {
    /**
     * Runs Real-ESRGAN x4v3 on a still bitmap via LiteRT Interpreter (or NPU CompiledModel)
     * and returns the upscaled bitmap. Caps input side to keep RAM/latency safe on mobile.
     */
    fun upscaleStill(context: Context, source: Bitmap): Bitmap {
      val file = CameraAiModels.primaryFile(context, "esrgan")
        ?: error("Download Real-ESRGAN x4v3 first.")
      val opts = Interpreter.Options().apply {
        numThreads = 4
        useXNNPACK = true
      }
      Interpreter(file, opts).use { interp ->
        val inTensor = interp.getInputTensor(0)
        val inShape = inTensor.shape()
        val inH = inShape.getOrNull(1)?.takeIf { it > 0 } ?: 128
        val inW = inShape.getOrNull(2)?.takeIf { it > 0 } ?: 128
        val inType = inTensor.dataType()
        val inScale = inTensor.quantizationParams().scale.let { if (it == 0f) 1f else it }
        val inZp = inTensor.quantizationParams().zeroPoint
        val scaled = Bitmap.createScaledBitmap(source, inW, inH, true)
        val pixels = IntArray(inW * inH)
        scaled.getPixels(pixels, 0, inW, 0, 0, inW, inH)
        if (scaled !== source) scaled.recycle()

        val inBuf = ByteBuffer.allocateDirect(inW * inH * 3 * inType.byteSize())
          .order(ByteOrder.nativeOrder())
        val invScale = 1f / inScale
        for (px in pixels) {
          val r = Color.red(px)
          val g = Color.green(px)
          val b = Color.blue(px)
          when (inType) {
            DataType.UINT8 -> {
              inBuf.put(r.toByte())
              inBuf.put(g.toByte())
              inBuf.put(b.toByte())
            }
            DataType.INT8 -> {
              inBuf.put(((r / 255f) * invScale + inZp).toInt().coerceIn(-128, 127).toByte())
              inBuf.put(((g / 255f) * invScale + inZp).toInt().coerceIn(-128, 127).toByte())
              inBuf.put(((b / 255f) * invScale + inZp).toInt().coerceIn(-128, 127).toByte())
            }
            else -> {
              inBuf.putFloat(r / 255f)
              inBuf.putFloat(g / 255f)
              inBuf.putFloat(b / 255f)
            }
          }
        }
        inBuf.rewind()

        val outTensor = interp.getOutputTensor(0)
        val outShape = outTensor.shape()
        val outH = outShape.getOrNull(1)?.coerceAtLeast(1) ?: (inH * 4)
        val outW = outShape.getOrNull(2)?.coerceAtLeast(1) ?: (inW * 4)
        val outType = outTensor.dataType()
        val outScale = outTensor.quantizationParams().scale.let { if (it == 0f) 1f else it }
        val outZp = outTensor.quantizationParams().zeroPoint
        val outBuf = ByteBuffer.allocateDirect(outW * outH * 3 * outType.byteSize())
          .order(ByteOrder.nativeOrder())

        interp.run(inBuf, outBuf)
        outBuf.rewind()

        val outPixels = IntArray(outW * outH)
        for (i in outPixels.indices) {
          val base = i * 3
          val r = decodeChannel(outBuf, base, outType, outScale, outZp)
          val g = decodeChannel(outBuf, base + 1, outType, outScale, outZp)
          val b = decodeChannel(outBuf, base + 2, outType, outScale, outZp)
          outPixels[i] = Color.rgb(r, g, b)
        }
        return Bitmap.createBitmap(outPixels, outW, outH, Bitmap.Config.ARGB_8888)
      }
    }

    private fun decodeChannel(
      buf: ByteBuffer,
      idx: Int,
      type: DataType,
      scale: Float,
      zp: Int,
    ): Int {
      val v = when (type) {
        DataType.FLOAT32 -> buf.getFloat(idx * 4)
        DataType.UINT8 -> ((buf.get(idx).toInt() and 0xFF) - zp) * scale
        DataType.INT8 -> (buf.get(idx).toInt() - zp) * scale
        else -> 0f
      }
      return (v.coerceIn(0f, 1f) * 255f).toInt().coerceIn(0, 255)
    }
  }
}
