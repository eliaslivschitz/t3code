package com.t3tools.t3code.plus.control

import android.Manifest
import android.app.Application
import android.app.role.RoleManager
import com.t3tools.t3code.plus.control.AgentReads.Kind
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AgentReadsTest {
    private val app: Application = RuntimeEnvironment.getApplication()

    private fun becomeAssistant() {
        shadowOf(app.getSystemService(RoleManager::class.java)).addHeldRole(RoleManager.ROLE_ASSISTANT)
        shadowOf(app).grantPermissions(Manifest.permission.READ_SMS, Manifest.permission.READ_CALL_LOG)
    }

    private fun reads() = Kind.entries.filter { AgentReads.allowed(app, it) }

    @Test
    fun theFirstStartKeepsWhatWasAllowedAndTheAssistantRoleAddsNothing() {
        shadowOf(app).grantPermissions(Manifest.permission.READ_SMS)
        AgentReads.settle(app)
        becomeAssistant()
        AgentReads.settle(app)
        assertEquals(listOf(Kind.MESSAGES), reads())
    }

    @Test
    fun aPhoneWhereT3IsAlreadyTheAssistantStartsOff() {
        becomeAssistant()
        AgentReads.settle(app)
        assertEquals(emptyList<Kind>(), reads())
    }

    @Test
    fun aPermissionGrantedLaterDoesNotTurnItOn() {
        AgentReads.settle(app)
        shadowOf(app).grantPermissions(Manifest.permission.READ_SMS)
        assertEquals(emptyList<Kind>(), reads())
        AgentReads.set(app, Kind.CALLS, true)
        assertEquals(listOf(Kind.CALLS), reads())
    }

    @Test
    fun aBackupDoesNotTurnItOnOnANewPhone() {
        AgentReads.set(app, Kind.MESSAGES, true)
        AgentReads.set(app, Kind.CALLS, true)
        val saved = app.dataDir.walk().filter { it.name.contains("agent_reads") }.toList()
        assertEquals(listOf(app.noBackupFilesDir), saved.map { it.parentFile })
        // What Android restores is everything but this folder.
        app.noBackupFilesDir.deleteRecursively()
        becomeAssistant()
        assertEquals(emptyList<Kind>(), reads())
    }

    @Test
    fun aBlockedReadNamesTheSettingAndNeverReachesAndroid() = runBlocking {
        becomeAssistant()
        val doors = PhoneDoors(app)
        for (uri in listOf("content://sms/inbox", "content://mms", "content://mms-sms/conversations", "content://call_log/calls")) {
            val query = AndroidBridge.parse(
                JSONObject().put("id", "1").put("method", "query").put("params", JSONObject().put("uri", uri)).toString(),
                setOf(Manifest.permission.READ_SMS, Manifest.permission.READ_CALL_LOG),
            ) as AndroidBridge.Query
            for (reply in listOf(PromptedDoors.query(app, doors, query), doors.query(query))) {
                val answer = JSONObject(reply)
                assertFalse(answer.getBoolean("ok"))
                assertTrue(answer.getString("error").contains("Permissions & privacy"))
            }
        }
        assertNull(AgentReads.refusal(app, Manifest.permission.READ_CONTACTS))
        AgentReads.set(app, Kind.MESSAGES, true)
        assertNull(AgentReads.refusal(app, Manifest.permission.READ_SMS))
    }
}
