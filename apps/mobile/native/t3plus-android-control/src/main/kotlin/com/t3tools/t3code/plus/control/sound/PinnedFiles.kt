package com.t3tools.t3code.plus.control.sound

import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

/** A file the studio names by where it is, how long it is and what its hash is. */
internal class Pinned(val url: String, val bytes: Long, val sha: String) {
    companion object {
        fun from(json: JSONObject): Pinned {
            val sha = json.getString("sha256")
            require(SoundModels.SHA.matches(sha)) { "The model has no valid hash" }
            return Pinned(json.getString("url"), json.getLong("bytes"), sha)
        }
    }
}

internal fun hex(digest: MessageDigest) = digest.digest().joinToString("") { "%02x".format(it) }

/** One download of a file at a time, whichever page asks: they share its part file. */
private val downloads = ConcurrentHashMap<String, Any>()

/** The file when it is on the phone already. */
internal fun storedPinned(root: File, pinned: Pinned, kind: String): File? =
    File(root, "${pinned.sha}.$kind").takeIf { it.isFile && it.length() == pinned.bytes }

/** The file whose hash was asked for, from the phone or from the network. */
internal fun fetchPinned(
    root: File,
    pinned: Pinned,
    kind: String,
    closed: () -> Boolean,
    send: (ByteArray) -> Unit,
): File = synchronized(downloads.getOrPut(pinned.sha) { Any() }) {
    storedPinned(root, pinned, kind)?.let { return it }
    val file = File(root, "${pinned.sha}.$kind")
    root.mkdirs()
    val part = File(root, "${pinned.sha}.part")
    val digest = MessageDigest.getInstance("SHA-256")
    val connection = URL(pinned.url).openConnection() as HttpURLConnection
    connection.connectTimeout = 20_000
    connection.readTimeout = 30_000
    try {
        if (connection.responseCode != 200) throw IOException("HTTP ${connection.responseCode}")
        var got = 0L
        var told = 0L
        connection.inputStream.use { input ->
            part.outputStream().use { output ->
                val buffer = ByteArray(1 shl 16)
                while (true) {
                    if (closed()) throw IOException("closed")
                    val n = input.read(buffer)
                    if (n < 0) break
                    got += n
                    if (got > pinned.bytes) throw IOException("the file is not the pinned one")
                    digest.update(buffer, 0, n)
                    output.write(buffer, 0, n)
                    if (got - told < 1_000_000 && got != pinned.bytes) continue
                    told = got
                    send(SoundFrames.write(JSONObject().put("event", "load").put("of", pinned.sha).put("got", got)))
                }
            }
        }
        val sha = hex(digest)
        if (got != pinned.bytes || sha != pinned.sha) throw IOException("the file is not the pinned one")
        if (!part.renameTo(file)) throw IOException("could not keep the file")
        return file
    } finally {
        connection.disconnect()
        part.delete()
    }
}
