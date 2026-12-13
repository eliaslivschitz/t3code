package expo.modules.t3camera

import io.tus.java.client.ProtocolException
import io.tus.java.client.TusClient
import io.tus.java.client.TusUpload
import org.json.JSONObject
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

/** How one tus attempt ended. */
internal sealed interface TusOutcome {
  /** The computer's JSON state; once `complete`, its `sha256` and `receivedBytes` are the proof. */
  data class Settled(val state: JSONObject) : TusOutcome
  /** Every byte was sent but the computer has not filed the take; the next send asks again. */
  data object Unsettled : TusOutcome
  /** This URL does not speak tus: an older computer, or a token the computer does not know. */
  data object NotTus : TusOutcome
  data class Refused(val status: Int, val reason: String) : TusOutcome
}

/**
 * Sends a take with tus 1.0. The token in the URL names the take, so the same URL creates and
 * continues the upload: HEAD first, POST only when the computer has no upload for it yet.
 */
internal object TusTakeUpload {
  private const val CONNECT_TIMEOUT_MS = 15_000
  // The last PATCH waits while the computer hashes and files the whole take.
  private const val READ_TIMEOUT_MS = 120_000

  fun send(url: URL, size: Long, input: InputStream, onProgress: (Long) -> Unit): TusOutcome {
    val client = object : TusClient() {
      override fun prepareConnection(connection: HttpURLConnection) {
        super.prepareConnection(connection)
        connection.readTimeout = READ_TIMEOUT_MS
      }
    }
    client.connectTimeout = CONNECT_TIMEOUT_MS
    client.uploadCreationURL = url
    // No Upload-Metadata: the token already tells the computer everything about the take.
    val upload = TusUpload().apply {
      this.size = size
      inputStream = input
    }
    return try {
      val uploader = try {
        client.beginOrResumeUploadFromURL(upload, url)
      } catch (error: ProtocolException) {
        val head = error.causingConnection ?: throw error
        if (head.getHeaderField("Tus-Resumable") == null) return TusOutcome.NotTus
        if (head.responseCode != 404) throw error
        client.createUpload(upload)
      }
      // One read per request, so each PATCH is acknowledged before progress is reported.
      uploader.chunkSize = TakeStore.CHUNK_BYTES
      uploader.requestPayloadSize = TakeStore.CHUNK_BYTES
      while (uploader.offset < size && uploader.uploadChunk() > 0) onProgress(uploader.offset)
      uploader.finish(false)
      proof(url, uploader.offset)
    } catch (error: ProtocolException) {
      val connection = error.causingConnection
      val status = connection?.let { runCatching { it.responseCode }.getOrNull() } ?: -1
      TusOutcome.Refused(status, connection?.let { reasonOf(status, bodyOf(it, status)) } ?: error.message.orEmpty())
    }
  }

  /**
   * tus PATCH replies carry no body for the client library to read, so an empty PATCH at the end
   * asks for the filed take's state: the computer answers it with its path and SHA-256.
   */
  private fun proof(url: URL, offset: Long): TusOutcome {
    val connection = (url.openConnection() as HttpURLConnection).apply {
      requestMethod = "PATCH"
      connectTimeout = CONNECT_TIMEOUT_MS
      readTimeout = READ_TIMEOUT_MS
      doOutput = true
      setFixedLengthStreamingMode(0)
      setRequestProperty("Tus-Resumable", TusClient.TUS_VERSION)
      setRequestProperty("Upload-Offset", offset.toString())
      setRequestProperty("Content-Type", "application/offset+octet-stream")
    }
    try {
      connection.outputStream.close()
      val status = connection.responseCode
      val body = bodyOf(connection, status)
      if (status !in 200..299) return TusOutcome.Refused(status, reasonOf(status, body))
      val state = runCatching { JSONObject(body) }.getOrNull() ?: return TusOutcome.Unsettled
      return TusOutcome.Settled(state)
    } finally {
      connection.disconnect()
    }
  }

  fun bodyOf(connection: HttpURLConnection, status: Int): String = runCatching {
    (if (status < 400) connection.inputStream else connection.errorStream)
      ?.bufferedReader()?.use { it.readText() }.orEmpty()
  }.getOrDefault("")

  /** The computer's own words when it sent any: JSON `{error}` or a short line of text. */
  fun reasonOf(status: Int, body: String): String {
    val reason = runCatching { JSONObject(body).optString("error") }.getOrNull()?.takeIf { it.isNotBlank() }
      ?: body.trim().take(200).takeIf { it.isNotBlank() && !it.startsWith("<") }
    return if (reason != null) "$reason (HTTP $status)" else "HTTP $status"
  }
}
