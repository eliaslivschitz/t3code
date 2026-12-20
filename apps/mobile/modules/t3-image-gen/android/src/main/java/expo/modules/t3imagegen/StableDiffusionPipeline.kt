package expo.modules.t3imagegen

import android.graphics.Bitmap
import android.graphics.Color
import android.util.Log
import expo.modules.t3imagegen.scheduler.DdimScheduler
import expo.modules.t3imagegen.scheduler.DpmSolverMultistep
import expo.modules.t3imagegen.scheduler.EulerDiscreteSolver
import expo.modules.t3imagegen.tokenizer.ClipTokenizer
import java.io.Closeable
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

private const val TAG = "SDPipeline"
private const val LATENT_CHANNELS_DEFAULT = 4
private const val LATENT_HW_DEFAULT = 64
private const val IMAGE_HW_DEFAULT = 512
private const val MAX_TOKENS_DEFAULT = 77
private const val EMBED_DIM_DEFAULT = 768
private const val CFG_SCALE_DEFAULT = 7.5f

object SdSchema {
    const val MAX_SCHEDULER_TIMESTEP = 951f
}

class StableDiffusionPipeline(
    private val runtime: QnnRuntime,
    textEncoderPath: File,
    unetPath: File,
    vaePath: File,
    vocabFile: File,
    mergesFile: File,
) : Closeable {

    private val latentChannels: Int
    private val latentHw: Int
    private val latentNhwc: Boolean
    private val imageHw: Int
    private val imageChannels: Int
    private val imageNhwc: Boolean
    private val maxTokens: Int
    private val embedDim: Int

    private val tokenizer = ClipTokenizer(vocabFile = vocabFile, mergesFile = mergesFile)
    private val textEncoder = runtime.loadModel(textEncoderPath.absolutePath)
    private val unet = runtime.loadModel(unetPath.absolutePath)
    private val vaeDecoder = runtime.loadModel(vaePath.absolutePath)

    private val textEncoderInTokensIdx = tensorInputIndex(textEncoder, "tokens", "input_ids")
    private val textEncoderOutEmbedIdx = tensorOutputIndex(
        textEncoder,
        "text_embedding",
        "last_hidden_state",
        "encoder_hidden_states",
    )

    private val unetTimestepIdx = tensorInputIndex(unet, "timestep")
    private val unetLatentIdx = tensorInputIndex(unet, "latent", "sample")
    private val unetTextEmbIdx = tensorInputIndex(
        unet,
        "text_emb",
        "encoder_hidden_states",
        "text_embedding",
    )
    private val unetOutIdx = tensorOutputIndex(
        unet,
        "output_latent",
        "out_sample",
        "noise_pred",
    )
    private val vaeLatentIdx = tensorInputIndex(vaeDecoder, "latent", "sample")
    private val vaeImageIdx = tensorOutputIndex(vaeDecoder, "image", "sample")

    init {
        val latentSpec = unet.inputs[unetLatentIdx]
        val latentLayout = inferLatentLayout(latentSpec.shape)
        latentChannels = latentLayout.channels
        latentHw = latentLayout.hw
        latentNhwc = latentLayout.nhwc

        val vaeOutSpec = vaeDecoder.outputs[vaeImageIdx]
        val imageLayout = inferImageLayout(vaeOutSpec.shape)
        imageHw = imageLayout.hw
        imageChannels = imageLayout.channels
        imageNhwc = imageLayout.nhwc

        val tokSpec = textEncoder.inputs[textEncoderInTokensIdx]
        maxTokens = inferMaxTokens(tokSpec.shape)

        val embedSpec = textEncoder.outputs[textEncoderOutEmbedIdx]
        embedDim = inferEmbedDim(embedSpec.shape)

        val tSpec = unet.inputs[unetTimestepIdx]
        if (tSpec.isQuantized) {
            val qMax = tSpec.scale * (0xFFFF + tSpec.offset)
            if (qMax < SdSchema.MAX_SCHEDULER_TIMESTEP) {
                Log.w(
                    TAG,
                    "UNet timestep quant range tops out at $qMax — below scheduler max " +
                        SdSchema.MAX_SCHEDULER_TIMESTEP,
                )
            }
        }
    }

    enum class Sampler { DDIM, EULER, DPMPP_2M }

    private interface Sched {
        val steps: Int
        fun timestep(i: Int): Float
        fun initialLatents(numel: Int, seed: Long): FloatArray
        fun scaleModelInput(latents: FloatArray, i: Int): FloatArray
        fun step(i: Int, latents: FloatArray, eps: FloatArray): FloatArray
    }

    private fun makeSched(sampler: Sampler, numSteps: Int): Sched = when (sampler) {
        Sampler.DDIM -> object : Sched {
            private val s = DdimScheduler(numInferenceSteps = numSteps)
            override val steps = numSteps
            override fun timestep(i: Int) = s.timesteps[i].toFloat()
            override fun initialLatents(numel: Int, seed: Long) = s.initialLatents(numel, seed)
            override fun scaleModelInput(latents: FloatArray, i: Int) = s.scaleModelInput(latents, i)
            override fun step(i: Int, latents: FloatArray, eps: FloatArray) = s.step(i, latents, eps)
        }
        Sampler.EULER -> object : Sched {
            private val s = EulerDiscreteSolver(numInferenceSteps = numSteps)
            override val steps = numSteps
            override fun timestep(i: Int) = s.timesteps[i]
            override fun initialLatents(numel: Int, seed: Long) = s.initialLatents(numel, seed)
            override fun scaleModelInput(latents: FloatArray, i: Int) = s.scaleModelInput(latents, i)
            override fun step(i: Int, latents: FloatArray, eps: FloatArray) = s.step(i, latents, eps)
        }
        Sampler.DPMPP_2M -> object : Sched {
            private val s = DpmSolverMultistep(numInferenceSteps = numSteps)
            override val steps = numSteps
            override fun timestep(i: Int) = s.timesteps[i].toFloat()
            override fun initialLatents(numel: Int, seed: Long) =
                s.initialLatents(intArrayOf(numel), seed)
            override fun scaleModelInput(latents: FloatArray, i: Int) = latents
            override fun step(i: Int, latents: FloatArray, eps: FloatArray) = s.step(i, latents, eps)
        }
    }

    data class StepTiming(val step: Int, val totalSteps: Int, val unetUs: Long)

    data class Result(
        val bitmap: Bitmap,
        val textEncoderUs: Long,
        val unetTotalUs: Long,
        val vaeUs: Long,
        val wallUs: Long,
        val perStep: List<StepTiming>,
    )

    fun generate(
        prompt: String,
        negativePrompt: String = "",
        numSteps: Int = 20,
        cfgScale: Float = CFG_SCALE_DEFAULT,
        seed: Long = -1,
        sampler: Sampler = Sampler.DDIM,
        onProgress: ((StepTiming) -> Unit)? = null,
    ): Result {
        val resolvedSeed = if (seed < 0) System.nanoTime() else seed
        val wallStart = System.nanoTime()

        val condEmbed = runTextEncoder(prompt)
        val uncondEmbed = runTextEncoder(negativePrompt)
        val textEncoderUs = (System.nanoTime() - wallStart) / 1000L

        val latentNumel = latentChannels * latentHw * latentHw
        val sched = makeSched(sampler, numSteps)
        var latents = sched.initialLatents(latentNumel, resolvedSeed)

        val perStep = ArrayList<StepTiming>(numSteps)
        var unetTotal = 0L
        for (s in 0 until numSteps) {
            val tStart = System.nanoTime()
            val t = sched.timestep(s)
            val unetInput = sched.scaleModelInput(latents, s)
            val condEps = runUnet(unetInput, t, condEmbed)
            val uncondEps = runUnet(unetInput, t, uncondEmbed)
            val guided = FloatArray(condEps.size) { i ->
                uncondEps[i] + cfgScale * (condEps[i] - uncondEps[i])
            }
            latents = sched.step(s, latents, guided)
            val us = (System.nanoTime() - tStart) / 1000L
            unetTotal += us
            val st = StepTiming(s, numSteps, us)
            perStep.add(st)
            onProgress?.invoke(st)
            Log.d(TAG, "step ${s + 1}/$numSteps  unet=${us / 1000}ms")
        }

        val vaeStart = System.nanoTime()
        val pixels = runVae(latents)
        val vaeUs = (System.nanoTime() - vaeStart) / 1000L

        return Result(
            bitmap = pixelsToBitmap(pixels),
            textEncoderUs = textEncoderUs,
            unetTotalUs = unetTotal,
            vaeUs = vaeUs,
            wallUs = (System.nanoTime() - wallStart) / 1000L,
            perStep = perStep,
        )
    }

    private fun runTextEncoder(text: String): FloatArray {
        val ids = tokenizer.encode(text, maxTokens)
        val input = ByteBuffer.allocateDirect(maxTokens * 4).order(ByteOrder.nativeOrder())
        for (id in ids) input.putInt(id)
        input.rewind()

        val outputs = textEncoder.allocOutputs()
        val inputBufs = Array(textEncoder.inputs.size) { idx ->
            if (idx == textEncoderInTokensIdx) input
            else error("unexpected text_encoder input #${textEncoder.inputs[idx].name}")
        }
        textEncoder.execute(inputBufs, outputs)

        val outSpec = textEncoder.outputs[textEncoderOutEmbedIdx]
        return dequantizeUfixed16(outputs[textEncoderOutEmbedIdx], outSpec.scale, outSpec.offset, outSpec.numel)
    }

    private fun runUnet(latentsChw: FloatArray, timestep: Float, textEmbed: FloatArray): FloatArray {
        val tSpec = unet.inputs[unetTimestepIdx]
        val lSpec = unet.inputs[unetLatentIdx]
        val eSpec = unet.inputs[unetTextEmbIdx]
        val oSpec = unet.outputs[unetOutIdx]

        val tBuf = ByteBuffer.allocateDirect(2).order(ByteOrder.nativeOrder())
        tBuf.putShort(quantizeOneUfixed16(timestep, tSpec.scale, tSpec.offset))
        tBuf.rewind()

        val latentsForModel = if (latentNhwc) {
            chwToNhwc(latentsChw, latentChannels, latentHw, latentHw)
        } else {
            latentsChw
        }
        val lBuf = quantizeUfixed16(latentsForModel, lSpec.scale, lSpec.offset)
        val eBuf = quantizeUfixed16(textEmbed, eSpec.scale, eSpec.offset)

        val inputBufs = Array(unet.inputs.size) { idx ->
            when (idx) {
                unetTimestepIdx -> tBuf
                unetLatentIdx -> lBuf
                unetTextEmbIdx -> eBuf
                else -> error("unexpected UNet input #${unet.inputs[idx].name}")
            }
        }

        val outputs = unet.allocOutputs()
        unet.execute(inputBufs, outputs)

        val outFlat = dequantizeUfixed16(outputs[unetOutIdx], oSpec.scale, oSpec.offset, oSpec.numel)
        return if (latentNhwc) {
            nhwcToChw(outFlat, latentChannels, latentHw, latentHw)
        } else {
            outFlat
        }
    }

    private fun runVae(latentsChw: FloatArray): FloatArray {
        val inSpec = vaeDecoder.inputs[vaeLatentIdx]
        val outSpec = vaeDecoder.outputs[vaeImageIdx]

        val latentsForModel = if (latentNhwc) {
            chwToNhwc(latentsChw, latentChannels, latentHw, latentHw)
        } else {
            latentsChw
        }
        val latentBuf = quantizeUfixed16(latentsForModel, inSpec.scale, inSpec.offset)
        val inputBufs = Array(vaeDecoder.inputs.size) { idx ->
            if (idx == vaeLatentIdx) latentBuf
            else error("unexpected VAE input #${vaeDecoder.inputs[idx].name}")
        }

        val outputs = vaeDecoder.allocOutputs()
        vaeDecoder.execute(inputBufs, outputs)
        return dequantizeUfixed16(outputs[vaeImageIdx], outSpec.scale, outSpec.offset, outSpec.numel)
    }

    private fun pixelsToBitmap(flat: FloatArray): Bitmap {
        val bmp = Bitmap.createBitmap(imageHw, imageHw, Bitmap.Config.ARGB_8888)
        val intPixels = IntArray(imageHw * imageHw)
        var pi = 0
        if (imageNhwc) {
            for (y in 0 until imageHw) {
                for (x in 0 until imageHw) {
                    val base = (y * imageHw + x) * imageChannels
                    val r = clamp01(flat[base])
                    val g = clamp01(flat[base + 1])
                    val b = clamp01(flat[base + 2])
                    intPixels[pi++] = argb(r, g, b)
                }
            }
        } else {
            val plane = imageHw * imageHw
            for (y in 0 until imageHw) {
                for (x in 0 until imageHw) {
                    val px = y * imageHw + x
                    val r = clamp01(flat[px])
                    val g = clamp01(flat[plane + px])
                    val b = clamp01(flat[2 * plane + px])
                    intPixels[pi++] = argb(r, g, b)
                }
            }
        }
        bmp.setPixels(intPixels, 0, imageHw, 0, 0, imageHw, imageHw)
        return bmp
    }

    private fun argb(r: Float, g: Float, b: Float) = Color.argb(
        255,
        (r * 255f).roundToInt(),
        (g * 255f).roundToInt(),
        (b * 255f).roundToInt(),
    )

    private fun clamp01(v: Float): Float = max(0f, min(1f, v))

    override fun close() {
        textEncoder.close()
        unet.close()
        vaeDecoder.close()
    }
}

private data class LatentLayout(val hw: Int, val channels: Int, val nhwc: Boolean)
private data class ImageLayout(val hw: Int, val channels: Int, val nhwc: Boolean)

private fun inferLatentLayout(shape: IntArray): LatentLayout {
    if (shape.size == 4) {
        val cLast = shape[3]
        val cMid = shape[1]
        if (cLast == LATENT_CHANNELS_DEFAULT || (cLast in 1..8 && shape[1] == shape[2])) {
            return LatentLayout(shape[1], cLast, nhwc = true)
        }
        if (cMid == LATENT_CHANNELS_DEFAULT || (cMid in 1..8 && shape[2] == shape[3])) {
            return LatentLayout(shape[2], cMid, nhwc = false)
        }
    }
    return LatentLayout(LATENT_HW_DEFAULT, LATENT_CHANNELS_DEFAULT, nhwc = true)
}

private fun inferImageLayout(shape: IntArray): ImageLayout {
    if (shape.size == 4) {
        if (shape[3] == 3) {
            return ImageLayout(shape[1], 3, nhwc = true)
        }
        if (shape[1] == 3) {
            return ImageLayout(shape[2], 3, nhwc = false)
        }
        val hw = if (shape[1] == shape[2]) shape[1] else sqrt(shape[1].toDouble()).roundToInt()
        return ImageLayout(hw, 3, nhwc = true)
    }
    return ImageLayout(IMAGE_HW_DEFAULT, 3, nhwc = true)
}

private fun inferMaxTokens(shape: IntArray): Int {
    if (shape.size >= 2 && shape[1] > 0) return shape[1]
    if (shape.isNotEmpty() && shape.last() > 0) return shape.last()
    return MAX_TOKENS_DEFAULT
}

private fun inferEmbedDim(shape: IntArray): Int {
    if (shape.isNotEmpty()) return shape.last()
    return EMBED_DIM_DEFAULT
}

private fun tensorInputIndex(model: QnnModel, vararg names: String): Int {
    for (name in names) {
        val idx = model.inputs.indexOfFirst { it.name == name }
        if (idx >= 0) return idx
    }
    error("Input not found among ${names.toList()}; have ${model.inputs.map { it.name }}")
}

private fun tensorOutputIndex(model: QnnModel, vararg names: String): Int {
    for (name in names) {
        val idx = model.outputs.indexOfFirst { it.name == name }
        if (idx >= 0) return idx
    }
    error("Output not found among ${names.toList()}; have ${model.outputs.map { it.name }}")
}

internal fun quantizeUfixed16(src: FloatArray, scale: Float, offset: Int): ByteBuffer {
    val buf = ByteBuffer.allocateDirect(src.size * 2).order(ByteOrder.nativeOrder())
    val invScale = 1f / scale
    for (v in src) {
        val q = (v * invScale).roundToInt() - offset
        buf.putShort(q.coerceIn(0, 0xFFFF).toShort())
    }
    buf.rewind()
    return buf
}

internal fun quantizeOneUfixed16(v: Float, scale: Float, offset: Int): Short {
    val q = (v / scale).roundToInt() - offset
    return q.coerceIn(0, 0xFFFF).toShort()
}

internal fun dequantizeUfixed16(buf: ByteBuffer, scale: Float, offset: Int, count: Int): FloatArray {
    buf.rewind()
    val out = FloatArray(count)
    for (i in 0 until count) {
        val q = buf.short.toInt() and 0xFFFF
        out[i] = scale * (q + offset)
    }
    return out
}

internal fun chwToNhwc(chw: FloatArray, c: Int, h: Int, w: Int): FloatArray {
    val out = FloatArray(chw.size)
    val plane = h * w
    for (ch in 0 until c) {
        for (y in 0 until h) {
            for (x in 0 until w) {
                out[(y * w + x) * c + ch] = chw[ch * plane + y * w + x]
            }
        }
    }
    return out
}

internal fun nhwcToChw(nhwc: FloatArray, c: Int, h: Int, w: Int): FloatArray {
    val out = FloatArray(nhwc.size)
    val plane = h * w
    for (y in 0 until h) {
        for (x in 0 until w) {
            for (ch in 0 until c) {
                out[ch * plane + y * w + x] = nhwc[(y * w + x) * c + ch]
            }
        }
    }
    return out
}