package com.t3tools.t3code.plus.control

import android.view.Choreographer
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.ReactContext
import com.facebook.react.modules.core.ReactChoreographer
import com.facebook.react.modules.core.TimingModule
import java.util.concurrent.atomic.AtomicBoolean

internal object ThreadSyncTimers {
    // Choreographer vsync stops when the screen is off, and React Native timers are
    // posted on that callback, so websocket pings freeze unless something else drives them.
    fun pulse(reactContext: ReactContext): Boolean {
        val manager = timerManager(reactContext) ?: return false
        val paused = readField(manager, "isPaused") as? AtomicBoolean
        val runningTasks = readField(manager, "isRunningTasks") as? AtomicBoolean
        if (paused?.get() == true && runningTasks?.get() != true) return false
        val callback = readField(manager, "timerFrameCallback") as? Choreographer.FrameCallback ?: return false
        // doFrame queues itself again and the choreographer runs each queued entry once, so a
        // manual call would leave a second permanent chain. Only drive a callback that is
        // already queued, and take our duplicate back out.
        if (readField(manager, "frameCallbackPosted") as? Boolean != true) return false
        return try {
            callback.doFrame(System.nanoTime())
            ReactChoreographer.getInstance().removeFrameCallback(ReactChoreographer.CallbackType.TIMERS_EVENTS, callback)
            true
        } catch (_: RuntimeException) {
            false
        }
    }

    private fun timerManager(reactContext: ReactContext): Any? {
        val timing = reactContext.getNativeModule(TimingModule::class.java)
        if (timing != null) {
            readField(timing, "javaTimerManager")?.let { return it }
        }
        val host = (reactContext.applicationContext as? ReactApplication)?.reactHost ?: return null
        val instance = readField(host, "reactInstance") ?: return null
        return readField(instance, "javaTimerManager")
    }

    private fun readField(target: Any, name: String): Any? {
        var type: Class<*>? = target.javaClass
        while (type != null) {
            try {
                val field = type.getDeclaredField(name)
                field.isAccessible = true
                return field.get(target)
            } catch (_: NoSuchFieldException) {
                type = type.superclass
            } catch (_: RuntimeException) {
                return null
            }
        }
        return null
    }
}
