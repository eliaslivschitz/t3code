package expo.modules.t3camera

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Rect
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
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import org.tensorflow.lite.DataType
import org.tensorflow.lite.Interpreter
import org.tensorflow.lite.Tensor

private const val TAG = "CameraAiVision"

/** The first start on the NPU compiles the model on the phone: 11 s for Depth Anything on an S24. */
private const val LOAD_LIMIT_SECONDS = 90L

/** What the tiles of an enlarged picture share with their neighbours, so their seams do not show. */
private const val TILE_OVERLAP = 8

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

/**
 * Runs one vision model off the GL thread: MediaPipe Selfie or Face or Depth Anything on the frames
 * it is given, or Real-ESRGAN on a still.
 */
class CameraAiVision(
  private val context: Context,
  val modelId: String,
  val wanted: CameraAiProcessor,
  private val onMask: (data: ByteArray, width: Int, height: Int, rotation: Int) -> Unit = { _, _, _, _ -> },
  private val onFaces: (List<FaceBox>) -> Unit = {},
  private val onObservation: (Map<String, Any?>) -> Unit = {},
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

  /**
   * Takes an upright top-down RGBA frame, or drops it while the last one is still being looked at.
   * The [rotation] it was drawn with goes back out with its mask.
   */
  fun submitFrame(rgba: ByteArray, width: Int, height: Int, rotation: Int) {
    if (processor == null || closed.get() || !busy.compareAndSet(false, true)) return
    val task = Runnable {
      try {
        val startMs = SystemClock.elapsedRealtime()
        fillInput(rgba, width, height)
        infer()
        latencyMs = SystemClock.elapsedRealtime() - startMs
        when (modelId) {
          "face" -> {
            val found = findFaces()
            faces = found.size
            onFaces(found)
            observe("faces=$faces")
          }
          "selfie" -> {
            emitMask(isDepth = false, rotation)
            observe("person")
          }
          else -> {
            emitMask(isDepth = true, rotation)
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

  private fun emitMask(isDepth: Boolean, rotation: Int) {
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
    onMask(out, width, height, rotation)
  }

  /**
   * BlazeFace answers for two anchors in each cell of a 16x16 grid, then for six in each cell of an
   * 8x8 grid. One face lights up several of them, so only the best of those that overlap counts.
   */
  private fun findFaces(): List<FaceBox> {
    val now = SystemClock.elapsedRealtime()
    val found = mutableListOf<Pair<Float, FaceBox>>()
    for ((boxes, scores, grid) in listOf(Triple(outputs[0], outputs[2], 16), Triple(outputs[1], outputs[3], 8))) {
      val anchors = scores.count / (grid * grid)
      for (i in 0 until scores.count) {
        val score = scores.value(i)
        if (score < FACE_LOGIT) continue
        val cell = i / anchors
        // Also passes over what is not a number.
        if (!(boxes.value(i * 16 + 2) > 0f && boxes.value(i * 16 + 3) > 0f)) continue
        found += score to FaceBox(
          x = (cell % grid + 0.5f) / grid + boxes.value(i * 16) / inputWidth,
          y = (cell / grid + 0.5f) / grid + boxes.value(i * 16 + 1) / inputHeight,
          width = boxes.value(i * 16 + 2) / inputWidth,
          height = boxes.value(i * 16 + 3) / inputHeight,
          seenAtMs = now,
        )
      }
    }
    val kept = mutableListOf<FaceBox>()
    for ((_, face) in found.sortedByDescending { it.first }) {
      if (kept.none { abs(it.x - face.x) < it.width / 2 && abs(it.y - face.y) < it.width / 2 }) kept += face
    }
    return kept
  }

  /** Enlarges a still with an upscaling model, tile by tile. [close] ends it. */
  fun upscale(source: Bitmap, onTile: (done: Int, total: Int) -> Unit): Bitmap {
    load()
    try {
      return executor.submit(Callable { upscaleTiles(source, onTile) }).get()
    } catch (error: ExecutionException) {
      throw error.cause ?: error
    }
  }

  private fun upscaleTiles(source: Bitmap, onTile: (done: Int, total: Int) -> Unit): Bitmap {
    val output = outputs[0]
    val scale = output.shape[1] / inputHeight
    check(source.width >= inputWidth && source.height >= inputHeight) { "The picture is too small to enlarge." }
    val cores = (0 until source.height step inputHeight - 2 * TILE_OVERLAP).flatMap { top ->
      (0 until source.width step inputWidth - 2 * TILE_OVERLAP).map { left ->
        Rect(
          left,
          top,
          min(left + inputWidth - 2 * TILE_OVERLAP, source.width),
          min(top + inputHeight - 2 * TILE_OVERLAP, source.height),
        )
      }
    }
    val result = Bitmap.createBitmap(source.width * scale, source.height * scale, Bitmap.Config.ARGB_8888)
    val tile = IntArray(inputWidth * inputHeight)
    val enlarged = IntArray(tile.size * scale * scale)
    for ((index, core) in cores.withIndex()) {
      check(!closed.get()) { "The upscale was stopped." }
      val left = (core.left - TILE_OVERLAP).coerceIn(0, source.width - inputWidth)
      val top = (core.top - TILE_OVERLAP).coerceIn(0, source.height - inputHeight)
      source.getPixels(tile, 0, inputWidth, left, top, inputWidth, inputHeight)
      input.bytes.clear()
      for (pixel in tile) {
        putChannel(Color.red(pixel))
        putChannel(Color.green(pixel))
        putChannel(Color.blue(pixel))
      }
      infer()
      val width = core.width() * scale
      val height = core.height() * scale
      for (y in 0 until height) {
        var at = (((core.top - top) * scale + y) * inputWidth * scale + (core.left - left) * scale) * 3
        for (x in 0 until width) {
          enlarged[y * width + x] = Color.rgb(level(output, at), level(output, at + 1), level(output, at + 2))
          at += 3
        }
      }
      result.setPixels(enlarged, 0, width, core.left * scale, core.top * scale, width, height)
      onTile(index + 1, cores.size)
    }
    return result
  }

  private fun level(output: Port, index: Int): Int = (output.value(index).coerceIn(0f, 1f) * 255f).roundToInt()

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
}
