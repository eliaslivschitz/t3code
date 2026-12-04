package com.t3tools.t3code.plus.control

import android.os.Bundle
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

internal object LitePairBridge {
    @Volatile private var host: ReactApplicationContext? = null
    private val pending = ConcurrentHashMap<String, CompletableFuture<Bundle>>()

    fun setHost(context: ReactApplicationContext?) {
        host = context
        if (context == null) pending.values.forEach { it.complete(error("not_connected")) }
    }

    // ContentProvider.call runs on a Binder worker. JS and native module queues stay free to answer.
    fun request(request: String): Bundle {
        val id = UUID.randomUUID().toString()
        val reply = CompletableFuture<Bundle>()
        pending[id] = reply
        try {
            val context = host ?: return error("not_connected")
            if (!context.hasActiveReactInstance()) return error("not_connected")
            context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit("t3LiteConnection", Arguments.createMap().apply {
                    putString("id", id)
                    putString("request", request)
                })
            return reply.get(15, TimeUnit.SECONDS)
        } catch (_: TimeoutException) {
            return error("timeout")
        } finally {
            pending.remove(id)
        }
    }

    fun complete(id: String, response: String?, reason: String?) {
        pending[id]?.complete(if (response == null) error(reason ?: "failed")
            else Bundle().apply { putString("response", response) })
    }

    private fun error(reason: String) = Bundle().apply { putString("error", reason) }
}
