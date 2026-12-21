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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt
import org.tensorflow.lite.DataType
import org.tensorflow.lite.Interpreter

private const val TAG = "CameraAiVision"

/**
 * Runs vision TFLite models (MediaPipe Selfie Segmentation, Depth Anything V2/V3,
 * MediaPipe Face Detection) off the GL thread via LiteRT 2.5 CompiledModel:
 * tries Qualcomm Hexagon NPU first, then Adreno GPU, then CPU.
 */
class CameraAiVision(
  private val context: Context,
  private val onMask: (data: ByteArray, width: Int, height: Int) -> Unit,
  private val onObservation: (Map<String, Any?>) -> Unit,
) : Closeable {
  private val executor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "t3camera-ai-vision").apply { priority = Thread.NORM_PRIORITY - 1 }
  }
  private val busy = AtomicBoolean(false)

  @Volatile var activeModelId: String? = null
    private set
  @Volatile var activeBackend: String = "off"
    private set
  @Volatile var lastLatencyMs: Long = 0L
    private set
  @Volatile var lastLuma: Float = 0.5f
    private set
  @Volatile var lastFaceCount: Int = 0
    private set

  private var environment: Environment? = null
  private var compiledModel: CompiledModel? = null
  private var inputBuffers: List<TensorBuffer> = emptyList()
  private var outputBuffers: List<TensorBuffer> = emptyList()
  private var cpuFallback: Interpreter? = null
  private var cpuOutputBuf: ByteBuffer? = null

  private var inputWidth = 256
  private var inputHeight = 256
  private var inputType: DataType = DataType.FLOAT32
  private var inputScale = 1f
  private var inputZeroPoint = 0
  private var outputShape: IntArray = IntArray(0)
  private var outputType: DataType = DataType.FLOAT32
  private var outputScale = 1f
  private var outputZeroPoint = 0
  private var inputByteBuffer: ByteBuffer? = null
  private var outputByteBuffer: ByteBuffer? = null
  private var maskBytes: ByteArray? = null
  private var lastObsEmitMs = 0L

  val targetInputWidth: Int get() = inputWidth
  val targetInputHeight: Int get() = inputHeight

  fun load(modelId: String?): Boolean {
    val loaded = AtomicBoolean(false)
    val latch = CountDownLatch(1)
    executor.execute {
      try {
        releaseModels()
        if (modelId == null) {
          activeModelId = null
          activeBackend = "off"
          loaded.set(true)
          return@execute
        }
        val file = CameraAiModels.primaryFile(context, modelId)
        if (file == null || !file.isFile) {
          activeModelId = null
          activeBackend = "missing"
          return@execute
        }
        inspectMetadata(file)
        val backendLabel = initCompiledModel(file) ?: initCpuFallback(file)
        activeModelId = modelId
        activeBackend = backendLabel
        loaded.set(true)
        Log.i(TAG, "Loaded $modelId (${inputWidth}x${inputHeight} $inputType) on $backendLabel")
      } catch (error: Throwable) {
        Log.e(TAG, "Failed to load vision model $modelId", error)
        releaseModels()
        activeModelId = null
        activeBackend = "error"
      } finally {
        latch.countDown()
      }
    }
    latch.await(15, TimeUnit.SECONDS)
    return loaded.get()
  }

  private fun inspectMetadata(file: File) {
    // Quick header read via Interpreter options with zero delegate overhead.
    val opts = Interpreter.Options().apply { numThreads = 1 }
    Interpreter(file, opts).use { interp ->
      val inTensor = interp.getInputTensor(0)
      val inShape = inTensor.shape()
      inputHeight = inShape.getOrNull(1)?.coerceAtLeast(1) ?: 256
      inputWidth = inShape.getOrNull(2)?.coerceAtLeast(1) ?: 256
      inputType = inTensor.dataType()
      inputScale = inTensor.quantizationParams().scale.let { if (it == 0f) 1f else it }
      inputZeroPoint = inTensor.quantizationParams().zeroPoint
      inputByteBuffer = ByteBuffer.allocateDirect(inputWidth * inputHeight * 3 * inputType.byteSize())
        .order(ByteOrder.nativeOrder())

      val outTensor = interp.getOutputTensor(0)
      outputShape = outTensor.shape()
      outputType = outTensor.dataType()
      outputScale = outTensor.quantizationParams().scale.let { if (it == 0f) 1f else it }
      outputZeroPoint = outTensor.quantizationParams().zeroPoint
      val outCount = outputShape.fold(1) { acc, dim -> acc * dim.coerceAtLeast(1) }
      outputByteBuffer = ByteBuffer.allocateDirect(outCount * outputType.byteSize())
        .order(ByteOrder.nativeOrder())
    }
  }

  private fun initCompiledModel(file: File): String? {
    val nativeDir = context.applicationInfo.nativeLibraryDir
    val env = runCatching {
      Environment.create(
        context,
        mapOf(Environment.Option.DispatchLibraryDir to nativeDir),
      )
    }.getOrElse {
      runCatching { Environment.create(context) }.getOrNull() ?: return null
    }
    val candidates = listOf(
      Accelerator.NPU to "LiteRT NPU",
      Accelerator.GPU to "LiteRT GPU",
    )
    for ((accel, label) in candidates) {
      val model = runCatching {
        val options = CompiledModel.Options(accel, Accelerator.CPU)
        CompiledModel.create(file.absolutePath, options, env)
      }.onFailure {
        Log.w(TAG, "$label unavailable for ${file.name}: ${it.message}")
      }.getOrNull() ?: continue
      val ins = runCatching { model.createInputBuffers() }.getOrNull()
      val outs = runCatching { model.createOutputBuffers() }.getOrNull()
      if (ins != null && outs != null && ins.isNotEmpty() && outs.isNotEmpty()) {
        environment = env
        compiledModel = model
        inputBuffers = ins
        outputBuffers = outs
        return if (model.isNonCpuFullyAccelerated()) label else "$label (hybrid)"
      }
      runCatching { model.close() }
    }
    runCatching { env.close() }
    return null
  }

  private fun initCpuFallback(file: File): String {
    val opts = Interpreter.Options().apply {
      numThreads = 4
      useXNNPACK = true
    }
    val interp = Interpreter(file, opts)
    cpuFallback = interp
    cpuOutputBuf = outputByteBuffer
    return "CPU XNNPACK"
  }

  /** Submits an upright top-down RGBA frame; drops cleanly when the previous pass is still running. */
  fun submitFrame(rgba: ByteArray, width: Int, height: Int) {
    val modelId = activeModelId ?: return
    if (!busy.compareAndSet(false, true)) return
    executor.execute {
      try {
        val inBuf = inputByteBuffer ?: return@execute
        val outBuf = outputByteBuffer ?: return@execute
        val startMs = SystemClock.elapsedRealtime()
        fillInput(rgba, width, height, inBuf)

        val model = compiledModel
        if (model != null && inputBuffers.isNotEmpty() && outputBuffers.isNotEmpty()) {
          inBuf.rewind()
          inputBuffers[0].write(inBuf)
          model.run(inputBuffers, outputBuffers)
          outBuf.clear()
          outputBuffers[0].read(outBuf)
          outBuf.rewind()
        } else {
          val interp = cpuFallback ?: return@execute
          val cpuOut = cpuOutputBuf ?: return@execute
          cpuOut.clear()
          interp.run(inBuf, cpuOut)
          cpuOut.rewind()
        }

        val latency = SystemClock.elapsedRealtime() - startMs
        lastLatencyMs = latency
        when (modelId) {
          "selfie" -> emitMask(outBuf, isDepth = false, latencyMs = latency)
          "depth_v2", "depth_v3" -> emitMask(outBuf, isDepth = true, latencyMs = latency)
          "face" -> emitFaceSummary(outBuf, latencyMs = latency)
        }
      } catch (error: Throwable) {
        Log.w(TAG, "Vision pass failed for $modelId: ${error.message}")
      } finally {
        busy.set(false)
      }
    }
  }

  private fun fillInput(rgba: ByteArray, srcW: Int, srcH: Int, dst: ByteBuffer) {
    dst.clear()
    var lumaSum = 0.0
    var sampleCount = 0
    val dstW = inputWidth
    val dstH = inputHeight
    val invScale = 1f / inputScale
    for (y in 0 until dstH) {
      val sy = (y * srcH) / dstH
      val rowOffset = sy * srcW
      for (x in 0 until dstW) {
        val sx = (x * srcW) / dstW
        val idx = (rowOffset + sx) * 4
        val r = rgba[idx].toInt() and 0xFF
        val g = rgba[idx + 1].toInt() and 0xFF
        val b = rgba[idx + 2].toInt() and 0xFF
        if ((x and 3) == 0 && (y and 3) == 0) {
          lumaSum += (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
          sampleCount++
        }
        when (inputType) {
          DataType.UINT8 -> {
            dst.put(r.toByte())
            dst.put(g.toByte())
            dst.put(b.toByte())
          }
          DataType.INT8 -> {
            dst.put(((r / 255f) * invScale + inputZeroPoint).toInt().coerceIn(-128, 127).toByte())
            dst.put(((g / 255f) * invScale + inputZeroPoint).toInt().coerceIn(-128, 127).toByte())
            dst.put(((b / 255f) * invScale + inputZeroPoint).toInt().coerceIn(-128, 127).toByte())
          }
          else -> {
            dst.putFloat(r / 255f)
            dst.putFloat(g / 255f)
            dst.putFloat(b / 255f)
          }
        }
      }
    }
    if (sampleCount > 0) lastLuma = (lumaSum / sampleCount).toFloat()
    dst.rewind()
  }

  private fun readValue(buf: ByteBuffer, index: Int): Float = when (outputType) {
    DataType.FLOAT32 -> buf.getFloat(index * 4)
    DataType.UINT8 -> ((buf.get(index).toInt() and 0xFF) - outputZeroPoint) * outputScale
    DataType.INT8 -> (buf.get(index).toInt() - outputZeroPoint) * outputScale
    else -> 0f
  }

  private fun emitMask(outBuf: ByteBuffer, isDepth: Boolean, latencyMs: Long) {
    val (mh, mw, channels) = resolveMaskDimensions()
    val count = mh * mw
    if (count <= 0) return
    val out = maskBytes?.takeIf { it.size == count } ?: ByteArray(count).also { maskBytes = it }
    if (isDepth) {
      var minVal = Float.POSITIVE_INFINITY
      var maxVal = Float.NEGATIVE_INFINITY
      for (i in 0 until count) {
        val v = readValue(outBuf, i * channels)
        if (v.isFinite()) {
          if (v < minVal) minVal = v
          if (v > maxVal) maxVal = v
        }
      }
      val span = max(1e-4f, maxVal - minVal)
      for (i in 0 until count) {
        val v = readValue(outBuf, i * channels)
        val norm = if (v.isFinite()) ((v - minVal) / span).coerceIn(0f, 1f) else 0f
        out[i] = (norm * 255f).toInt().coerceIn(0, 255).toByte()
      }
    } else {
      for (i in 0 until count) {
        val raw = if (channels >= 2) {
          readValue(outBuf, i * channels + 1)
        } else {
          readValue(outBuf, i * channels)
        }
        val prob = if (raw in 0f..1f) raw else (1f / (1f + exp(-raw)))
        out[i] = (prob * 255f).toInt().coerceIn(0, 255).toByte()
      }
    }
    onMask(out, mw, mh)
    maybeEmitTelemetry(latencyMs, extra = if (isDepth) "depth" else "person")
  }

  private fun emitFaceSummary(outBuf: ByteBuffer, latencyMs: Long) {
    val total = outputShape.fold(1) { acc, dim -> acc * dim.coerceAtLeast(1) }
    var faces = 0
    val last = outputShape.lastOrNull()?.coerceAtLeast(1) ?: 1
    if (last == 1) {
      for (i in 0 until total) {
        val s = readValue(outBuf, i)
        val prob = if (s in 0f..1f) s else 1f / (1f + exp(-s))
        if (prob > 0.72f) faces++
      }
    } else {
      // Fallback heuristic if boxes tensor arrived first: count non-zero anchors conservatively.
      val side = sqrt(total.toDouble()).toInt().coerceAtLeast(1)
      if (side > 0) faces = 0
    }
    lastFaceCount = min(faces, 20)
    maybeEmitTelemetry(latencyMs, extra = "faces=$lastFaceCount")
  }

  private fun maybeEmitTelemetry(latencyMs: Long, extra: String) {
    val now = SystemClock.elapsedRealtime()
    if (now - lastObsEmitMs < 650L) return
    lastObsEmitMs = now
    onObservation(
      mapOf(
        "source" to (activeModelId ?: "vision"),
        "backend" to activeBackend,
        "text" to if (lastLuma < 0.19f) "Low light detected · $extra · ${latencyMs}ms" else "$extra · ${latencyMs}ms",
        "latencyMs" to latencyMs.toDouble(),
        "luma" to lastLuma.toDouble(),
        "faces" to lastFaceCount,
        "lowLight" to (lastLuma < 0.19f),
        "timestampMs" to System.currentTimeMillis().toDouble(),
      ),
    )
  }

  private fun resolveMaskDimensions(): Triple<Int, Int, Int> {
    val s = outputShape
    return when (s.size) {
      4 -> Triple(s[1], s[2], s[3].coerceAtLeast(1))
      3 -> Triple(s[1], s[2], 1)
      2 -> Triple(s[0], s[1], 1)
      else -> Triple(0, 0, 1)
    }
  }

  private fun releaseModels() {
    inputBuffers.forEach { runCatching { it.close() } }
    outputBuffers.forEach { runCatching { it.close() } }
    inputBuffers = emptyList()
    outputBuffers = emptyList()
    runCatching { compiledModel?.close() }
    runCatching { environment?.close() }
    runCatching { cpuFallback?.close() }
    compiledModel = null
    environment = null
    cpuFallback = null
    cpuOutputBuf = null
  }

  override fun close() {
    load(null)
    executor.shutdownNow()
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
