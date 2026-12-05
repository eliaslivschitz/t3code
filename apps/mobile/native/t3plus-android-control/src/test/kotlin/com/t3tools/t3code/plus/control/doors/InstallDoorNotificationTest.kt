package com.t3tools.t3code.plus.control.doors

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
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

    private fun updateUri(name: String): Uri = Uri.parse("content://${app.packageName}.updates/updates/$name")

    @Test
    fun reportsDisabledNotificationsWithoutPosting() {
        shadowOf(manager).setNotificationsEnabled(false)
        assertFalse(InstallDoor(app).postReadyNotification(updateUri("unused.apk")))
        assertTrue(manager.activeNotifications.isEmpty())
    }
}
