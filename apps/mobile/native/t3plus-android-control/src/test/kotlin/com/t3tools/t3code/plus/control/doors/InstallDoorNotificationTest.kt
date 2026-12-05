package com.t3tools.t3code.plus.control.doors

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertThrows
import com.t3tools.t3code.plus.control.LitePairGate
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33])
class InstallDoorNotificationTest {
    private val app: Application get() = RuntimeEnvironment.getApplication()
    private val manager: NotificationManager get() = app.getSystemService(NotificationManager::class.java)

    @Test
    fun replacesTheNotificationAndPointsToTheExactNewApk() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        shadowOf(manager).setNotificationsEnabled(true)
        assertTrue(InstallDoor(app).postReadyNotification(updateUri("first.apk")))
        assertTrue(InstallDoor(app).postReadyNotification(updateUri("second.apk")))

        val actions = manager.activeNotifications.single().notification.actions
        assertEquals(2, actions.size)
        val settings = shadowOf(actions[0].actionIntent).savedIntent
        assertTrue(settings.action == Settings.ACTION_SECURITY_SETTINGS || settings.action == Settings.ACTION_SETTINGS)
        val install = shadowOf(actions[1].actionIntent).savedIntent
        assertEquals(Intent.ACTION_VIEW, install.action)
        assertEquals("application/vnd.android.package-archive", install.type)
        assertEquals(updateUri("second.apk"), install.data)
        assertTrue(install.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
    }

    @Test
    fun liteKeepsItsOwnNotificationAndInstallerUri() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        shadowOf(manager).setNotificationsEnabled(true)
        val door = InstallDoor(app)
        assertTrue(door.postReadyNotification(updateUri("plus.apk")))
        assertTrue(door.postReadyNotification(updateUri("lite.apk"), lite = true))
        val lite = manager.activeNotifications.single { it.tag == "lite-apk-updates" }.notification
        assertEquals(2, lite.actions.size)
        assertEquals(updateUri("lite.apk"), shadowOf(lite.actions[1].actionIntent).savedIntent.data)
        assertEquals(2, manager.activeNotifications.size)
    }

    @Test
    fun rejectsCrossVariantWrongSignerAndStaleLiteApks() {
        val lite = LitePairGate.PACKAGE
        val signer = setOf(LitePairGate.CERT_SHA256)
        verifyLiteApk(lite, signer, version = 14, installedVersion = 13)
        assertThrows(FilesDoor.Failure::class.java) { verifyLiteApk("com.t3tools.t3code.plus", signer, 14, 13) }
        assertThrows(FilesDoor.Failure::class.java) { verifyLiteApk(lite, setOf("wrong"), 14, 13) }
        assertThrows(FilesDoor.Failure::class.java) { verifyLiteApk(lite, emptySet(), 14, 13) }
        assertThrows(FilesDoor.Failure::class.java) { verifyLiteApk(lite, signer, 13, 13) }
        assertThrows(FilesDoor.Failure::class.java) { verifyLiteApk(lite, signer, 12, 13) }
    }

    @Test
    fun requiresPrivateApkPathDigestAndAnInstalledLiteBeforeStaging() {
        val door = InstallDoor(app)
        val offer = JSONObject().put("apkTarget", "lite").put("path", "cache:/incoming-lite.apk")
        assertThrows(IllegalArgumentException::class.java) {
            runBlocking { door.handle(offer, null) }
        }
        offer.put("sha256", "a".repeat(64))
        val failure = assertThrows(FilesDoor.Failure::class.java) {
            runBlocking { door.handle(offer, null) }
        }
        assertTrue(failure.message.orEmpty().contains("before requesting an update"))
        for (badSource in listOf(
            JSONObject().put("url", "https://fixture.invalid/lite.apk"),
            JSONObject().put("path", "/sdcard/Download/Lite.apk"),
            JSONObject().put("path", "cache:/lite.t3update"),
        )) {
            badSource.put("apkTarget", "lite").put("sha256", "a".repeat(64))
            assertThrows(IllegalArgumentException::class.java) {
                runBlocking { door.handle(badSource, null) }
            }
        }
    }

    private fun updateUri(name: String): Uri = Uri.parse("content://${app.packageName}.updates/updates/$name")

    @Test
    fun reportsDisabledNotificationsWithoutPosting() {
        shadowOf(manager).setNotificationsEnabled(false)
        assertFalse(InstallDoor(app).postReadyNotification(updateUri("unused.apk")))
        assertTrue(manager.activeNotifications.isEmpty())
    }
}
