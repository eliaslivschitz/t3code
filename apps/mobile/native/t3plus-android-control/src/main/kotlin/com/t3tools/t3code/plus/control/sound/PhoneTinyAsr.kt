package com.t3tools.t3code.plus.control.sound

import ai.onnxruntime.OrtSession
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.zip.GZIPInputStream

/**
 * One page's TinyASR: a session for every card, on a thread of its own that the engine pins to the
 * big cores. The models stay loaded between sessions, until the page drops them or goes.
 */
internal class PhoneTinyAsr(
    private val root: File,
    npuNotes: File,
    npuOptions: () -> OrtSession.SessionOptions,
    private val send: (ByteArray) -> Unit,
    private val failed: (Throwable) -> Unit,
) : AutoCloseable {
    // More stack than a Java thread gets by itself, as the library was written for native threads.
    private val thread = Executors.newSingleThreadExecutor { Thread(null, it, "TinyASR", 4L shl 20) }

    @Volatile private var closed = false

    /** The cards that asked for the NPU. */
    private val onNpu = mutableSetOf<String>()
    private val npu = TinyAsrNpu(root, npuNotes, npuOptions)

    /** The recognizer whose heavy part is open there. */
    private var npuFor = ""

    /**
     * One request at a time, in the order asked. Only "tinyasr" is answered: "forget" and "keep"
     * reach [SoundModels] too, which answers them.
     */
    fun handle(head: JSONObject, blocks: List<SoundFrames.Block>) {
        if (closed) return
        thread.execute {
            if (closed) return@execute
            val reply = JSONObject().put("id", head.opt("id"))
            try {
                when (val op = head.getString("op")) {
                    "tinyasr" -> run(head, blocks, reply)
                    "forget" -> {
                        if (onNpu.remove(head.getString("node")) && onNpu.isEmpty()) npu.rest()
                        answered(TinyAsrNative.close(head.getString("node").toByteArray()))
                    }
                    "keep" -> {
                        val kept = head.getJSONArray("models")
                        val paths = (0 until kept.length()).joinToString("\n") { unpackedFile(kept.getString(it), "tzf").path }
                        answered(TinyAsrNative.keep(paths.toByteArray()))
                        // Opening it again takes seconds, so it stays for as long as its recognizer does.
                        if ((0 until kept.length()).none { kept.getString(it) == npuFor }) npu.close()
                    }
                    else -> throw IllegalArgumentException("Unknown request $op")
                }
            } catch (e: Throwable) {
                if (!closed) failed(e)
                val why = when (e) {
                    is OutOfMemoryError -> "אין מספיק זיכרון למודל הזה"
                    is IOException -> "ההורדה נכשלה: ${e.message}"
                    else -> (e.message ?: e.javaClass.simpleName).take(300)
                }
                reply.put("error", "TinyASR בטלפון נכשל. $why")
            }
            if (!closed && head.getString("op") == "tinyasr") send(SoundFrames.write(reply))
        }
    }

    private fun run(head: JSONObject, blocks: List<SoundFrames.Block>, reply: JSONObject) {
        check(TinyAsrNative.available) { "This app has no TinyASR for this phone" }
        val name = head.getString("node")
        val node = name.toByteArray()
        val npu = npu.takeIf { name in onNpu }
        val events = when (val step = head.getString("do")) {
            "open" -> return open(node, head, reply)
            "push" -> {
                val data = blocks.single { it.name == "x" }.data.asFloatBuffer()
                val samples = FloatArray(data.remaining()).also(data::get)
                timed(reply) { TinyAsrNative.push(node, samples, npu) }
            }
            "finish" -> timed(reply) { TinyAsrNative.finish(node, npu) }
            else -> throw IllegalArgumentException("Unknown request $step")
        }
        reply.put("events", events)
        if (npu != null) {
            reply.put("npu", npu.report())
            if (head.getString("do") == "finish") npu.rest()
        }
    }

    private fun open(node: ByteArray, head: JSONObject, reply: JSONObject) {
        val asr = unpacked(Pinned.from(head.getJSONObject("model")), "tzf")
        val vad = unpacked(Pinned.from(head.getJSONObject("vad")), "onnx")
        val about = try {
            answered(
                TinyAsrNative.open(
                    node,
                    asr.path.toByteArray(),
                    vad.path.toByteArray(),
                    head.getString("lang").toByteArray(),
                    head.optString("known").toByteArray(),
                ),
            )
        } catch (e: IllegalStateException) {
            // A damaged file would fail for ever, so the next try fetches it again.
            asr.delete()
            vad.delete()
            throw e
        }
        JSONObject(about).let { reply.put("loadMs", it.getInt("loadMs")).put("threads", it.getInt("threads")) }
        val name = head.getString("node")
        onNpu -= name
        val sets = head.optJSONArray("npu")
        if (sets != null) {
            npu.open(sets)
            reply.put("npu", npu.report())
            npuFor = head.getJSONObject("model").getString("sha256")
            onNpu += name
        } else if (onNpu.isEmpty()) {
            npu.close()
        }
    }

    private fun timed(reply: JSONObject, work: () -> ByteArray): String {
        val began = System.nanoTime()
        val out = work()
        reply.put("ms", (System.nanoTime() - began) / 1e6)
        return answered(out)
    }

    private fun answered(answer: ByteArray): String {
        val text = String(answer, 1, answer.size - 1)
        check(answer[0] == 0.toByte()) { text }
        return text
    }

    private fun unpackedFile(sha: String, kind: String): File {
        require(SoundModels.SHA.matches(sha)) { "The model has no valid hash" }
        return File(root, "$sha.$kind")
    }

    /** The pinned file is gzipped, and the engine reads it from disk as it was before that. */
    private fun unpacked(packed: Pinned, kind: String): File = synchronized(unpacking.getOrPut(packed.sha) { Any() }) {
        val file = unpackedFile(packed.sha, kind)
        if (file.isFile) return file
        val download = fetchPinned(root, packed, "gz", { closed }, send)
        // Written beside it and renamed, so a file with the final name is always a whole one.
        val part = File(root, "${file.name}.part")
        try {
            GZIPInputStream(download.inputStream()).use { input ->
                part.outputStream().use { output ->
                    input.copyTo(output, 1 shl 16)
                    output.fd.sync()
                }
            }
            if (!part.renameTo(file)) throw IOException("could not keep the file")
        } finally {
            part.delete()
        }
        download.delete()
        return file
    }

    override fun close() {
        closed = true
        // After whatever is running, on the thread that owns the engine.
        thread.execute {
            npu.close()
            if (TinyAsrNative.available) TinyAsrNative.release()
        }
        thread.shutdown()
    }

    private companion object {
        /** Two pages must not unpack into one part file. */
        val unpacking = ConcurrentHashMap<String, Any>()
    }
}
