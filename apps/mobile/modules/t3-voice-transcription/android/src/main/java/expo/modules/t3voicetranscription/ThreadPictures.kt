package expo.modules.t3voicetranscription

import android.graphics.Bitmap
import android.text.InputType
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.TextView
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull

fun isPasswordInputType(inputType: Int): Boolean {
  val variation = inputType and InputType.TYPE_MASK_VARIATION
  return when (inputType and InputType.TYPE_MASK_CLASS) {
    InputType.TYPE_CLASS_TEXT ->
      variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
        variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD ||
        variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD
    InputType.TYPE_CLASS_NUMBER -> variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
    else -> false
  }
}

private const val FIND_PASSWORD =
  "[...document.querySelectorAll('input[type=password]')].some((field) => field.getClientRects().length > 0)"

/** Null when a web page in the window does not answer. Call it on the main thread. */
internal suspend fun showsPassword(window: View): Boolean? {
  val pages = mutableListOf<WebView>()
  fun search(view: View): Boolean {
    if (view.visibility != View.VISIBLE) return false
    if (view is TextView && isPasswordInputType(view.inputType)) return true
    if (view is WebView) pages += view
    return view is ViewGroup && (0 until view.childCount).any { search(view.getChildAt(it)) }
  }
  if (search(window)) return true
  for (page in pages) {
    val answer = withTimeoutOrNull(500) {
      suspendCancellableCoroutine { result ->
        page.evaluateJavascript(FIND_PASSWORD) { if (result.isActive) result.resume(it) }
      }
    }
    if (answer != "false") return if (answer == "true") true else null
  }
  return false
}

/**
 * The pictures of one thread dictation. Whoever draws the button takes the picture, so this knows
 * only where it goes and when it was taken.
 */
class ThreadPictures internal constructor(
  private val directory: File,
  room: Int,
  private val send: (String, Map<String, Any>) -> Unit,
) {
  private val room = AtomicInteger(room)
  @Volatile private var closed = false
  /** The last picture is told before `close` returns, or not at all. */
  private val lock = Any()

  val hasRoom: Boolean get() = !closed && room.get() > 0

  internal fun close() = synchronized(lock) {
    closed = true
  }

  fun begin(atMillis: Long, held: Boolean) = Picture(atMillis, held)

  inner class Picture internal constructor(private val atMillis: Long, private val held: Boolean) {
    private val id = UUID.randomUUID().toString()
    private var releasedAtMillis: Long? = null
    private var sent = false

    /** Writes the file, so call it away from the main thread. False when nothing was added. */
    fun save(bitmap: Bitmap): Boolean {
      if (!hasRoom) return false
      val file = File(directory, "$id-screenshot.jpg")
      val written = try {
        directory.mkdirs()
        file.outputStream().use { fit(bitmap).compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, it) }
      } catch (_: IOException) {
        false
      }
      synchronized(lock) {
        if (!written || closed) {
          file.delete()
          return false
        }
        room.decrementAndGet()
        sent = true
        send("onThreadPicture", mapOf(
          "picture" to id,
          "uri" to android.net.Uri.fromFile(file).toString(),
          "sizeBytes" to file.length(),
          "atMillis" to atMillis,
          "held" to held,
        ))
        releasedAtMillis?.let(::sendRelease)
      }
      return true
    }

    /** The end of a hold. It can come before the picture is saved. */
    fun release(atMillis: Long) = synchronized(lock) {
      if (!held || releasedAtMillis != null) return
      releasedAtMillis = atMillis
      if (sent) sendRelease(atMillis)
    }

    private fun sendRelease(atMillis: Long) =
      send("onThreadPictureReleased", mapOf("picture" to id, "atMillis" to atMillis))
  }

  private fun fit(bitmap: Bitmap): Bitmap {
    val scale = MAX_EDGE / maxOf(bitmap.width, bitmap.height).toFloat()
    if (scale >= 1f) return bitmap
    return Bitmap.createScaledBitmap(
      bitmap, maxOf(1, (bitmap.width * scale).toInt()), maxOf(1, (bitmap.height * scale).toInt()), true)
  }

  private companion object {
    // The same limit as IMAGE_ATTACHMENT_MAX_EDGE in client-runtime.
    const val MAX_EDGE = 2000f
    const val JPEG_QUALITY = 90
  }
}
