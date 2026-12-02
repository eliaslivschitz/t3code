package com.t3tools.t3code.plus.control

import android.net.Uri
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts

class WebFileChooser(activity: ComponentActivity) {
    private var pending: ValueCallback<Array<Uri>>? = null

    private val launcher = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val callback = pending
        pending = null
        callback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
    }

    fun show(callback: ValueCallback<Array<Uri>>?, params: WebChromeClient.FileChooserParams?): Boolean {
        cancel()
        val picker = runCatching { params?.createIntent() }
            .onFailure { BbLog.w(TAG, "The page's file picker request is invalid", it) }
            .getOrNull()
        if (callback == null || picker == null) return false
        pending = callback
        val started = runCatching { launcher.launch(picker) }
            .onFailure { BbLog.w(TAG, "No app can pick files", it) }
            .isSuccess
        if (!started) pending = null
        return started
    }

    fun cancel() {
        val callback = pending
        pending = null
        callback?.onReceiveValue(null)
    }

    private companion object {
        const val TAG = "WebFileChooser"
    }
}
