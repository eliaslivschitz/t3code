package com.t3tools.t3code.plus.control

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

class FileChooserTrampolineActivity : ComponentActivity() {
    private var requestId: String? = null
    private var completed = false

    private val launcher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        completed = true
        val id = requestId
        val callback = if (id != null) pendingCallbacks.remove(id) else null
        runCatching {
            callback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
        }.onFailure { error ->
            BbLog.w("FileChooser", "Failed delivering file chooser result", error)
            runCatching { callback?.onReceiveValue(null) }
        }
        finish()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!InternalIntentAuth.verify(intent)) {
            finish()
            return
        }
        requestId = intent.getStringExtra(EXTRA_REQUEST_ID)
        val chooserIntent: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(EXTRA_CHOOSER_INTENT, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(EXTRA_CHOOSER_INTENT)
        }
        if (requestId == null || chooserIntent == null) {
            deliverNullAndFinish()
            return
        }
        if (savedInstanceState == null) {
            val started = runCatching { launcher.launch(chooserIntent) }.isSuccess
            if (!started) {
                deliverNullAndFinish()
            }
        }
    }

    private fun deliverNullAndFinish() {
        val id = requestId
        if (id != null) {
            pendingCallbacks.remove(id)?.let { cb ->
                runCatching { cb.onReceiveValue(null) }
            }
        }
        completed = true
        finish()
    }

    override fun onDestroy() {
        if (isFinishing && !completed) {
            val id = requestId
            if (id != null) {
                pendingCallbacks.remove(id)?.let { cb ->
                    runCatching { cb.onReceiveValue(null) }
                }
            }
        }
        super.onDestroy()
    }

    companion object {
        private const val EXTRA_REQUEST_ID = "request_id"
        private const val EXTRA_CHOOSER_INTENT = "chooser_intent"
        private val pendingCallbacks = ConcurrentHashMap<String, ValueCallback<Array<Uri>>>()

        fun launch(
            context: Context,
            callback: ValueCallback<Array<Uri>>?,
            params: WebChromeClient.FileChooserParams?,
        ): Boolean {
            if (callback == null) return false
            val chooser = runCatching { params?.createIntent() }.getOrNull() ?: return false
            val id = UUID.randomUUID().toString()
            pendingCallbacks[id] = callback
            val intent = InternalIntentAuth.stamp(
                Intent(context, FileChooserTrampolineActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    .putExtra(EXTRA_REQUEST_ID, id)
                    .putExtra(EXTRA_CHOOSER_INTENT, chooser),
            )
            return runCatching { context.startActivity(intent) }.onFailure { error ->
                BbLog.w("FileChooser", "Could not start trampoline activity", error)
                pendingCallbacks.remove(id)
            }.isSuccess
        }
    }
}
