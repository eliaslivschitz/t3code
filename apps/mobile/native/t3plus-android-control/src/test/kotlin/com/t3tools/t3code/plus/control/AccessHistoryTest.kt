package com.t3tools.t3code.plus.control

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AccessHistoryTest {
    private val context: Context = RuntimeEnvironment.getApplication()

    @Before
    fun clearHistory() {
        AccessHistory.clear(context)
    }

    @Test
    fun successfulMediaReadsAreRecordedNewestFirstAndCapped() {
        val media = query("android.permission.READ_MEDIA_IMAGES")
        val prefix = "delegated:" + "a".repeat(80)
        repeat(AccessHistory.MAX + 3) { index ->
            val caller = ControlConsent.CallerInfo.fromJson(
                JSONObject()
                    .put("threadId", "$prefix-$index")
                    .put("threadTitle", "Thread $index")
                    .put("environmentId", "env-a"),
            )
            AccessHistory.noteSuccess(context, media, ok(), caller)
        }
        val entries = JSONArray(AccessHistory.snapshot(context))
        assertEquals(AccessHistory.MAX, entries.length())
        assertEquals("media", entries.getJSONObject(0).getString("kind"))
        assertTrue(entries.getJSONObject(0).getString("id").isNotEmpty())
        assertEquals("$prefix-${AccessHistory.MAX + 2}", entries.getJSONObject(0).getString("threadId"))
        assertEquals("env-a", entries.getJSONObject(0).getString("environmentId"))
        assertEquals("Thread ${AccessHistory.MAX + 2}", entries.getJSONObject(0).getString("threadTitle"))
        assertEquals("Thread 3", entries.getJSONObject(AccessHistory.MAX - 1).getString("threadTitle"))
    }

    @Test
    fun failedReadsAndAppFilesAreLeftOut() {
        AccessHistory.noteSuccess(context, query("android.permission.READ_CONTACTS"), error(), null)
        AccessHistory.noteSuccess(
            context,
            AndroidBridge.Files("1", "read", JSONObject().put("path", "app:/notes.txt")),
            ok(),
            null,
        )
        AccessHistory.noteSuccess(
            context,
            AndroidBridge.Health("1", listOf("steps"), 7),
            AndroidBridge.ok("1", JSONObject().put("allowed", JSONArray())),
            null,
        )
        assertEquals(0, JSONArray(AccessHistory.snapshot(context)).length())
        assertNull(AccessHistory.kindFor(query("android.permission.READ_SMS"), error()))
    }

    @Test
    fun permissionKindsMatchTheActionThatRan() {
        assertEquals("contacts", AccessHistory.kindFor(query("android.permission.READ_CONTACTS"), ok()))
        assertEquals("calendar", AccessHistory.kindFor(query("android.permission.READ_CALENDAR"), ok()))
        assertEquals("messages", AccessHistory.kindFor(query("android.permission.READ_SMS"), ok()))
        assertEquals("call_log", AccessHistory.kindFor(query("android.permission.READ_CALL_LOG"), ok()))
        assertEquals("media", AccessHistory.kindFor(query("android.permission.READ_EXTERNAL_STORAGE"), ok()))
        assertEquals("location", AccessHistory.kindFor(AndroidBridge.Location("1"), ok()))
        assertEquals(
            "health",
            AccessHistory.kindFor(
                AndroidBridge.Health("1", listOf("steps"), 7),
                AndroidBridge.ok("1", JSONObject().put("allowed", JSONArray().put("steps"))),
            ),
        )
        assertEquals("notifications", AccessHistory.kindFor(AndroidBridge.Notifications("1", 10), ok()))
        assertEquals(
            "files",
            AccessHistory.kindFor(
                AndroidBridge.Files("1", "list", JSONObject().put("path", "/sdcard/Download")),
                ok(),
            ),
        )
        assertEquals(
            "clipboard",
            AccessHistory.kindFor(AndroidBridge.DeviceAction("1", "clipboard_read", JSONObject()), ok()),
        )
        assertEquals(
            "calendar_write",
            AccessHistory.kindFor(AndroidBridge.DeviceAction("1", "create_calendar_event", JSONObject()), ok()),
        )
        assertTrue(AccessHistory.kindFor(AndroidBridge.DeviceAction("1", "set_volume", JSONObject()), ok()) == null)
    }

    private fun query(permission: String) =
        AndroidBridge.Query("1", "content://media/external/images/media", permission, null, null, emptyList(), null, 10)

    private fun ok() = AndroidBridge.ok("1", JSONObject())

    private fun error() = AndroidBridge.error("1", "denied")
}
