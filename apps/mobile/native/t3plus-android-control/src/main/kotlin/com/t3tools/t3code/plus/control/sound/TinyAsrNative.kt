package com.t3tools.t3code.plus.control.sound

/**
 * The Rust engine in `rust/`. It belongs to the calling thread, and every answer is 0 and a result
 * or 1 and why it failed, with the text in UTF-8.
 */
internal object TinyAsrNative {
    /** False where the app has no library for this processor. */
    val available: Boolean by lazy { runCatching { System.loadLibrary("t3tinyasr") }.isSuccess }

    external fun open(node: ByteArray, asr: ByteArray, vad: ByteArray, lang: ByteArray, known: ByteArray): ByteArray

    /** With [npu], that one is asked first for the heavy part. */
    external fun push(node: ByteArray, samples: FloatArray, npu: TinyAsrNpu?): ByteArray

    external fun finish(node: ByteArray, npu: TinyAsrNpu?): ByteArray

    external fun close(node: ByteArray): ByteArray

    external fun keep(recognizers: ByteArray): ByteArray

    external fun release(): ByteArray
}
