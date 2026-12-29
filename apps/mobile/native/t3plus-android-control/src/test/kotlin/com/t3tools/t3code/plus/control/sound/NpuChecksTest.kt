package com.t3tools.t3code.plus.control.sound

import android.app.ActivityManager.RunningAppProcessInfo
import android.app.ApplicationExitInfo
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class NpuChecksTest {
    @get:Rule
    val folder = TemporaryFolder()

    private fun checks(build: String = "1", broke: Boolean = true) = NpuChecks(folder.root, build, 7) { _, _ -> broke }

    private fun NpuChecks.passed() = all().getJSONObject("model").getBoolean("passed")

    private fun marks() = folder.root.list().orEmpty().filter { it.endsWith(".npu.open") }

    @Test
    fun aPassCountsOnlyForTheAppAndSystemThatItWasFoundWith() {
        checks("1").put("model", JSONObject().put("passed", true))
        assertTrue(checks("1").passed())
        assertEquals(0, checks("2").all().length())
    }

    @Test
    fun aModelIsMarkedUntilTheLastStreamLetsGoOfIt() {
        val checks = checks()
        checks.put("model", JSONObject().put("passed", true))
        checks.hold("model", "dictation")
        checks.hold("model", "studio")
        checks.release("model", "dictation")
        assertEquals(listOf("model.npu.open"), marks())
        // Another page of the same app asks meanwhile, and nothing has broken down.
        assertTrue(checks().passed())
        checks.release("model", "studio")
        assertEquals(emptyList<String>(), marks())
    }

    @Test
    fun onlyAnAppThatBrokeDownWithTheModelOpenLosesItsPass() {
        checks().put("model", JSONObject().put("passed", true))
        val mark = File(folder.root, "model.npu.open")

        mark.writeText("another-run 5")
        assertTrue(checks(broke = false).passed())
        assertFalse(mark.exists())

        mark.writeText("another-run 5")
        assertFalse(checks(broke = true).passed())
        assertFalse(mark.exists())
        assertFalse(checks(broke = false).passed())
    }

    @Test
    fun aClosedAppIsNoBreakdown() {
        val seen = RunningAppProcessInfo.IMPORTANCE_FOREGROUND
        val recording = RunningAppProcessInfo.IMPORTANCE_FOREGROUND_SERVICE
        val unseen = RunningAppProcessInfo.IMPORTANCE_CACHED
        assertTrue(NpuChecks.isBreakdown(ApplicationExitInfo.REASON_CRASH_NATIVE, unseen))
        assertTrue(NpuChecks.isBreakdown(ApplicationExitInfo.REASON_LOW_MEMORY, recording))
        assertFalse(NpuChecks.isBreakdown(ApplicationExitInfo.REASON_LOW_MEMORY, unseen))
        assertFalse(NpuChecks.isBreakdown(ApplicationExitInfo.REASON_USER_REQUESTED, seen))
    }
}
