package com.t3tools.t3code.plus.control

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ThreadSyncHoldTest {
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
