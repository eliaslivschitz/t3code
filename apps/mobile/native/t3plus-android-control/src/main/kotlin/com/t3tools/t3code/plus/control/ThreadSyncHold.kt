package com.t3tools.t3code.plus.control

internal object ThreadSyncHold {
    const val PULSE_MS = 5_000L

    fun isHolding(running: Boolean, lastPulseAtMs: Long, nowMs: Long): Boolean {
        if (!running || lastPulseAtMs <= 0L) return false
        return nowMs - lastPulseAtMs < PULSE_MS * 3
    }
}
