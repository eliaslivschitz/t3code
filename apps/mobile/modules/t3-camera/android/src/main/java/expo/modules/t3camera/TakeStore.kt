package expo.modules.t3camera

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.util.Size
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import android.os.Build
import androidx.annotation.RequiresApi

/**
 * Takes are written straight into the shared Movies folder so the gallery and file managers see
 * them, organized as Movies/T3 Camera/<project>/<date>/. The journal is one JSON file per take
 * in app storage; it records what the file is, where it is, and how far the upload got.
 *
 * A clip is a take whose journal names its group and shooting index. Keeping a group writes one
 * group record with the ordered clip ids; that single write is what releases the clips to upload.
 */
@RequiresApi(Build.VERSION_CODES.BAKLAVA)
class TakeStore(private val context: Context) {
  private val journalDir = File(context.filesDir, "t3camera/takes").apply { mkdirs() }
  private val groupDir = File(context.filesDir, "t3camera/groups").apply { mkdirs() }
  // Not the cache: a take whose video left the phone keeps only this poster.
  private val thumbnailDir = File(context.filesDir, "t3camera/thumbnails")
  private val resolver get() = context.contentResolver

  class OpenTake(val json: JSONObject, val descriptor: ParcelFileDescriptor) {
    val output = FileOutputStream(descriptor.fileDescriptor)
  }

  fun create(
    takeId: String,
    projectId: String,
    projectTitle: String,
    capturedAt: Long,
    capture: JSONObject,
    groupId: String?,
    clipIndex: Int,
  ): OpenTake {
    if (groupId != null) requireGroupId(groupId)
    val day = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(capturedAt))
    val time = SimpleDateFormat("HHmmss", Locale.US).format(Date(capturedAt))
    val lens = capture.optString("lens", "camera")
    val quality = "${minOf(capture.optInt("width"), capture.optInt("height"))}p${capture.optInt("fps")}"
    val fileName = "${day}_${time}_${safeSegment(lens)}_$quality.mp4"
    // "inbox" is the phone library. It is not a project, so it has no project folder.
    val relativePath = if (projectId == "inbox") {
      "Movies/T3 Camera/$day/"
    } else {
      "Movies/T3 Camera/${safeSegment(projectTitle)}/$day/"
    }
    val values = ContentValues().apply {
      put(MediaStore.Video.Media.DISPLAY_NAME, fileName)
      put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
      put(MediaStore.Video.Media.RELATIVE_PATH, relativePath)
      put(MediaStore.Video.Media.DATE_TAKEN, capturedAt)
      put(MediaStore.Video.Media.IS_PENDING, 1)
    }
    val uri = resolver.insert(MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values)
      ?: error("Could not create the video file")
    val descriptor = runCatching { resolver.openFileDescriptor(uri, "rw") }.getOrNull()
      ?: run {
        runCatching { resolver.delete(uri, null, null) }
        error("Could not open the video file")
      }
    val json = JSONObject()
      .put("takeId", takeId)
      .put("projectId", projectId)
      .put("projectTitle", projectTitle)
      .put("fileName", fileName)
      .put("relativePath", relativePath)
      .put("uri", uri.toString())
      .put("capturedAt", capturedAt)
      .put("state", "recording")
      .put("sizeBytes", 0)
      .put("capture", capture)
      .put("upload", JSONObject().put("state", "pending").put("receivedBytes", 0))
    groupId?.let { json.put("group", JSONObject().put("id", it).put("index", clipIndex)) }
    save(json)
    return OpenTake(json, descriptor)
  }

  fun finish(take: OpenTake, durationMs: Long, droppedFrames: Long, routes: List<String>) {
    take.descriptor.close()
    val json = take.json
    json.getJSONObject("capture").put("durationMs", durationMs)
    json.put("droppedFrames", droppedFrames)
    json.put("audioRoutes", org.json.JSONArray(routes))
    json.put("sizeBytes", sizeOf(Uri.parse(json.getString("uri"))))
    json.put("state", "ready")
    save(json)
    publish(json)
  }

  /**
   * Copies a video shared from another app into the library as a finished take, so it uploads
   * like one. The entry is written only after the copy completes: a half copy must never look
   * recovered. Importing the same [takeId] again returns the existing take.
   */
  fun importVideo(source: Uri, takeId: String, originalName: String): JSONObject {
    get(takeId)?.let { return it }
    val capturedAt = dateTaken(source) ?: System.currentTimeMillis()
    val day = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(capturedAt))
    val time = SimpleDateFormat("HHmmss", Locale.US).format(Date(capturedAt))
    val stem = safeSegment(originalName.substringBeforeLast('.').ifBlank { "video" }).take(60)
    val fileName = "${day}_${time}_$stem.mp4"
    val relativePath = "Movies/T3 Camera/$day/"
    val values = ContentValues().apply {
      put(MediaStore.Video.Media.DISPLAY_NAME, fileName)
      put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
      put(MediaStore.Video.Media.RELATIVE_PATH, relativePath)
      put(MediaStore.Video.Media.DATE_TAKEN, capturedAt)
      put(MediaStore.Video.Media.IS_PENDING, 1)
    }
    val uri = resolver.insert(MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values)
      ?: error("Could not create the video file")
    try {
      val input = resolver.openInputStream(source) ?: error("The shared video is no longer available.")
      val copied = input.use { from ->
        (resolver.openOutputStream(uri) ?: error("Could not write the video file")).use { from.copyTo(it, 1 shl 20) }
      }
      check(copied > 0) { "The shared video is empty." }
      // Probed from the local copy: the source may be a stream or a cloud file that is slow to reopen.
      val json = JSONObject()
        .put("takeId", takeId)
        .put("projectId", "inbox")
        .put("projectTitle", "Camera")
        .put("fileName", fileName)
        .put("relativePath", relativePath)
        .put("uri", uri.toString())
        .put("capturedAt", capturedAt)
        .put("state", "ready")
        .put("imported", true)
        .put("sizeBytes", copied)
        .put("capture", importedCapture(uri))
        .put("upload", JSONObject().put("state", "pending").put("receivedBytes", 0))
      save(json)
      publish(json)
      return json
    } catch (error: Throwable) {
      runCatching { resolver.delete(uri, null, null) }
      throw error
    }
  }

  private fun dateTaken(source: Uri): Long? = runCatching {
    resolver.query(source, arrayOf(MediaStore.Video.Media.DATE_TAKEN), null, null, null)?.use { cursor ->
      if (cursor.moveToFirst() && !cursor.isNull(0)) cursor.getLong(0).takeIf { it > 0 } else null
    }
  }.getOrNull()

  /** What the file says about itself; anything it does not say stays 0 or a neutral label. */
  private fun importedCapture(source: Uri): JSONObject {
    val capture = JSONObject()
      .put("lens", "import")
      .put("dynamicRange", "sdr")
      .put("audioKind", "none")
      .put("audioDevice", "none")
    runCatching {
      val retriever = MediaMetadataRetriever()
      try {
        retriever.setDataSource(context, source)
        fun number(key: Int) = retriever.extractMetadata(key)?.toLongOrNull() ?: 0L
        val rotation = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)
        val width = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
        val height = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
        val durationMs = number(MediaMetadataRetriever.METADATA_KEY_DURATION)
        val frames = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_FRAME_COUNT)
        val upright = rotation == 90L || rotation == 270L
        capture.put("width", if (upright) height else width)
        capture.put("height", if (upright) width else height)
        capture.put("durationMs", durationMs)
        capture.put("videoBitrate", number(MediaMetadataRetriever.METADATA_KEY_BITRATE))
        if (frames > 0 && durationMs > 0) capture.put("fps", Math.round(frames * 1000.0 / durationMs))
      } finally {
        retriever.release()
      }
    }
    runCatching {
      val extractor = MediaExtractor()
      try {
        extractor.setDataSource(context, source, null)
        for (index in 0 until extractor.trackCount) {
          val format = extractor.getTrackFormat(index)
          val mime = format.getString(MediaFormat.KEY_MIME) ?: continue
          when {
            mime == MediaFormat.MIMETYPE_VIDEO_HEVC -> capture.put("videoCodec", "hevc")
            mime == MediaFormat.MIMETYPE_VIDEO_AVC -> capture.put("videoCodec", "h264")
            mime.startsWith("video/") && !capture.has("videoCodec") ->
              mime.removePrefix("video/").trim().take(32).takeIf { it.isNotEmpty() }?.let { capture.put("videoCodec", it) }
            mime.startsWith("audio/") && !capture.has("audioSampleRate") -> {
              capture.put("audioKind", "other")
              capture.put("audioDevice", "Shared video")
              capture.put("audioSampleRate", format.getInteger(MediaFormat.KEY_SAMPLE_RATE, 0))
              capture.put("audioChannels", format.getInteger(MediaFormat.KEY_CHANNEL_COUNT, 0))
            }
          }
        }
      } finally {
        extractor.release()
      }
    }
    return capture
  }

  /** A take that was still recording when the process died keeps every closed fragment. */
  fun recover() {
    for (json in all()) {
      if (json.optString("state") != "recording") continue
      val uri = Uri.parse(json.getString("uri"))
      val size = runCatching { sizeOf(uri) }.getOrDefault(0L)
      if (size > 0) {
        json.put("sizeBytes", size)
        json.put("state", "recovered")
        save(json)
        publish(json)
      } else {
        // An empty file is not a video; keep it out of the gallery.
        runCatching { resolver.delete(uri, null, null) }
        json.put("sizeBytes", size)
        json.put("state", "failed")
        save(json)
      }
    }
  }

  /**
   * MediaStore leaves SIZE at 0 while a file is pending. A player then treats the clip as empty
   * and stays on a black frame. Takes finished before SIZE was written get the same repair.
   * IS_PENDING is cleared on its own: a column Android refuses must not fail that update, or the
   * still-pending file is deleted after about a week.
   */
  fun publish(json: JSONObject) {
    if (json.optBoolean("mediaStorePublished")) return
    val state = json.optString("state")
    if (state == "recording" || state == "failed") return
    val uri = runCatching { Uri.parse(json.getString("uri")) }.getOrNull() ?: return
    val size = json.optLong("sizeBytes").takeIf { it > 0 } ?: runCatching { sizeOf(uri) }.getOrDefault(0L)
    if (size <= 0) return
    val duration = json.optJSONObject("capture")?.optLong("durationMs") ?: 0L
    runCatching {
      resolver.update(
        uri,
        ContentValues().apply { put(MediaStore.Video.Media.IS_PENDING, 0) },
        null,
        null,
      )
    }.getOrNull() ?: return
    runCatching {
      resolver.update(
        uri,
        ContentValues().apply {
          put(MediaStore.Video.Media.SIZE, size)
          if (duration > 0) put(MediaStore.Video.Media.DURATION, duration)
        },
        null,
        null,
      )
    }
    json.put("mediaStorePublished", true)
    if (json.optLong("sizeBytes") != size) json.put("sizeBytes", size)
    runCatching { save(json) }
  }

  fun all(): List<JSONObject> =
    journalDir.listFiles { file -> file.extension == "json" }.orEmpty()
      .mapNotNull { runCatching { JSONObject(it.readText()) }.getOrNull() }
      .sortedByDescending { it.optLong("capturedAt") }

  /** Marks each clip of a kept group with its place in the kept sequence; for listing, not saving. */
  fun withGroups(takes: List<JSONObject>): List<JSONObject> {
    val kept = mutableMapOf<String, Pair<Int, Int>>()
    for (file in groupDir.listFiles { file -> file.extension == "json" }.orEmpty()) {
      val clips = runCatching { JSONObject(file.readText()).getJSONArray("clips") }.getOrNull() ?: continue
      for (index in 0 until clips.length()) kept[clips.getString(index)] = index to clips.length()
    }
    return takes.onEach { json ->
      val group = json.optJSONObject("group") ?: return@onEach
      val (index, count) = kept[json.getString("takeId")] ?: return@onEach
      group.put("kept", true).put("index", index).put("count", count)
    }
  }

  /**
   * Keeps a group in the order given. A clip already in an earlier record of the same group keeps
   * its place, so a late keep cannot reorder clips the computer may already hold.
   */
  @Synchronized
  fun keepGroup(groupId: String, clipIds: List<String>) {
    requireGroupId(groupId)
    for (clipId in clipIds) {
      val clip = get(clipId) ?: error("A clip of this take is gone from the phone.")
      check(clip.optJSONObject("group")?.optString("id") == groupId) { "A clip belongs to another take." }
      check(clip.optString("state") != "recording") { "A clip is still recording." }
    }
    val file = File(groupDir, "$groupId.json")
    val earlier = runCatching { JSONObject(file.readText()).getJSONArray("clips") }.getOrNull()
      ?.let { array -> (0 until array.length()).map { array.getString(it) } }
      .orEmpty()
    val clips = earlier + clipIds.filter { it !in earlier }
    check(clips.isNotEmpty()) { "There are no clips to keep." }
    writeAtomically(
      file,
      JSONObject()
        .put("groupId", groupId)
        .put("clips", org.json.JSONArray(clips))
        .put("keptAt", System.currentTimeMillis())
        .toString(),
    )
  }

  fun get(takeId: String): JSONObject? =
    File(journalDir, "$takeId.json").takeIf { it.exists() }
      ?.let { runCatching { JSONObject(it.readText()) }.getOrNull() }

  /** Written to a temp file, synced, then renamed, so a crash leaves the old entry or the new one. */
  @Synchronized
  fun save(json: JSONObject) {
    writeAtomically(File(journalDir, "${json.getString("takeId")}.json"), json.toString())
  }

  private fun writeAtomically(target: File, text: String) {
    val temp = File(target.parentFile, "${target.name}.tmp")
    FileOutputStream(temp).use { stream ->
      stream.write(text.toByteArray())
      stream.fd.sync()
    }
    if (!temp.renameTo(target)) {
      target.delete()
      check(temp.renameTo(target)) { "Could not save the take journal" }
    }
  }

  /**
   * Rewrites an existing entry. Uploads and hashing hold their own copy of the entry, so a delete
   * that lands between their steps must not be undone by their next save.
   */
  @Synchronized
  private fun update(json: JSONObject) {
    if (!File(journalDir, "${json.getString("takeId")}.json").exists()) throw TakeDeletedException()
    save(json)
  }

  @Synchronized
  fun delete(takeId: String) {
    val json = get(takeId) ?: return
    runCatching { resolver.delete(Uri.parse(json.getString("uri")), null, null) }
    File(journalDir, "$takeId.json").delete()
    File(thumbnailDir, "$takeId.jpg").delete()
    // A kept record outlives single clip deletes; it goes once none of its clips are left.
    val groupId = json.optJSONObject("group")?.optString("id")?.takeIf { GROUP_ID.matches(it) } ?: return
    val record = File(groupDir, "$groupId.json")
    val clips = runCatching { JSONObject(record.readText()).getJSONArray("clips") }.getOrNull() ?: return
    if ((0 until clips.length()).none { File(journalDir, "${clips.getString(it)}.json").exists() }) record.delete()
  }

  /** A cached poster frame for the gallery; null while the take is still being written. */
  fun thumbnail(takeId: String): String? {
    val file = File(thumbnailDir, "$takeId.jpg")
    if (file.exists()) return Uri.fromFile(file).toString()
    val json = get(takeId) ?: return null
    if (json.optString("state") == "recording") return null
    val bitmap = runCatching {
      resolver.loadThumbnail(Uri.parse(json.getString("uri")), Size(640, 360), null)
    }.getOrNull() ?: return null
    thumbnailDir.mkdirs()
    val partial = File(thumbnailDir, "$takeId.jpg.part")
    val written = runCatching {
      partial.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 85, it) }
    }.getOrDefault(false)
    bitmap.recycle()
    if (!written || !partial.renameTo(file)) {
      partial.delete()
      return null
    }
    return Uri.fromFile(file).toString()
  }

  fun sha256(takeId: String): String {
    val json = get(takeId) ?: error("Unknown take")
    json.optString("sha256").takeIf { it.length == 64 }?.let { return it }
    val digest = MessageDigest.getInstance("SHA-256")
    open(json).use { input ->
      val buffer = ByteArray(1 shl 20)
      while (true) {
        val read = input.read(buffer)
        if (read < 0) break
        digest.update(buffer, 0, read)
      }
    }
    val hex = digest.digest().joinToString("") { "%02x".format(it) }
    json.put("sha256", hex)
    json.put("sizeBytes", sizeOf(Uri.parse(json.getString("uri"))))
    update(json)
    return hex
  }

  /**
   * Sends the take with tus to [tusUrl]; a computer from before tus gets the older chunked PUT at
   * [putUrl]. [size] is the size the token was minted for. A result with `remint` asks for a new
   * token: the computer no longer knows this one, or it hashed different bytes than the phone.
   */
  fun upload(
    takeId: String,
    tusUrl: String,
    putUrl: String,
    size: Long,
    onProgress: (Long, Long) -> Unit,
  ): JSONObject {
    val json = get(takeId) ?: error("Unknown take")
    check(size == json.getLong("sizeBytes")) { "The video changed on the phone. Send it again." }
    var sent = json.optJSONObject("upload")?.optLong("receivedBytes") ?: 0L
    setUpload(json, "uploading", sent, null, null)
    val outcome = try {
      open(json).use { input ->
        TusTakeUpload.send(URL(tusUrl), size, input) { offset ->
          sent = offset
          setUpload(json, "uploading", offset, null, null)
          onProgress(offset, size)
        }
      }
    } catch (error: java.io.IOException) {
      setUpload(json, "pending", sent, null, error.message)
      throw error
    }
    return when (outcome) {
      is TusOutcome.Settled -> settle(json, outcome.state)
      TusOutcome.Unsettled -> waiting(json, sent, null)
      TusOutcome.NotTus ->
        serverState(putUrl)?.let { uploadByPut(json, putUrl, it, onProgress) }
          ?: remint(json, sent, "The computer did not accept the upload link.")
      is TusOutcome.Refused -> when (outcome.status) {
        404 -> remint(json, sent, outcome.reason)
        422 -> checksumMismatch(json)
        409, in 200..299 -> waiting(json, sent, outcome.reason)
        else -> {
          setUpload(json, "failed", sent, null, outcome.reason)
          error("Upload failed: ${outcome.reason}")
        }
      }
    }
  }

  /** The chunked PUT that computers from before tus accept, resuming from [initial]. */
  private fun uploadByPut(
    json: JSONObject,
    url: String,
    initial: JSONObject,
    onProgress: (Long, Long) -> Unit,
  ): JSONObject {
    val total = json.getLong("sizeBytes")
    var state = initial
    var offset = state.optLong("receivedBytes")
    val buffer = ByteArray(CHUNK_BYTES)
    var stalls = 0
    while (offset < total && !state.optBoolean("complete")) {
      val length = open(json).use { input ->
        skipFully(input, offset)
        readUpTo(input, buffer)
      }
      if (length <= 0) break
      val connection = (URL(url).openConnection() as HttpURLConnection).apply {
        requestMethod = "PUT"
        doOutput = true
        connectTimeout = 15_000
        readTimeout = 60_000
        setFixedLengthStreamingMode(length)
        setRequestProperty("Content-Type", "application/octet-stream")
        setRequestProperty("upload-offset", offset.toString())
      }
      val sentFrom = offset
      try {
        connection.outputStream.use { it.write(buffer, 0, length) }
        val status = connection.responseCode
        val body = TusTakeUpload.bodyOf(connection, status)
        val reply = runCatching { JSONObject(body) }.getOrNull()
        // A 409 carries the computer's offset; the next chunk continues from there.
        if ((status in 200..299 || status == 409) && reply != null) {
          state = reply
        } else if (status == 422) {
          return checksumMismatch(json)
        } else {
          val reason = TusTakeUpload.reasonOf(status, body)
          setUpload(json, "failed", offset, null, reason)
          error("Upload failed: $reason")
        }
      } catch (error: java.io.IOException) {
        setUpload(json, "pending", offset, null, error.message)
        throw error
      } finally {
        connection.disconnect()
      }
      offset = state.optLong("receivedBytes", offset)
      if (offset <= sentFrom && !state.optBoolean("complete")) {
        if (++stalls >= 3) {
          setUpload(json, "failed", offset, null, "The computer is not accepting this take")
          error("The upload is not advancing")
        }
      } else {
        stalls = 0
      }
      setUpload(json, "uploading", offset, null, null)
      onProgress(offset, total)
    }
    return settle(json, state)
  }

  /** Keeps the computer's final word; once complete, its SHA-256 and byte count are the proof. */
  private fun settle(json: JSONObject, state: JSONObject): JSONObject {
    val received = state.optLong("receivedBytes")
    if (!state.optBoolean("complete")) {
      setUpload(json, "pending", received, null, null)
      return state
    }
    val proof = JSONObject().put("complete", true).put("receivedBytes", received)
    state.optString("sha256").takeIf { it.isNotEmpty() }?.let { proof.put("sha256", it) }
    setUpload(json, "verified", received, state.optString("path").ifBlank { null }, null, proof)
    return state
  }

  private fun waiting(json: JSONObject, received: Long, reason: String?): JSONObject {
    setUpload(json, "pending", received, null, reason)
    return JSONObject().put("receivedBytes", received).put("complete", false).put("error", reason)
  }

  private fun remint(json: JSONObject, received: Long, reason: String): JSONObject =
    waiting(json, received, reason).put("remint", true)

  /** The computer received different bytes than the phone hashed; hash again and start over. */
  private fun checksumMismatch(json: JSONObject): JSONObject {
    json.remove("sha256")
    setUpload(json, "failed", 0, null, "Checksum mismatch")
    return JSONObject()
      .put("receivedBytes", 0)
      .put("complete", false)
      .put("remint", true)
      .put("error", "The computer received a different file; it is sent again from the start.")
  }

  /**
   * Deletes a take's video once the computer's proof names the phone's own SHA-256 and size.
   * The journal entry and poster stay, so the take keeps its card. Returns whether the video is gone.
   */
  fun removeVideo(takeId: String): Boolean {
    // The poster must exist before the video it is drawn from goes.
    thumbnail(takeId)
    synchronized(this) {
      val json = get(takeId) ?: return false
      if (json.optBoolean("videoRemoved")) return true
      val proof = json.optJSONObject("upload")?.optJSONObject("proof") ?: return false
      val sha256 = json.optString("sha256")
      val size = json.optLong("sizeBytes")
      val proven = proof.optBoolean("complete") && sha256.length == 64 &&
        proof.optString("sha256") == sha256 && size > 0 && proof.optLong("receivedBytes", -1) == size
      if (!proven) return false
      resolver.delete(Uri.parse(json.getString("uri")), null, null)
      json.put("videoRemoved", true)
      save(json)
      return true
    }
  }

  private fun serverState(url: String): JSONObject? = runCatching {
    val connection = (URL(url).openConnection() as HttpURLConnection).apply {
      connectTimeout = 15_000
      readTimeout = 30_000
    }
    try {
      if (connection.responseCode != 200) return@runCatching null
      JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
    } finally {
      connection.disconnect()
    }
  }.getOrNull()

  private fun setUpload(
    json: JSONObject,
    state: String,
    received: Long,
    path: String?,
    error: String?,
    proof: JSONObject? = null,
  ) {
    val upload = json.optJSONObject("upload") ?: JSONObject()
    upload.put("state", state).put("receivedBytes", received)
    path?.let { upload.put("path", it) }
    proof?.let { upload.put("proof", it) }
    if (error != null) upload.put("error", error) else upload.remove("error")
    json.put("upload", upload)
    update(json)
  }

  private fun open(json: JSONObject): InputStream =
    resolver.openInputStream(Uri.parse(json.getString("uri"))) ?: error("The video file is gone")

  private fun sizeOf(uri: Uri): Long =
    resolver.openFileDescriptor(uri, "r")?.use { it.statSize } ?: 0L

  private fun skipFully(input: InputStream, count: Long) {
    var remaining = count
    while (remaining > 0) {
      val skipped = input.skip(remaining)
      if (skipped <= 0) {
        if (input.read() < 0) return
        remaining -= 1
      } else {
        remaining -= skipped
      }
    }
  }

  private fun readUpTo(input: InputStream, buffer: ByteArray): Int {
    var total = 0
    while (total < buffer.size) {
      val read = input.read(buffer, total, buffer.size - total)
      if (read < 0) break
      total += read
    }
    return total
  }

  companion object {
    const val CHUNK_BYTES = 8 * 1024 * 1024
    private val GROUP_ID = Regex("[A-Za-z0-9-]{8,64}")

    private fun requireGroupId(groupId: String) = require(GROUP_ID.matches(groupId)) { "Invalid take group id" }

    fun safeSegment(value: String): String =
      value.replace(Regex("[<>:\"/\\\\|?*\\u0000-\\u001f]"), "_").trim().trimEnd('.', ' ').take(80).ifBlank { "Camera" }
  }
}

class TakeDeletedException : IllegalStateException("The take was deleted from the phone.")
