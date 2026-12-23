package expo.modules.t3imagegen

import android.content.Context
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.ZipInputStream

object SdModels {

    private const val QNN_ZIP_URL =
        "https://qaihub-public-assets.s3.us-west-2.amazonaws.com/qai-hub-models/models/" +
            "stable_diffusion_v2_1/releases/v0.70.0/" +
            "stable_diffusion_v2_1-qnn_context_binary-w8a16-qualcomm_snapdragon_8_elite_gen5_for_galaxy.zip"
    private const val VOCAB_URL =
        "https://huggingface.co/sd2-community/stable-diffusion-2-1/resolve/main/tokenizer/vocab.json"
    private const val MERGES_URL =
        "https://huggingface.co/sd2-community/stable-diffusion-2-1/resolve/main/tokenizer/merges.txt"

    private const val CONNECT_MS = 60_000
    private const val READ_MS = 600_000
    private const val PROGRESS_STEP_BYTES = 4_000_000L

    fun sd21Dir(context: Context): File = File(context.filesDir, "sd-models/sd21").apply { mkdirs() }

    fun tokenizerDir(context: Context): File = File(sd21Dir(context), "tokenizer").apply { mkdirs() }

    fun textEncoderFile(context: Context): File = File(sd21Dir(context), "text_encoder.bin")
    fun unetFile(context: Context): File = File(sd21Dir(context), "unet.bin")
    fun vaeDecoderFile(context: Context): File = File(sd21Dir(context), "vae_decoder.bin")
    fun vocabFile(context: Context): File = File(tokenizerDir(context), "vocab.json")
    fun mergesFile(context: Context): File = File(tokenizerDir(context), "merges.txt")

    fun missingFiles(context: Context): List<String> {
        val missing = ArrayList<String>(5)
        if (!textEncoderFile(context).isFile) missing += "sd21/text_encoder.bin"
        if (!unetFile(context).isFile) missing += "sd21/unet.bin"
        if (!vaeDecoderFile(context).isFile) missing += "sd21/vae_decoder.bin"
        if (!vocabFile(context).isFile) missing += "sd21/tokenizer/vocab.json"
        if (!mergesFile(context).isFile) missing += "sd21/tokenizer/merges.txt"
        return missing
    }

    fun modelsReady(context: Context): Boolean = missingFiles(context).isEmpty()

    fun install(
        context: Context,
        onProgress: (bytesDone: Long, bytesTotal: Long, phase: String) -> Unit,
    ) {
        val sd21 = sd21Dir(context)
        val tokenizer = tokenizerDir(context)

        if (!textEncoderFile(context).isFile ||
            !unetFile(context).isFile ||
            !vaeDecoderFile(context).isFile
        ) {
            val zipTmp = File(context.cacheDir, "sd21-qnn-context.zip")
            downloadToFile(QNN_ZIP_URL, zipTmp, "download-qnn-zip", onProgress)
            onProgress(0, 0, "extract")
            extractQnnBinaries(zipTmp, sd21)
            zipTmp.delete()
        }

        if (!vocabFile(context).isFile) {
            downloadToFile(VOCAB_URL, vocabFile(context), "download-vocab", onProgress)
        }
        if (!mergesFile(context).isFile) {
            downloadToFile(MERGES_URL, mergesFile(context), "download-merges", onProgress)
        }

        val stillMissing = missingFiles(context)
        if (stillMissing.isNotEmpty()) {
            throw IllegalStateException("Model install incomplete: ${stillMissing.joinToString()}")
        }
        tokenizer.mkdirs()
    }

    private fun extractQnnBinaries(zipFile: File, destDir: File) {
        val matchers = listOf(
            "text_encoder.bin" to File(destDir, "text_encoder.bin"),
            "unet.bin" to File(destDir, "unet.bin"),
            "vae_decoder.bin" to File(destDir, "vae_decoder.bin"),
            "vae.bin" to File(destDir, "vae_decoder.bin"),
        )
        ZipInputStream(BufferedInputStream(zipFile.inputStream())).use { zis ->
            var entry = zis.nextEntry
            while (entry != null) {
                val base = entry.name.substringAfterLast('/')
                if (!entry.isDirectory) {
                    for ((suffix, out) in matchers) {
                        if (base.endsWith(suffix)) {
                            out.parentFile?.mkdirs()
                            FileOutputStream(out).use { zis.copyTo(it) }
                            break
                        }
                    }
                }
                zis.closeEntry()
                entry = zis.nextEntry
            }
        }
    }

    private fun downloadToFile(
        urlString: String,
        dest: File,
        phase: String,
        onProgress: (bytesDone: Long, bytesTotal: Long, phase: String) -> Unit,
    ) {
        dest.parentFile?.mkdirs()
        val tmp = File(dest.parentFile, "${dest.name}.part")
        var currentUrl = urlString
        var redirects = 0
        while (true) {
            val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                connectTimeout = CONNECT_MS
                readTimeout = READ_MS
                instanceFollowRedirects = false
                requestMethod = "GET"
                setRequestProperty("User-Agent", "T3CodePlus-ImageGen")
            }
            try {
                when (conn.responseCode) {
                    HttpURLConnection.HTTP_MOVED_PERM,
                    HttpURLConnection.HTTP_MOVED_TEMP,
                    HttpURLConnection.HTTP_SEE_OTHER,
                    307, 308 -> {
                        check(++redirects <= 8) { "Too many redirects for $urlString" }
                        val location = conn.getHeaderField("Location")
                            ?: error("Redirect without Location from $currentUrl")
                        currentUrl = URL(URL(currentUrl), location).toString()
                        continue
                    }
                }
                if (conn.responseCode !in 200..299) {
                    error("HTTP ${conn.responseCode} for $currentUrl")
                }
                val total = conn.contentLengthLong.coerceAtLeast(-1L)
                conn.inputStream.use { input ->
                    FileOutputStream(tmp).use { out ->
                        val buf = ByteArray(64 * 1024)
                        var done = 0L
                        var told = 0L
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            done += n
                            if (done - told >= PROGRESS_STEP_BYTES) {
                                told = done
                                onProgress(done, total, phase)
                            }
                        }
                    }
                }
                if (!tmp.renameTo(dest)) {
                    tmp.copyTo(dest, overwrite = true)
                    tmp.delete()
                }
                onProgress(
                    if (total >= 0) total else dest.length(),
                    if (total >= 0) total else dest.length(),
                    phase,
                )
                return
            } finally {
                conn.disconnect()
            }
        }
    }
}