package com.t3tools.t3code.plus.control.doors

import android.content.Context
import android.media.MediaScannerConnection
import android.os.Build
import android.os.Environment
import android.webkit.CookieManager
import com.t3tools.t3code.plus.control.AndroidBridge
import com.t3tools.t3code.plus.control.BbLog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.nio.file.Files
import java.nio.file.LinkOption
import java.security.MessageDigest
import java.util.Base64

object FilePaths {
    enum class Root { Shared, App, Cache }

    data class Resolved(val file: File, val root: Root, val isRoot: Boolean = false)

    class BadPath(message: String) : IllegalArgumentException(message)

    private val SHARED_PREFIXES = listOf("/sdcard", "/storage/emulated/0", "/storage/self/primary")
    private const val MAX_CHARS = 4096

    fun isContained(file: File, root: File): Boolean = try {
        val rootPath = root.toPath().toAbsolutePath().normalize()
        val target = file.toPath().toAbsolutePath().normalize()
        if (!target.startsWith(rootPath)) {
            false
        } else if (!Files.exists(rootPath)) {
            true
        } else {
            var existing: java.nio.file.Path? = target
            while (existing != null && !Files.exists(existing, LinkOption.NOFOLLOW_LINKS)) existing = existing.parent
            existing != null && existing.toRealPath().startsWith(rootPath.toRealPath())
        }
    } catch (e: java.io.IOException) {
        false
    }

    fun resolve(path: String, shared: File, app: File, cache: File): Resolved {
        if (path.isEmpty() || path.length > MAX_CHARS || path.any { it.isISOControl() || it == '\\' }) {
            throw BadPath("Bad path \"$path\"")
        }
        val (root, base, rest) = when {
            path.startsWith("app:") -> Triple(Root.App, app, path.removePrefix("app:"))
            path.startsWith("cache:") -> Triple(Root.Cache, cache, path.removePrefix("cache:"))
            else -> {
                val prefix = SHARED_PREFIXES.firstOrNull { path == it || path.startsWith("$it/") }
                    ?: throw BadPath("\"$path\" is outside phone storage: use /sdcard/..., app:/... or cache:/...")
                Triple(Root.Shared, shared, path.removePrefix(prefix))
            }
        }
        val segments = rest.split('/').filter { it.isNotEmpty() }
        if (segments.any { it == "." || it == ".." }) throw BadPath("\"$path\" may not contain . or .. segments")
        val file = segments.fold(base) { dir, seg -> File(dir, seg) }
        if (!isContained(file, base)) throw BadPath("\"$path\" leads outside its storage root")
        return Resolved(file, root, isRoot = segments.isEmpty())
    }

    fun display(resolved: Resolved, shared: File, app: File, cache: File): String {
        val (base, prefix) = when (resolved.root) {
            Root.Shared -> shared to "/sdcard"
            Root.App -> app to "app:"
            Root.Cache -> cache to "cache:"
        }
        val rel = resolved.file.path.removePrefix(base.path).replace(File.separatorChar, '/').trimStart('/')
        return if (rel.isEmpty()) (if (resolved.root == Root.Shared) prefix else "$prefix/") else "$prefix/$rel"
    }
}

class FilesDoor(private val context: Context) {
    class Failure(message: String) : Exception(message)

    private val shared: File get() = Environment.getExternalStorageDirectory()
    private val app: File get() = context.filesDir
    private val cache: File get() = context.cacheDir

    fun resolve(path: String): FilePaths.Resolved = try {
        FilePaths.resolve(path, shared, app, cache).also(::checkAccess)
    } catch (e: FilePaths.BadPath) {
        throw Failure(e.message.orEmpty())
    }

    private fun checkAccess(resolved: FilePaths.Resolved) {
        if (resolved.root != FilePaths.Root.Shared) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && !Environment.isExternalStorageManager()) {
            throw Failure("T3Code+ needs all-files access for /sdcard: ask with requestSpecial allFiles")
        }
    }

    private fun display(resolved: FilePaths.Resolved) = FilePaths.display(resolved, shared, app, cache)

    suspend fun handle(action: String, p: JSONObject, serverUrl: String?): JSONObject = withContext(Dispatchers.IO) {
        val target = resolve(p.requiredString("path"))
        val file = target.file
        when (action) {
            "list" -> {
                if (!file.isDirectory) throw Failure("${display(target)} is not a folder")
                val entries = (file.listFiles() ?: emptyArray()).sortedBy { it.name.lowercase() }.map { child ->
                    JSONObject()
                        .put("name", child.name)
                        .put("path", display(FilePaths.Resolved(child, target.root)))
                        .put("dir", child.isDirectory)
                        .put("size", if (child.isFile) child.length() else 0L)
                        .put("modifiedMs", child.lastModified())
                }
                JSONObject().put("entries", JSONArray(entries))
            }
            "stat" -> JSONObject()
                .put("exists", file.exists())
                .put("dir", file.isDirectory)
                .put("size", if (file.isFile) file.length() else 0L)
                .put("modifiedMs", file.lastModified())
            "read" -> {
                if (!file.isFile) throw Failure("${display(target)} is not a file")
                val size = file.length()
                val offset = p.optLong("offset", 0L).coerceIn(0L, size)
                val length = p.optLong("length", MAX_READ.toLong()).coerceIn(0L, MAX_READ.toLong())
                val count = minOf(length, size - offset).toInt()
                val bytes = ByteArray(count)
                RandomAccessFile(file, "r").use { raf ->
                    raf.seek(offset)
                    raf.readFully(bytes)
                }
                JSONObject()
                    .put("base64", Base64.getEncoder().encodeToString(bytes))
                    .put("size", size)
                    .put("offset", offset)
                    .put("eof", offset + count >= size)
            }
            "write" -> {
                if (!p.has("base64") || p.isNull("base64")) {
                    throw Failure("base64 is required")
                }
                refuseRoot(target, "write to")
                val bytes = try {
                    Base64.getDecoder().decode(p.getString("base64"))
                } catch (e: IllegalArgumentException) {
                    throw Failure("base64 is not valid")
                }
                file.parentFile?.mkdirs()
                FileOutputStream(file, p.optBoolean("append", false)).use { it.write(bytes) }
                scan(target)
                JSONObject().put("size", file.length())
            }
            "delete" -> {
                refuseRoot(target, "delete")
                if (!file.exists()) return@withContext JSONObject().put("deleted", false)
                if (file.isDirectory && !p.optBoolean("recursive", false) && (file.list()?.isNotEmpty() == true)) {
                    throw Failure("${display(target)} is a folder that is not empty: pass recursive")
                }
                JSONObject().put("deleted", deleteTree(file))
            }
            "mkdir" -> JSONObject().put("created", file.mkdirs() || file.isDirectory)
            "move" -> {
                val dest = resolve(p.requiredString("to"))
                refuseRoot(target, "move")
                refuseRoot(dest, "replace")
                if (!file.exists()) throw Failure("${display(target)} does not exist")
                dest.file.parentFile?.mkdirs()
                val moved = file.renameTo(dest.file) || (file.copyRecursively(dest.file, overwrite = true) && deleteTree(file))
                if (moved) scan(dest)
                JSONObject().put("moved", moved)
            }
            "download" -> {
                refuseRoot(target, "download over")
                val url = resolveUrl(p.requiredString("url"), serverUrl)
                val sha = download(url, file, p.optString("sha256").ifEmpty { null }, serverUrl)
                scan(target)
                JSONObject().put("size", file.length()).put("sha256", sha)
            }
            else -> throw Failure("Unknown files action \"$action\"")
        }
    }

    private fun scan(resolved: FilePaths.Resolved) {
        if (resolved.root != FilePaths.Root.Shared || !resolved.file.isFile) return
        runCatching { MediaScannerConnection.scanFile(context, arrayOf(resolved.file.path), null, null) }
            .onFailure { BbLog.w(TAG, "Media scan failed for ${resolved.file.path}", it) }
    }

    private fun refuseRoot(target: FilePaths.Resolved, verb: String) {
        if (target.isRoot) throw Failure("Refusing to $verb the storage root ${display(target)}")
    }

    companion object {
        const val MAX_READ = 1024 * 1024
        const val MAX_DOWNLOAD_BYTES = 1024L * 1024 * 1024
        private const val TAG = "FilesDoor"

        fun deleteTree(file: File): Boolean {
            if (!Files.isSymbolicLink(file.toPath()) && file.isDirectory) {
                file.listFiles()?.forEach { deleteTree(it) }
            }
            return file.delete()
        }

        fun resolveUrl(raw: String, serverUrl: String?): String {
            if (raw.startsWith("bb:/")) {
                val origin = serverUrl?.let(AndroidBridge::originRule)
                    ?: throw Failure("This phone has no T3 server set yet, so $raw can't be resolved")
                return origin + raw.removePrefix("bb:")
            }
            if (!raw.startsWith("https://") && !raw.startsWith("http://")) {
                throw Failure("url must be http(s) or bb:/<path>")
            }
            return raw
        }

        /** WebView cookies go only to [serverUrl]'s origin, the T3 server this phone trusts. */
        fun download(
            url: String,
            dest: File,
            expectedSha256: String?,
            serverUrl: String?,
            maxBytes: Long = MAX_DOWNLOAD_BYTES,
        ): String {
            val parent = dest.parentFile ?: throw Failure("Bad destination")
            val tmp = File(parent, ".${dest.name}.${System.nanoTime()}.part")
            parent.mkdirs()
            val digest = MessageDigest.getInstance("SHA-256")
            var current = url
            var redirects = 0
            try {
                while (true) {
                    val parsed = URL(current)
                    if (parsed.protocol != "http" && parsed.protocol != "https") {
                        throw Failure("Download URL must use http(s)")
                    }
                    val conn = (parsed.openConnection() as? HttpURLConnection
                        ?: throw Failure("Unsupported download protocol")).apply {
                        instanceFollowRedirects = false
                        connectTimeout = 15_000
                        readTimeout = 60_000
                        if (serverUrl != null && AndroidBridge.sameOrigin(current, serverUrl)) {
                            CookieManager.getInstance().getCookie(current)?.let { setRequestProperty("Cookie", it) }
                        }
                    }
                    try {
                        val code = conn.responseCode
                        if (code in 300..399) {
                            val location = conn.getHeaderField("Location") ?: throw Failure("Redirect without a location")
                            val next = URL(parsed, location)
                            if (parsed.protocol == "https" && next.protocol != "https") {
                                throw Failure("Download redirected from https to ${next.protocol}")
                            }
                            current = next.toString()
                            if (++redirects > 5) throw Failure("Too many redirects")
                            continue
                        }
                        if (code !in 200..299) throw Failure("Download failed: HTTP $code")
                        if (conn.contentLengthLong > maxBytes) throw Failure("Download is larger than ${maxBytes / (1024 * 1024)} MiB")
                        conn.inputStream.use { input ->
                            FileOutputStream(tmp).use { out ->
                                val buf = ByteArray(64 * 1024)
                                var total = 0L
                                while (true) {
                                    val n = input.read(buf)
                                    if (n < 0) break
                                    total += n
                                    if (total > maxBytes) throw Failure("Download is larger than ${maxBytes / (1024 * 1024)} MiB")
                                    digest.update(buf, 0, n)
                                    out.write(buf, 0, n)
                                }
                            }
                        }
                    } finally {
                        conn.disconnect()
                    }
                    break
                }
                val sha = digest.digest().joinToString("") { "%02x".format(it) }
                if (expectedSha256 != null && !expectedSha256.equals(sha, ignoreCase = true)) {
                    throw Failure("Downloaded file sha256 $sha does not match $expectedSha256")
                }
                if (!tmp.renameTo(dest)) throw Failure("Could not move the download into place at ${dest.name}")
                return sha
            } catch (e: Throwable) {
                tmp.delete()
                throw e
            }
        }
    }
}

fun JSONObject.requiredString(key: String): String =
    optString(key).takeIf { has(key) && !isNull(key) && it.isNotEmpty() }
        ?: throw FilesDoor.Failure("Missing \"$key\"")
