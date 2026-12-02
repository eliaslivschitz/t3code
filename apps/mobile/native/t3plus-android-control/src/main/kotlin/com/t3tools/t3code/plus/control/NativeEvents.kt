package com.t3tools.t3code.plus.control

import android.os.Handler
import android.os.Looper
import com.t3tools.t3code.plus.control.webview.BbWebViewHost
import org.json.JSONArray
import org.json.JSONObject

object NativeEvents {
    private const val CAPACITY = 100
    private val mainHandler by lazy { Handler(Looper.getMainLooper()) }
    private val buffer = ArrayDeque<JSONObject>()
    private var seq = 0L

    fun emit(event: String, detail: JSONObject = JSONObject()) {
        val payload = synchronized(this) {
            seq += 1
            val e = record(event, detail, seq, System.currentTimeMillis())
            buffer.addLast(e)
            while (buffer.size > CAPACITY) buffer.removeFirst()
            e.toString()
        }
        mainHandler.post { BbWebViewHost.broadcastEvent("bbplus:$event", payload) }
    }

    fun record(event: String, detail: JSONObject, seq: Long, atMs: Long): JSONObject {
        val e = JSONObject(detail.toString())
        if (!e.has("type")) e.put("type", event)
        return e.put("event", event).put("seq", seq).put("atMs", atMs)
    }

    fun since(after: Long): JSONObject = synchronized(this) {
        JSONObject()
            .put("events", JSONArray(buffer.filter { it.optLong("seq") > after }))
            .put("last", seq)
    }
}
