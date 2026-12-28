package com.t3tools.t3code.plus.control

import android.app.Application
import android.app.Service
import android.os.PowerManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowPowerManager

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33])
class ThreadSyncHoldTest {
    @Test
    fun saverStopsTheWakeLockAndStickyRestartsWithoutChangingTheSwitch() {
        val app: Application = RuntimeEnvironment.getApplication()
        val power = shadowOf(app.getSystemService(PowerManager::class.java))
        ThreadSyncStore.setEnabled(app, true)
        val controller = Robolectric.buildService(ThreadSyncService::class.java).create()
        val service = controller.get()
        assertEquals(Service.START_STICKY, service.onStartCommand(null, 0, 1))
        val lock = checkNotNull(ShadowPowerManager.getLatestWakeLock())
        assertTrue(lock.isHeld)

        power.setIsPowerSaveMode(true)
        ThreadSyncService.reconcile(app)
        assertEquals(ThreadSyncService::class.java.name, shadowOf(app).nextStoppedService.component?.className)
        controller.destroy()
        assertFalse(lock.isHeld)
        val restart = Robolectric.buildService(ThreadSyncService::class.java).create()
        ThreadSyncService.reconcile(app)
        assertEquals(null, shadowOf(app).nextStoppedService)
        assertEquals(Service.START_NOT_STICKY, restart.get().onStartCommand(null, 0, 2))
        assertTrue(shadowOf(restart.get()).isLastForegroundNotificationAttached)
        assertTrue(shadowOf(restart.get()).isStoppedBySelf)
        assertFalse(lock.isHeld)
        restart.destroy()
        assertTrue(ThreadSyncStore.isEnabled(app))

        power.setIsPowerSaveMode(false)
        ThreadSyncService.reconcile(app)
        assertEquals(ThreadSyncService::class.java.name, shadowOf(app).nextStartedService.component?.className)
        ThreadSyncStore.setEnabled(app, false)
        ThreadSyncService.reconcile(app)
        assertEquals(null, shadowOf(app).nextStartedService)
    }

    @Test
    fun holdsOnlyWhilePulsesAreRecent() {
        assertFalse(ThreadSyncHold.isHolding(false, 1_000L, 1_000L))
        assertFalse(ThreadSyncHold.isHolding(true, 0L, 1_000L))
        assertTrue(ThreadSyncHold.isHolding(true, 1_000L, 1_000L + ThreadSyncHold.PULSE_MS))
        assertFalse(
            ThreadSyncHold.isHolding(true, 1_000L, 1_000L + ThreadSyncHold.PULSE_MS * 3),
        )
    }
}
