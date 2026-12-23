package expo.modules.t3camera

import android.content.Context
import android.os.SystemClock
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import java.util.zip.ZipInputStream

enum class CameraAiModelKind(val wire: String) {
  VISION_TFLITE("vision_tflite"),
  LIVE_VLM("live_vlm"),
  SIDECAR_CACTUS("sidecar_cactus"),
  AUDIO_QNN("audio_qnn"),
}

data class CameraAiModelSpec(
  val id: String,
  val name: String,
  val category: String,
  val kind: CameraAiModelKind,
  val backend: String,
  val sizeMb: Double,
  val url: String,
  val fileExtension: String,
  val description: String,
  val runnableNow: Boolean = true,
  /** The one file that counts, when the download holds more or an older one may still be there. */
  val fileName: String? = null,
)

/**
 * Verified catalog of on-device camera AI models for the Galaxy Z Fold 8 (Snapdragon 8 Elite Gen 5 / SM8850).
 * Every URL was checked against Qualcomm AI Hub v0.70.0 S3 and Hugging Face directly.
 */
object CameraAiModels {
  val catalog: List<CameraAiModelSpec> = listOf(
    CameraAiModelSpec(
      id = "selfie",
      name = "MediaPipe Selfie Seg",
      category = "Person cutout",
      kind = CameraAiModelKind.VISION_TFLITE,
      backend = "NPU / GPU / CPU",
      sizeMb = 0.1,
      url = "https://qaihub-public-assets.s3.us-west-2.amazonaws.com/qai-hub-models/models/mediapipe_selfie/releases/v0.70.0/mediapipe_selfie-tflite-w8a8.zip",
      fileExtension = "tflite",
      description = "Fast person-from-background mask for portrait blur, B&W pop, and studio backdrop.",
    ),
    CameraAiModelSpec(
      id = "face",
      name = "MediaPipe Face Detect",
      category = "Vision sidecar",
      kind = CameraAiModelKind.VISION_TFLITE,
      backend = "NPU / GPU / CPU",
      sizeMb = 2.5,
      // The w8a8 build of this model sees faces in empty pictures.
      url = "https://qaihub-public-assets.s3.us-west-2.amazonaws.com/qai-hub-models/models/mediapipe_face/releases/v0.70.0/mediapipe_face-tflite-float.zip",
      fileExtension = "tflite",
      fileName = "mediapipe_face-tflite-float/face_detector.tflite",
      description = "Lightweight face presence detector for take metadata sidecars.",
    ),
    CameraAiModelSpec(
      id = "esrgan",
      name = "Real-ESRGAN x4v3",
      category = "Enhancement",
      kind = CameraAiModelKind.VISION_TFLITE,
      backend = "NPU / GPU / CPU",
      sizeMb = 0.8,
      url = "https://qaihub-public-assets.s3.us-west-2.amazonaws.com/qai-hub-models/models/real_esrgan_general_x4v3/releases/v0.70.0/real_esrgan_general_x4v3-tflite-w8a8.zip",
      fileExtension = "tflite",
      runnableNow = true,
      description = "Compact super-resolution model for upscaling captured stills.",
    ),
    CameraAiModelSpec(
      id = "depth_v2",
      name = "Depth Anything V2",
      category = "Cinema depth",
      kind = CameraAiModelKind.VISION_TFLITE,
      backend = "NPU / GPU / CPU",
      sizeMb = 87.6,
      url = "https://qaihub-public-assets.s3.us-west-2.amazonaws.com/qai-hub-models/models/depth_anything_v2/releases/v0.70.0/depth_anything_v2-tflite-float.zip",
      fileExtension = "tflite",
      description = "Sharp monocular depth map for live bokeh, spotlight, and depth heatmap.",
    ),
    CameraAiModelSpec(
      id = "depth_v3",
      name = "Depth Anything V3",
      category = "Cinema depth",
      kind = CameraAiModelKind.VISION_TFLITE,
      backend = "NPU / GPU / CPU",
      sizeMb = 100.8,
      url = "https://qaihub-public-assets.s3.us-west-2.amazonaws.com/qai-hub-models/models/depth_anything_v3/releases/v0.70.0/depth_anything_v3-tflite-float.zip",
      fileExtension = "tflite",
      description = "Next-gen geometry-consistent depth estimation from ByteDance-Seed.",
    ),
    CameraAiModelSpec(
      id = "fastvlm",
      name = "FastVLM 0.5B (SM8850)",
      category = "Live VLM scout",
      kind = CameraAiModelKind.LIVE_VLM,
      backend = "NPU",
      sizeMb = 898.7,
      url = "https://huggingface.co/litert-community/FastVLM-0.5B/resolve/main/FastVLM-0.5B.qualcomm.sm8850.litertlm",
      fileExtension = "litertlm",
      description = "Precompiled specifically for Fold 8 (SM8850) NPU for fast continuous scene captions.",
    ),
    CameraAiModelSpec(
      id = "fastvlm_gpu",
      name = "FastVLM 0.5B (GPU / CPU)",
      category = "Live VLM scout",
      kind = CameraAiModelKind.LIVE_VLM,
      backend = "GPU / CPU",
      sizeMb = 1102.8,
      url = "https://huggingface.co/litert-community/FastVLM-0.5B/resolve/main/FastVLM-0.5B.litertlm",
      fileExtension = "litertlm",
      description = "The same model for the GPU and the CPU, which cannot run the NPU file.",
    ),
    CameraAiModelSpec(
      id = "gemma4",
      name = "Gemma 4 E2B Live",
      category = "Vision + voice",
      kind = CameraAiModelKind.LIVE_VLM,
      backend = "GPU / CPU",
      sizeMb = 2366.9,
      // Not the "-gpu" file: that one is for browsers and does not start on the CPU.
      url = "https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/main/gemma-4-E2B-it.litertlm",
      fileExtension = "litertlm",
      fileName = "gemma-4-E2B-it.litertlm",
      description = "Multimodal model (camera + 16kHz mic audio + text -> Android TTS reply).",
    ),
    CameraAiModelSpec(
      id = "whisper_base",
      name = "Whisper Base (SM8850)",
      category = "Live audio",
      kind = CameraAiModelKind.AUDIO_QNN,
      backend = "QNN ONNX SM8850",
      sizeMb = 172.6,
      url = "https://qaihub-public-assets.s3.us-west-2.amazonaws.com/qai-hub-models/models/whisper_base/releases/v0.70.0/whisper_base-precompiled_qnn_onnx-float-qualcomm_snapdragon_8_elite_gen5_for_galaxy.zip",
      fileExtension = "onnx",
      description = "Precompiled Whisper Base for Fold 8 (runtime hook queued; downloadable now).",
      runnableNow = false,
    ),
    CameraAiModelSpec(
      id = "mirage",
      name = "Mirage (22MB)",
      category = "Vision sidecar",
      kind = CameraAiModelKind.SIDECAR_CACTUS,
      backend = "Cactus 2-bit",
      sizeMb = 20.6,
      url = "https://huggingface.co/Cactus-Compute/mirage/resolve/main/mirage.cact",
      fileExtension = "cact",
      description = "Sub-22MB multi-task vision model (requires Cactus runtime lib; downloadable now).",
      runnableNow = false,
    ),
  )

  private val downloading = ConcurrentHashMap.newKeySet<String>()

  fun spec(id: String): CameraAiModelSpec? = catalog.firstOrNull { it.id == id }

  /** FastVLM comes as one file for the NPU and another for the GPU and the CPU. */
  fun fastVlmId(processor: String): String = if (processor == "npu") "fastvlm" else "fastvlm_gpu"

  fun modelDir(context: Context, id: String): File =
    File(context.filesDir, "camera-ai/$id").apply { mkdirs() }

  fun primaryFile(context: Context, id: String): File? {
    val spec = spec(id) ?: return null
    val dir = File(context.filesDir, "camera-ai/$id")
    if (!dir.isDirectory) return null
    if (spec.fileName != null) return File(dir, spec.fileName).takeIf { it.isFile }
    return dir.walkTopDown()
      .firstOrNull { it.isFile && it.name.endsWith(".${spec.fileExtension}", ignoreCase = true) && !it.name.endsWith(".part") }
  }

  fun isReady(context: Context, id: String): Boolean = primaryFile(context, id) != null

  fun listStatus(context: Context): List<Map<String, Any?>> = catalog.map { spec ->
    val file = primaryFile(context, spec.id)
    mapOf(
      "id" to spec.id,
      "name" to spec.name,
      "category" to spec.category,
      "kind" to spec.kind.wire,
      "backend" to spec.backend,
      "sizeMb" to spec.sizeMb,
      "description" to spec.description,
      "ready" to (file != null),
      "downloading" to downloading.contains(spec.id),
      "runnableNow" to spec.runnableNow,
      "localBytes" to (file?.length() ?: 0L).toDouble(),
    )
  }

  fun delete(context: Context, id: String): Boolean {
    require(spec(id) != null) { "Unknown model: $id" }
    // What was compiled from it for a processor goes too; for FastVLM on the CPU that is another 1 GB.
    primaryFile(context, id)?.let { file ->
      context.cacheDir.listFiles { entry ->
        entry.name == file.nameWithoutExtension || entry.name.startsWith(file.name)
      }?.forEach { it.deleteRecursively() }
    }
    val dir = File(context.filesDir, "camera-ai/$id")
    return !dir.exists() || dir.deleteRecursively()
  }

  fun download(
    context: Context,
    id: String,
    onProgress: (modelId: String, bytesDone: Long, bytesTotal: Long, phase: String) -> Unit,
  ): File {
    val spec = spec(id) ?: error("Unknown AI model: $id")
    primaryFile(context, id)?.let { return it }
    check(downloading.add(id)) { "Model ${spec.name} is already downloading." }
    try {
      // A build of the model that is no longer used makes room for this one.
      delete(context, id)
      val dir = modelDir(context, id)
      val isZip = spec.url.substringBefore('?').endsWith(".zip", ignoreCase = true)
      val target = if (isZip) File(context.cacheDir, "camera-ai-$id.zip") else File(dir, spec.url.substringAfterLast('/').substringBefore('?'))
      downloadFile(spec.id, spec.url, target, onProgress)
      if (isZip) {
        onProgress(id, target.length(), target.length(), "extract")
        unzip(target, dir)
        target.delete()
      }
      val file = primaryFile(context, id)
        ?: error("Downloaded ${spec.name}, but no .${spec.fileExtension} file was found.")
      onProgress(id, file.length(), file.length(), "done")
      return file
    } finally {
      downloading.remove(id)
    }
  }

  private fun downloadFile(
    modelId: String,
    urlString: String,
    dest: File,
    onProgress: (modelId: String, bytesDone: Long, bytesTotal: Long, phase: String) -> Unit,
  ) {
    dest.parentFile?.mkdirs()
    val tmp = File(dest.parentFile, "${dest.name}.part")
    var currentUrl = urlString
    var redirects = 0
    while (true) {
      val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
        connectTimeout = 30_000
        readTimeout = 300_000
        instanceFollowRedirects = false
        requestMethod = "GET"
      }
      try {
        val code = conn.responseCode
        if (code in 300..399) {
          val location = conn.getHeaderField("Location") ?: error("Redirect missing Location header")
          check(++redirects <= 8) { "Too many redirects downloading $modelId" }
          currentUrl = URL(URL(currentUrl), location).toString()
          continue
        }
        check(code in 200..299) { "HTTP $code downloading $modelId" }
        val total = conn.contentLengthLong
        var done = 0L
        var lastEmit = 0L
        onProgress(modelId, 0L, total, "download")
        BufferedInputStream(conn.inputStream).use { input ->
          FileOutputStream(tmp).use { output ->
            val buf = ByteArray(64 * 1024)
            while (true) {
              val read = input.read(buf)
              if (read < 0) break
              output.write(buf, 0, read)
              done += read
              val now = SystemClock.elapsedRealtime()
              if (now - lastEmit >= 120L) {
                lastEmit = now
                onProgress(modelId, done, total, "download")
              }
            }
          }
        }
        if (dest.exists()) dest.delete()
        check(tmp.renameTo(dest)) { "Could not move downloaded file into place." }
        return
      } catch (error: Throwable) {
        tmp.delete()
        throw error
      } finally {
        conn.disconnect()
      }
    }
  }

  private fun unzip(zipFile: File, destDir: File) {
    val root = destDir.canonicalPath + File.separator
    ZipInputStream(BufferedInputStream(zipFile.inputStream())).use { zis ->
      var entry = zis.nextEntry
      while (entry != null) {
        val out = File(destDir, entry.name).canonicalFile
        require(out.path.startsWith(root)) { "Blocked zip path traversal: ${entry.name}" }
        if (entry.isDirectory) {
          out.mkdirs()
        } else {
          out.parentFile?.mkdirs()
          FileOutputStream(out).use { zis.copyTo(it) }
        }
        zis.closeEntry()
        entry = zis.nextEntry
      }
    }
  }
}
