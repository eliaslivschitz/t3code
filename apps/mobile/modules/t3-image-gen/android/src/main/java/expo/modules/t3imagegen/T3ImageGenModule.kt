package expo.modules.t3imagegen

import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class T3ImageGenModule : Module() {

    @Volatile
    private var nativeLoadError: String? = null

    private fun reactContext() = requireNotNull(appContext.reactContext)

    private fun isTargetDevice(): Boolean {
        val soc = (Build.SOC_MODEL ?: "").uppercase()
        val model = (Build.MODEL ?: "").uppercase()
        return "SM8850" in soc || "F971" in model
    }

    private fun ensureTargetDevice() {
        check(isTargetDevice()) {
            "On-device image generation requires Snapdragon 8 Elite Gen 5 (Fold 8)."
        }
    }

    private fun ensureNativeReady() {
        nativeLoadError?.let { detail ->
            error("QNN native library failed to load: $detail")
        }
        try {
            QnnNative.Backend.HTP
        } catch (e: UnsatisfiedLinkError) {
            nativeLoadError = e.message ?: e.toString()
            error("QNN native library failed to load: $nativeLoadError")
        }
    }

    private fun computeSupported(): Boolean = isTargetDevice()

    override fun definition() = ModuleDefinition {
        Name("T3ImageGen")
        Events("onInstallProgress", "onGenerateProgress")

        OnCreate {
            if (!isTargetDevice()) return@OnCreate
            val ctx = reactContext()
            QnnRuntimeLibs.setup(ctx)
            try {
                QnnNative.Backend.HTP
            } catch (e: UnsatisfiedLinkError) {
                nativeLoadError = e.message ?: e.toString()
            }
        }

        Constants {
            mapOf("supported" to computeSupported())
        }

        AsyncFunction("status").Coroutine { ->
            ensureTargetDevice()
            ensureNativeReady()
            val ctx = reactContext()
            val missing = SdModels.missingFiles(ctx)
            mapOf(
                "supported" to computeSupported(),
                "modelsReady" to missing.isEmpty(),
                "socModel" to (Build.SOC_MODEL ?: ""),
                "htpArch" to QnnRuntime.resolveHtpArch(),
                "missingFiles" to missing,
            )
        }

        AsyncFunction("installModels").Coroutine { ->
            ensureTargetDevice()
            val ctx = reactContext()
            withContext(Dispatchers.IO) {
                SdModels.install(ctx) { bytesDone, bytesTotal, phase ->
                    sendEvent(
                        "onInstallProgress",
                        mapOf(
                            "bytesDone" to bytesDone.toDouble(),
                            "bytesTotal" to bytesTotal.toDouble(),
                            "phase" to phase,
                        ),
                    )
                }
            }
        }

        AsyncFunction("generate").Coroutine {
                prompt: String,
                negativePrompt: String,
                steps: Int,
                seed: Long,
            ->
            ensureTargetDevice()
            ensureNativeReady()
            check(SdModels.modelsReady(reactContext())) {
                "SD models are not installed. Call installModels() first."
            }
            withContext(Dispatchers.Default) {
                val ctx = reactContext()
                val nativeDir = QnnRuntimeLibs.runtimeDir(ctx)
                val outDir = File(ctx.cacheDir, "image-gen").apply { mkdirs() }
                val outFile = File(outDir, "sd-${System.currentTimeMillis()}.png")
                val wallStart = System.nanoTime()
                var runtime: QnnRuntime? = null
                var pipeline: StableDiffusionPipeline? = null
                try {
                    runtime = QnnRuntime(
                        backend = QnnNative.Backend.HTP,
                        nativeLibDir = nativeDir,
                    )
                    pipeline = StableDiffusionPipeline(
                        runtime = runtime,
                        textEncoderPath = SdModels.textEncoderFile(ctx),
                        unetPath = SdModels.unetFile(ctx),
                        vaePath = SdModels.vaeDecoderFile(ctx),
                        vocabFile = SdModels.vocabFile(ctx),
                        mergesFile = SdModels.mergesFile(ctx),
                    )
                    val numSteps = steps.coerceIn(1, 50)
                    val result = pipeline.generate(
                        prompt = prompt,
                        negativePrompt = negativePrompt,
                        numSteps = numSteps,
                        seed = seed,
                        onProgress = { st ->
                            sendEvent(
                                "onGenerateProgress",
                                mapOf(
                                    "step" to (st.step + 1),
                                    "totalSteps" to st.totalSteps,
                                ),
                            )
                        },
                    )
                    val width = result.bitmap.width
                    val height = result.bitmap.height
                    writePng(result.bitmap, outFile)
                    result.bitmap.recycle()
                    mapOf(
                        "uri" to Uri.fromFile(outFile).toString(),
                        "width" to width,
                        "height" to height,
                        "wallMs" to ((System.nanoTime() - wallStart) / 1_000_000L),
                    )
                } finally {
                    pipeline?.close()
                    runtime?.close()
                }
            }
        }
    }

    private fun writePng(bitmap: Bitmap, file: File) {
        FileOutputStream(file).use { stream ->
            check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream)) {
                "PNG compression failed"
            }
        }
    }
}