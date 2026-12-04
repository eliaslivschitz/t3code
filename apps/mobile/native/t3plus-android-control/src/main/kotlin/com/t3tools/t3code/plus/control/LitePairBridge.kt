package com.t3tools.t3code.plus.control

import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.modules.core.DeviceEventManagerModule
import org.json.JSONObject

internal object LitePairBridge {
    const val EVENT = "t3LitePairRequest"

    private val ui = Handler(Looper.getMainLooper())
    private var generation = 0
    private var current: LitePairActivity? = null
    private var reactContext: ReactApplicationContext? = null

    fun attach(activity: LitePairActivity) {
        val previous = current
        generation += 1
        activity.ticket = generation
        activity.payload = JSONObject()
            .put("environmentId", activity.intent.getStringExtra(LitePairActivity.EXTRA_ENVIRONMENT) ?: "")
            .put("generation", generation)
            .toString()
        current = activity
        if (previous != null && previous !== activity) previous.settle(android.app.Activity.RESULT_CANCELED, "cancelled")
        dispatch()
    }

    fun detach(activity: LitePairActivity) {
        if (current === activity) current = null
    }

    fun setContext(context: ReactApplicationContext?) {
        reactContext = context
        if (context != null) dispatch()
    }

    fun pendingPayload(): String? = current?.payload

    fun complete(ticket: Int, url: String) {
        val activity = current ?: return
        if (activity.ticket != ticket) return
        if (!url.startsWith("https://") && !url.startsWith("http://")) {
            activity.settle(android.app.Activity.RESULT_CANCELED, "mint_failed")
            return
        }
        activity.settle(android.app.Activity.RESULT_OK, url = url)
    }

    fun fail(ticket: Int, reason: String) {
        val activity = current ?: return
        if (activity.ticket != ticket) return
        activity.settle(android.app.Activity.RESULT_CANCELED, reason.ifBlank { "mint_failed" })
    }

    private fun dispatch() {
        if (current?.payload == null || reactContext?.hasActiveReactInstance() != true) return
        ui.post {
            val payload = current?.payload ?: return@post
            val context = reactContext ?: return@post
            if (!context.hasActiveReactInstance()) return@post
            runCatching {
                context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit(EVENT, payload)
            }
        }
    }
}
