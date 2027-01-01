package com.t3tools.t3code.plus.control.sound

import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtEpDevice
import ai.onnxruntime.OrtException
import ai.onnxruntime.OrtHardwareDevice.OrtHardwareDeviceType
import ai.onnxruntime.OrtProvider
import ai.onnxruntime.OrtSession
import android.content.Context
import android.system.Os
import com.t3tools.t3code.plus.control.BbLog
import java.io.File

/** What this phone can run a model on: always the CPU, and the GPU and NPU when they answer. */
internal class PhoneProcessors(context: Context, root: File) : SoundModels.Processors {
    private val libraries: String = context.applicationInfo.nativeLibraryDir
    private val env = OrtEnvironment.getEnvironment()

    // Found when the last try on the GPU never came back. It is left out once, then tried again.
    private val gpuFell = File(root, SoundModels.TRYING_GPU).delete()
    private val npu: OrtEpDevice? by lazy {
        try {
            findNpu()
        } catch (e: Exception) {
            BbLog.w(TAG, "No NPU", e)
            null
        }
    }
    override val names: List<String> by lazy {
        listOfNotNull(
            "cpu",
            "gpu".takeIf { !gpuFell && OrtProvider.WEBGPU in OrtEnvironment.getAvailableProviders() },
            "npu".takeIf { npu != null },
        )
    }

    override fun use(device: String, options: OrtSession.SessionOptions) {
        if (device == "gpu") options.addWebGPU(emptyMap())
        else options.addExecutionProvider(
            listOf(checkNotNull(npu)),
            mapOf("backend_path" to "$libraries/libQnnHtp.so", "enable_htp_fp16_precision" to "1"),
        )
    }

    /** For a model that runs on the NPU whole or not at all. */
    fun strictNpu() = OrtSession.SessionOptions().apply {
        check("npu" in names) { "אין NPU זמין בטלפון הזה" }
        setIntraOpNumThreads(1)
        addConfigEntry("session.intra_op.allow_spinning", "0")
        use("npu", this)
        addConfigEntry("session.disable_cpu_ep_fallback", "1")
    }

    private fun findNpu(): OrtEpDevice? {
        Os.setenv("ADSP_LIBRARY_PATH", "$libraries;/vendor/lib/rfsa/adsp;/vendor/dsp;/system/lib/rfsa/adsp;/dsp", true)
        // The voice timeline may have registered it already, and a second time is refused.
        val refused = try {
            env.registerExecutionProviderLibrary(QNN, "$libraries/libonnxruntime_providers_qnn.so")
            null
        } catch (e: OrtException) {
            e
        }
        val found = env.epDevices.filter { it.epName == QNN }
        if (found.isEmpty() && refused != null) throw refused
        return found.firstOrNull { it.device.type == OrtHardwareDeviceType.NPU }
    }

    private companion object {
        const val TAG = "SoundStudio"
        const val QNN = "QNNExecutionProvider"
    }
}
