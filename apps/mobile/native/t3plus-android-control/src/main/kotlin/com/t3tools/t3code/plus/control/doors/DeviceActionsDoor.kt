package com.t3tools.t3code.plus.control.doors

import android.Manifest
import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.provider.AlarmClock
import android.provider.CalendarContract
import android.provider.Settings

import com.t3tools.t3code.plus.control.AndroidBridge
import com.t3tools.t3code.plus.control.R
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.util.TimeZone

class DeviceActionsDoor(private val context: Context) {
    data class ActionOutcome(val payload: JSONObject, val toastMessage: String? = null)

    private fun isGranted(permission: String) =
        context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    suspend fun execute(r: AndroidBridge.DeviceAction): Result<ActionOutcome> {
        val p = r.params
        return when (r.action) {
            "set_alarm" -> setAlarm(p)
            "set_timer" -> setTimer(p)
            "set_brightness" -> setBrightness(p)
            "set_volume" -> setVolume(p)
            "flashlight" -> setFlashlight(p)
            "clipboard_read" -> readClipboard()
            "clipboard_write" -> writeClipboard(p)
            "create_calendar_event" -> createCalendarEvent(p)

            "call" -> placeCall(p)
            else -> Result.failure(IllegalArgumentException("Unknown deviceAction \"${r.action}\""))
        }
    }

    private fun setAlarm(p: JSONObject): Result<ActionOutcome> {
        if (!p.has("hour") || p.isNull("hour")) {
            return Result.failure(IllegalArgumentException("params.hour (0-23) is required"))
        }
        val hour = p.optInt("hour", -1)
        val minute = if (p.has("minute") && !p.isNull("minute")) p.optInt("minute", 0) else 0
        if (hour !in 0..23 || minute !in 0..59) {
            return Result.failure(IllegalArgumentException("hour must be 0..23 and minute must be 0..59"))
        }
        val message = p.optString("message").takeIf { !p.isNull("message") && it.isNotBlank() }
        val skipUi = p.optBoolean("skipUi", true)
        val intent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
            putExtra(AlarmClock.EXTRA_HOUR, hour)
            putExtra(AlarmClock.EXTRA_MINUTES, minute)
            if (message != null) putExtra(AlarmClock.EXTRA_MESSAGE, message)
            putExtra(AlarmClock.EXTRA_SKIP_UI, skipUi)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return runCatching {
            context.startActivity(intent)
            ActionOutcome(
                JSONObject()
                    .put("action", "set_alarm")
                    .put("hour", hour)
                    .put("minute", minute)
                    .put("message", message ?: JSONObject.NULL)
                    .put("skipUi", skipUi),
            )
        }
    }

    private fun setTimer(p: JSONObject): Result<ActionOutcome> {
        if (!p.has("seconds") || p.isNull("seconds")) {
            return Result.failure(IllegalArgumentException("params.seconds (> 0) is required"))
        }
        val seconds = p.optInt("seconds", -1)
        if (seconds !in 1..86400) {
            return Result.failure(IllegalArgumentException("params.seconds must be between 1 and 86400"))
        }
        val message = p.optString("message").takeIf { !p.isNull("message") && it.isNotBlank() }
        val skipUi = p.optBoolean("skipUi", true)
        val intent = Intent(AlarmClock.ACTION_SET_TIMER).apply {
            putExtra(AlarmClock.EXTRA_LENGTH, seconds)
            if (message != null) putExtra(AlarmClock.EXTRA_MESSAGE, message)
            putExtra(AlarmClock.EXTRA_SKIP_UI, skipUi)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return runCatching {
            context.startActivity(intent)
            ActionOutcome(
                JSONObject()
                    .put("action", "set_timer")
                    .put("seconds", seconds)
                    .put("message", message ?: JSONObject.NULL)
                    .put("skipUi", skipUi),
            )
        }
    }

    private fun setBrightness(p: JSONObject): Result<ActionOutcome> {
        if (!Settings.System.canWrite(context)) {
            return Result.failure(IllegalStateException("Modify system settings permission (writeSettings) is required"))
        }
        val hasAuto = p.has("auto") && !p.isNull("auto")
        val hasLevel = p.has("level") && !p.isNull("level")
        if (!hasAuto && !hasLevel) {
            return Result.failure(IllegalArgumentException("Provide params.level (0-100) or params.auto (boolean)"))
        }
        val auto = if (hasAuto) p.optBoolean("auto") else null
        val level = if (hasLevel) p.optInt("level", -1) else null
        if (level != null && level !in 0..100) {
            return Result.failure(IllegalArgumentException("params.level must be between 0 and 100"))
        }
        return runCatching {
            if (auto == true) {
                Settings.System.putInt(
                    context.contentResolver,
                    Settings.System.SCREEN_BRIGHTNESS_MODE,
                    Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC,
                )
            } else if (level != null) {
                Settings.System.putInt(
                    context.contentResolver,
                    Settings.System.SCREEN_BRIGHTNESS_MODE,
                    Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL,
                )
                val raw = ((level * 255 + 50) / 100).coerceIn(1, 255)
                Settings.System.putInt(context.contentResolver, Settings.System.SCREEN_BRIGHTNESS, raw)
            } else {
                Settings.System.putInt(
                    context.contentResolver,
                    Settings.System.SCREEN_BRIGHTNESS_MODE,
                    Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL,
                )
            }
            ActionOutcome(
                JSONObject()
                    .put("action", "set_brightness")
                    .put("level", level ?: JSONObject.NULL)
                    .put("auto", auto ?: false),
            )
        }
    }

    private fun setVolume(p: JSONObject): Result<ActionOutcome> {
        val streamName = p.optString("stream").ifEmpty { "media" }
        val streamType = when (streamName.lowercase()) {
            "media", "music" -> AudioManager.STREAM_MUSIC
            "ring", "ringtone" -> AudioManager.STREAM_RING
            "alarm" -> AudioManager.STREAM_ALARM
            "notification", "notifications" -> AudioManager.STREAM_NOTIFICATION
            "voice", "call", "voice_call" -> AudioManager.STREAM_VOICE_CALL
            else -> return Result.failure(
                IllegalArgumentException("Unknown stream \"$streamName\". Use media, ring, alarm, notification, or voice"),
            )
        }
        if (!p.has("level") || p.isNull("level")) {
            return Result.failure(IllegalArgumentException("params.level (0-100) is required"))
        }
        val level = p.optInt("level", -1)
        if (level !in 0..100) {
            return Result.failure(IllegalArgumentException("params.level must be between 0 and 100"))
        }
        val showUi = p.optBoolean("showUi", false)
        val am = context.getSystemService(AudioManager::class.java)
            ?: return Result.failure(IllegalStateException("AudioManager unavailable"))
        val maxVol = am.getStreamMaxVolume(streamType).coerceAtLeast(1)
        val minVol = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) am.getStreamMinVolume(streamType) else 0
        val target = (((level * maxVol) + 50) / 100).coerceIn(minVol, maxVol)
        return try {
            am.setStreamVolume(streamType, target, if (showUi) AudioManager.FLAG_SHOW_UI else 0)
            Result.success(
                ActionOutcome(
                    JSONObject()
                        .put("action", "set_volume")
                        .put("stream", streamName)
                        .put("level", level)
                        .put("index", target)
                        .put("maxIndex", maxVol),
                ),
            )
        } catch (e: SecurityException) {
            Result.failure(SecurityException("Android Do Not Disturb prevented changing $streamName volume: ${e.message}", e))
        }
    }

    private fun setFlashlight(p: JSONObject): Result<ActionOutcome> {
        if (!p.has("enabled") || p.isNull("enabled")) {
            return Result.failure(IllegalArgumentException("params.enabled (boolean) is required"))
        }
        val enabled = p.optBoolean("enabled")
        val cm = context.getSystemService(CameraManager::class.java)
            ?: return Result.failure(IllegalStateException("CameraManager unavailable"))
        return runCatching {
            val ids = cm.cameraIdList
            val backFlash = ids.firstOrNull { cid ->
                val c = cm.getCameraCharacteristics(cid)
                c.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true &&
                    c.get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_BACK
            }
            val camId = backFlash ?: ids.firstOrNull { cid ->
                cm.getCameraCharacteristics(cid).get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
            } ?: error("No camera flashlight found on this device")
            cm.setTorchMode(camId, enabled)
            ActionOutcome(
                JSONObject()
                    .put("action", "flashlight")
                    .put("enabled", enabled)
                    .put("cameraId", camId),
            )
        }
    }

    private fun readClipboard(): Result<ActionOutcome> {
        val cm = context.getSystemService(ClipboardManager::class.java)
            ?: return Result.failure(IllegalStateException("ClipboardManager unavailable"))
        return runCatching {
            val clip = cm.primaryClip
            val text = if (clip != null && clip.itemCount > 0) {
                clip.getItemAt(0).coerceToText(context)?.toString().orEmpty()
            } else {
                ""
            }
            ActionOutcome(
                JSONObject()
                    .put("action", "clipboard_read")
                    .put("hasClip", clip != null && clip.itemCount > 0)
                    .put("text", text),
            )
        }
    }

    private fun writeClipboard(p: JSONObject): Result<ActionOutcome> {
        if (!p.has("text") || p.isNull("text")) {
            return Result.failure(IllegalArgumentException("params.text is required"))
        }
        val text = p.optString("text")
        val cm = context.getSystemService(ClipboardManager::class.java)
            ?: return Result.failure(IllegalStateException("ClipboardManager unavailable"))
        return runCatching {
            cm.setPrimaryClip(ClipData.newPlainText("T3Code+", text))
            ActionOutcome(
                JSONObject()
                    .put("action", "clipboard_write")
                    .put("length", text.length),
            )
        }
    }

    @SuppressLint("MissingPermission")
    private suspend fun createCalendarEvent(p: JSONObject): Result<ActionOutcome> {
        if (!isGranted(Manifest.permission.READ_CALENDAR) || !isGranted(Manifest.permission.WRITE_CALENDAR)) {
            return Result.failure(IllegalStateException("Calendar permission is not granted for T3Code+"))
        }
        val title = p.optString("title").takeIf { !p.isNull("title") && it.isNotBlank() }
            ?: return Result.failure(IllegalArgumentException("params.title is required"))
        val startMs = p.optLong("startMs", 0L)
        if (startMs <= 0L) {
            return Result.failure(IllegalArgumentException("params.startMs (epoch milliseconds) is required"))
        }
        val endMs = if (p.has("endMs") && !p.isNull("endMs")) p.optLong("endMs", 0L) else startMs + 60 * 60 * 1000L
        if (endMs <= startMs) {
            return Result.failure(IllegalArgumentException("params.endMs must be after startMs"))
        }
        val description = p.optString("description").takeIf { !p.isNull("description") && it.isNotBlank() }
        val location = p.optString("location").takeIf { !p.isNull("location") && it.isNotBlank() }
        val requestedCalendarId = if (p.has("calendarId") && !p.isNull("calendarId")) p.optLong("calendarId", -1L) else -1L

        return withContext(Dispatchers.IO) {
            runCatching {
                val calId = if (requestedCalendarId > 0L) requestedCalendarId else findWritableCalendarId()
                    ?: error("No writable calendar found on this phone")
                val values = ContentValues().apply {
                    put(CalendarContract.Events.CALENDAR_ID, calId)
                    put(CalendarContract.Events.TITLE, title)
                    put(CalendarContract.Events.DTSTART, startMs)
                    put(CalendarContract.Events.DTEND, endMs)
                    put(CalendarContract.Events.EVENT_TIMEZONE, TimeZone.getDefault().id)
                    if (description != null) put(CalendarContract.Events.DESCRIPTION, description)
                    if (location != null) put(CalendarContract.Events.EVENT_LOCATION, location)
                }
                val uri = context.contentResolver.insert(CalendarContract.Events.CONTENT_URI, values)
                    ?: error("Android refused to create calendar event")
                val eventId = uri.lastPathSegment?.toLongOrNull()
                ActionOutcome(
                    JSONObject()
                        .put("action", "create_calendar_event")
                        .put("eventId", eventId ?: uri.toString())
                        .put("calendarId", calId)
                        .put("title", title)
                        .put("startMs", startMs)
                        .put("endMs", endMs),
                    toastMessage = context.getString(R.string.calendar_event_added_toast),
                )
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun findWritableCalendarId(): Long? {
        val projection = arrayOf(
            CalendarContract.Calendars._ID,
            CalendarContract.Calendars.IS_PRIMARY,
            CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL,
        )
        val selection = "${CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL} >= ?"
        val selectionArgs = arrayOf(CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR.toString())
        context.contentResolver.query(
            CalendarContract.Calendars.CONTENT_URI,
            projection,
            selection,
            selectionArgs,
            "${CalendarContract.Calendars.IS_PRIMARY} DESC",
        )?.use { cursor ->
            if (cursor.moveToFirst()) return cursor.getLong(0)
        }
        return null
    }


    @SuppressLint("MissingPermission")
    private fun placeCall(p: JSONObject): Result<ActionOutcome> {
        val number = p.optString("number").takeIf { !p.isNull("number") && it.isNotBlank() }?.trim()
            ?: return Result.failure(IllegalArgumentException("params.number is required"))
        val direct = p.optBoolean("direct", false)
        val telUri = Uri.fromParts("tel", number, null)
        if (direct && !isGranted(Manifest.permission.CALL_PHONE)) {
            return Result.failure(IllegalStateException("CALL_PHONE permission is not granted for T3Code+"))
        }
        val intent = Intent(if (direct) Intent.ACTION_CALL else Intent.ACTION_DIAL, telUri)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return runCatching {
            context.startActivity(intent)
            ActionOutcome(JSONObject().put("action", "call").put("number", number).put("direct", direct))
        }
    }
}
