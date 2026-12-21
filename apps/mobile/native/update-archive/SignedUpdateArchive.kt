package com.t3tools.updates

import android.content.Context
import com.facebook.react.modules.network.OkHttpClientProvider
import okhttp3.OkHttpClient
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import expo.modules.updates.UpdatesConfiguration
import expo.modules.updates.codesigning.ValidationResult
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import java.io.File
import java.io.IOException
import java.util.zip.ZipFile

object SignedUpdateArchive {
    private val assetPath = Regex("/assets/[0-9a-f]{64}")

    // Expo can reuse a cached update or asset without requesting the corresponding ZIP entry.
    // Authenticate the manifest before inflating entries and verify even the ones Expo may skip.
    fun verify(context: Context, archive: File, host: String, runtime: String): UUID = ZipFile(archive).use { zip ->
        val bytes = zip.readEntry("manifest.json", 2 * 1024 * 1024)
        val signer = requireNotNull(UpdatesConfiguration(context, null).codeSigningConfiguration) {
            "Missing Expo update signing certificate"
        }
        require(signer.validateSignature(zip.signatureHeader(), bytes, null).validationResult == ValidationResult.VALID) {
            "Incorrect update signature"
        }
        val manifest = JSONObject(bytes.toString(Charsets.UTF_8))
        require(manifest.getString("runtimeVersion") == runtime) { "Update requires a different native runtime" }
        val verified = mutableSetOf<String>()
        val assets = manifest.getJSONArray("assets")
        val buffer = ByteArray(64 * 1024)
        for (index in -1 until assets.length()) {
            val asset = if (index == -1) manifest.getJSONObject("launchAsset") else assets.getJSONObject(index)
            val hash = Base64.getUrlDecoder().decode(asset.getString("hash"))
            require(hash.size == 32) { "Invalid update asset hash" }
            val name = "assets/" + hash.joinToString("") { "%02x".format(it) }
            require(asset.getString("url") == "https://$host/$name") { "Invalid update asset origin or hash" }
            if (!verified.add(name)) continue
            val entry = zip.getEntry(name) ?: throw IOException("Missing archive entry: $name")
            require(entry.size in 1L..96L * 1024 * 1024) { "Invalid archive entry size" }
            val digest = MessageDigest.getInstance("SHA-256")
            zip.getInputStream(entry).use { input ->
                var count = 0L
                while (true) {
                    val n = input.read(buffer)
                    if (n == -1) break
                    count += n
                    require(count <= entry.size) { "Invalid archive entry size" }
                    digest.update(buffer, 0, n)
                }
                require(count == entry.size && digest.digest().contentEquals(hash)) { "Archive asset hash mismatch" }
            }
        }
        UUID.fromString(manifest.getString("id"))
    }

    private fun ZipFile.signatureHeader(): String {
        val signature = readEntry("signature.txt", 4096).toString(Charsets.US_ASCII)
        if (!signature.matches(Regex("[A-Za-z0-9+/=]+"))) throw IOException("Invalid update signature")
        return "sig=\"$signature\", keyid=\"main\""
    }

    fun install(context: Context, host: String, configure: (OkHttpClient.Builder) -> Unit = {}, archiveFile: () -> File?) {
        OkHttpClientProvider.setOkHttpClientFactory {
            OkHttpClientProvider.createClientBuilder(context).also(configure).addInterceptor { chain ->
                val request = chain.request()
                if (request.url.host != host) return@addInterceptor chain.proceed(request)
                val response = Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                    .header("expo-protocol-version", "1").header("cache-control", "no-store")
                val archive = archiveFile()
                if (archive == null || !archive.isFile) return@addInterceptor response.code(204).message("No update")
                    .body(ByteArray(0).toResponseBody()).build()
                ZipFile(archive).use { zip ->
                    val path = request.url.encodedPath
                    if (path == "/manifest") {
                        val manifest = zip.readEntry("manifest.json", 2 * 1024 * 1024)
                        val metadata = try { JSONObject(manifest.toString(Charsets.UTF_8)) } catch (e: org.json.JSONException) { throw IOException("Invalid signed update manifest", e) }
                        val runtime = context.assets.open("fingerprint").bufferedReader().use { it.readText().trim() }
                        if (metadata.optString("runtimeVersion") != runtime) throw IOException("Update requires a different native runtime")
                        response.header("expo-signature", zip.signatureHeader())
                            .code(200).message("OK").body(manifest.toResponseBody("application/expo+json".toMediaType())).build()
                    } else if (assetPath.matches(path)) {
                        val bytes = zip.readEntry(path.removePrefix("/"), 96 * 1024 * 1024)
                        response.code(200).message("OK").body(bytes.toResponseBody("application/octet-stream".toMediaType())).build()
                    } else {
                        throw IOException("Unknown update asset")
                    }
                }
            }.build()
        }
    }

    private fun ZipFile.readEntry(name: String, maxBytes: Int): ByteArray {
        val entry = getEntry(name) ?: throw IOException("Missing archive entry: $name")
        if (entry.size !in 1L..maxBytes.toLong()) throw IOException("Invalid archive entry size")
        return getInputStream(entry).use { input ->
            val bytes = ByteArray(entry.size.toInt())
            java.io.DataInputStream(input).readFully(bytes)
            if (input.read() != -1) throw IOException("Invalid archive entry size")
            bytes
        }
    }
}
