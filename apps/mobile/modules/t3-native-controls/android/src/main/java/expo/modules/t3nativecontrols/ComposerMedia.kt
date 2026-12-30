package expo.modules.t3nativecontrols

import android.content.ContentResolver
import android.content.ContentUris
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.provider.MediaStore.Files.FileColumns
import android.provider.MediaStore.MediaColumns
import androidx.annotation.RequiresApi

private const val PAGE_SIZE = 60

// One page of the gallery, newest added first. Reads MediaStore rows only, never the files.
@RequiresApi(Build.VERSION_CODES.Q)
internal fun listComposerMedia(
  context: Context,
  filter: String,
  includeVideos: Boolean,
  beforeId: String?
): List<Map<String, Any>> {
  val video = FileColumns.MEDIA_TYPE_VIDEO
  val types =
    if (includeVideos) "${FileColumns.MEDIA_TYPE_IMAGE}, $video"
    else "${FileColumns.MEDIA_TYPE_IMAGE}"
  val clauses = mutableListOf(
    "${FileColumns.MEDIA_TYPE} IN ($types)",
    "${MediaColumns.IS_PENDING} = 0"
  )
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
    clauses += "${MediaColumns.IS_TRASHED} = 0"
  }
  // Samsung saves screenshots in DCIM/Screenshots, other phones in Pictures/Screenshots.
  // WhatsApp folders sit under Android/media or the storage root, including Business.
  val path = MediaColumns.RELATIVE_PATH
  when (filter) {
    "all" -> Unit
    "screenshots" -> clauses += "($path LIKE 'Screenshots/%' OR $path LIKE '%/Screenshots/%')"
    "camera" -> clauses += "$path LIKE 'DCIM/Camera/%'"
    "whatsapp" -> clauses += "$path LIKE '%WhatsApp%'"
    "videos" -> clauses += "${FileColumns.MEDIA_TYPE} = $video"
    else -> error("Unknown media filter: $filter")
  }
  val args = mutableListOf<String>()
  if (beforeId != null) {
    clauses += "${MediaColumns._ID} < ?"
    args += requireNotNull(beforeId.toLongOrNull()) { "Invalid media id." }.toString()
  }

  val query = Bundle().apply {
    putString(ContentResolver.QUERY_ARG_SQL_SELECTION, clauses.joinToString(" AND "))
    putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, args.toTypedArray())
    putString(ContentResolver.QUERY_ARG_SQL_SORT_ORDER, "${MediaColumns._ID} DESC")
    putInt(ContentResolver.QUERY_ARG_LIMIT, PAGE_SIZE)
  }
  val projection = arrayOf(
    MediaColumns._ID,
    FileColumns.MEDIA_TYPE,
    MediaColumns.DISPLAY_NAME,
    MediaColumns.MIME_TYPE,
    MediaColumns.SIZE,
    MediaColumns.WIDTH,
    MediaColumns.HEIGHT,
    MediaColumns.DURATION
  )
  val volume = MediaStore.VOLUME_EXTERNAL
  val cursor = context.contentResolver.query(
    MediaStore.Files.getContentUri(volume),
    projection,
    query,
    null
  ) ?: error("The gallery is not available.")

  return cursor.use {
    val items = ArrayList<Map<String, Any>>(PAGE_SIZE)
    // Android 10 ignores the limit argument, so the loop bounds the page too.
    while (items.size < PAGE_SIZE && it.moveToNext()) {
      val id = it.getLong(0)
      val isVideo = it.getInt(1) == video
      val collection =
        if (isVideo) MediaStore.Video.Media.getContentUri(volume)
        else MediaStore.Images.Media.getContentUri(volume)
      items += mapOf(
        "id" to id.toString(),
        "uri" to ContentUris.withAppendedId(collection, id).toString(),
        "fileName" to (it.getString(2) ?: id.toString()),
        "mimeType" to (it.getString(3) ?: if (isVideo) "video/mp4" else "image/jpeg"),
        "type" to if (isVideo) "video" else "image",
        "fileSize" to it.getLong(4),
        "width" to it.getInt(5),
        "height" to it.getInt(6),
        "duration" to if (isVideo) it.getLong(7) else 0L
      )
    }
    items
  }
}
