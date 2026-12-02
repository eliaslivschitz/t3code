package com.t3tools.t3code.plus.control

import android.util.Log

object BbLog {
    private const val PREFIX = "BbControl"

    fun w(tag: String, message: String, error: Throwable? = null) {
        if (error != null) Log.w("$PREFIX/$tag", message, error) else Log.w("$PREFIX/$tag", message)
    }

    fun e(tag: String, message: String, error: Throwable? = null) {
        if (error != null) Log.e("$PREFIX/$tag", message, error) else Log.e("$PREFIX/$tag", message)
    }
}
