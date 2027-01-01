package com.t3tools.t3code.plus.control.sound

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import androidx.annotation.Keep
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import kotlin.concurrent.thread

/**
 * One page's way to TinyASR's encoder on the phone's NPU, which Rust asks for every window. Once it
 * fails it answers no more, and the engine goes on by itself on the CPU, from the same place,
 * because the encoder remembers nothing between windows.
 */
internal class TinyAsrNpu(private val root: File, private val options: () -> OrtSession.SessionOptions) : AutoCloseable {
    /** Why it is not in use, or null while it is. */
    private var why: (() -> String)? = { "הוא עוד לא נפתח" }
    private var runs = 0
    private var ms = 0.0

    /**
     * [windows] of the page are `live` and the sizes of `whole`. This never fails, and never waits
     * for the network: until the files are on the phone, the engine does all of it.
     */
    fun open(windows: JSONObject) {
        why = try {
            val about = windows.getJSONArray("whole").let { all ->
                listOf(windows.getJSONObject("live")) + (0 until all.length()).map(all::getJSONObject)
            }
            val wanted = about.flatMap { size ->
                listOf("data" to "bin", "open" to "onnx").map { (name, kind) -> Pinned.from(size.getJSONObject(name)) to kind }
            }
            if (wanted.all { (pinned, kind) -> storedPinned(root, pinned, kind) != null }) {
                TinyAsrWindows.open(this, root, options, about.map { it.getInt("frames") to fileOf(it) })
                null
            } else {
                TinyAsrWindows.leave(this)
                val download = TinyAsrDownload.of(root, wanted)
                ({ download.said })
            }
        } catch (e: Throwable) {
            stopped("הפתיחה נכשלה", e)
        }
    }

    private fun fileOf(size: JSONObject): File {
        val pinned = Pinned.from(size.getJSONObject("open"))
        return checkNotNull(storedPinned(root, pinned, "onnx")) { "the file is gone" }
    }

    private fun stopped(what: String, e: Throwable): () -> String {
        val said = if (e is OutOfMemoryError) "אין מספיק זיכרון" else (e.message ?: e.javaClass.simpleName).take(300)
        return { "$what: $said" }
    }

    /** What it did since the last time this was asked. */
    fun report(): JSONObject = JSONObject().put("runs", runs).put("ms", ms).put("why", why?.invoke() ?: JSONObject.NULL).also {
        runs = 0
        ms = 0.0
    }

    /** Called from Rust, on the engine's thread. Both buffers are its own memory. */
    @Keep
    fun encode(features: ByteBuffer, isLive: Boolean, answer: ByteBuffer): Boolean {
        if (why != null) return false
        return try {
            val began = System.nanoTime()
            val done = TinyAsrWindows.run(
                this,
                features.order(ByteOrder.nativeOrder()).asFloatBuffer(),
                isLive,
                answer.order(ByteOrder.nativeOrder()).asFloatBuffer(),
            )
            if (done) {
                ms += (System.nanoTime() - began) / 1e6
                runs++
            }
            done
        } catch (e: Throwable) {
            why = stopped("ההרצה נכשלה", e)
            close()
            false
        }
    }

    override fun close() {
        if (why == null) why = { "הוא נסגר" }
        TinyAsrWindows.leave(this)
    }
}

/**
 * The encoder, compiled ahead for one chip in a few fixed sizes. Every page shares what is open,
 * because it takes hundreds of megabytes, and the last one to leave closes it.
 */
private object TinyAsrWindows {
    /** One fixed size: [frames] of 20 ms. */
    private class Size(val session: OrtSession, val frames: Int) {
        val features: FloatBuffer = floats((2 * frames + LOOK_AHEAD) * BINS)
    }

    private const val BINS = 80

    /** Feature frames that the front end needs beyond two for each frame. */
    private const val LOOK_AHEAD = 7

    /** Numbers in an answer for two frames. */
    private const val WIDTH = 512
    private const val NOT_HEARD = -1000f

    private val env by lazy { OrtEnvironment.getEnvironment() }
    private val pages = mutableSetOf<TinyAsrNpu>()
    private var files = emptyList<Pair<Int, File>>()
    private var live: Size? = null
    private var whole = emptyList<Size>()

    /** [wanted] has the live size first. */
    @Synchronized
    fun open(page: TinyAsrNpu, root: File, options: () -> OrtSession.SessionOptions, wanted: List<Pair<Int, File>>) {
        if (live != null && files == wanted) {
            pages += page
            return
        }
        shut()
        // There while nobody knows yet whether the NPU brings the whole app down.
        val trying = File(root, "tinyasr-npu.trying")
        check(!trying.delete()) {
            "בניסיון הקודם האפליקציה נסגרה בזמן שה־NPU נפתח, וכנראה הוא הפיל אותה. אפשר לנסות שוב."
        }
        trying.createNewFile()
        val made = mutableListOf<Size>()
        try {
            for ((frames, file) in wanted) made += Size(options().use { env.createSession(file.path, it) }, frames)
            // Each runs once on silence, so a size that breaks does it here and not in a sentence.
            for ((i, size) in made.withIndex()) {
                run(size, floats(size.features.capacity()), size.frames, i == 0, floats(size.frames / 2 * WIDTH))
            }
        } catch (e: Throwable) {
            made.forEach { it.session.close() }
            throw e
        } finally {
            trying.delete()
        }
        live = made.first()
        whole = made.drop(1).sortedBy(Size::frames)
        files = wanted
        pages += page
    }

    /** False for a window longer than the largest size, which the engine takes itself. */
    @Synchronized
    fun run(page: TinyAsrNpu, given: FloatBuffer, isLive: Boolean, answer: FloatBuffer): Boolean {
        check(page in pages) { "הוא נעצר בעמוד אחר" }
        val frames = (given.remaining() / BINS - LOOK_AHEAD) / 2
        val size = (if (isLive) listOfNotNull(live) else whole).firstOrNull { frames <= it.frames } ?: return false
        try {
            run(size, given, frames, isLive, answer)
        } catch (e: Throwable) {
            shut()
            throw e
        }
        return true
    }

    private fun run(size: Size, given: FloatBuffer, frames: Int, isLive: Boolean, answer: FloatBuffer) {
        size.features.clear()
        // An odd feature frame at the end reaches no answer, and would only blur the last one here.
        size.features.put(given.duplicate().apply { limit((2 * frames + LOOK_AHEAD) * BINS) })
        while (size.features.hasRemaining()) size.features.put(0f)
        size.features.flip()
        val feeds = mutableMapOf<String, OnnxTensor>()
        fun feed(name: String, values: FloatBuffer, vararg dims: Long) {
            feeds[name] = OnnxTensor.createTensor(env, values, dims)
        }
        try {
            feed("feats", size.features, 1, 1, size.features.limit() / BINS.toLong(), BINS.toLong())
            if (!isLive) {
                val all = size.frames
                feed("rows", floats(all) { if (it < frames) 1f else 0f }, 1, 1, all.toLong(), 1)
                val at = ByteBuffer.allocateDirect(all * 4).order(ByteOrder.nativeOrder()).asIntBuffer()
                for (i in 0 until all) at.put(i, minOf(i, frames - 1))
                feeds["at"] = OnnxTensor.createTensor(env, at, longArrayOf(all.toLong()))
                // The engine fills the last block of four with copies of the last frame, and hears them.
                val heard = (frames + 3) / 4 * 4
                for (step in intArrayOf(1, 2, 4)) {
                    val keys = floats(all / step) { if (it < heard / step) 0f else NOT_HEARD }
                    feed("keys$step", keys, 1, 1, 1, all.toLong() / step)
                }
            }
            size.session.run(feeds).use { result ->
                val made = (result.get(0) as OnnxTensor).floatBuffer
                made.limit(answer.remaining())
                answer.put(made)
            }
        } finally {
            feeds.values.forEach(OnnxTensor::close)
        }
    }

    @Synchronized
    fun leave(page: TinyAsrNpu) {
        if (pages.remove(page) && pages.isEmpty()) shut()
    }

    private fun shut() {
        live?.session?.close()
        whole.forEach { it.session.close() }
        live = null
        whole = emptyList()
        pages.clear()
    }

    private fun floats(n: Int, value: ((Int) -> Float)? = null): FloatBuffer {
        val made = ByteBuffer.allocateDirect(n * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()
        if (value != null) for (i in 0 until n) made.put(i, value(i))
        return made
    }
}

/** The files on their way to the phone, one time for all pages and beyond the page that asked. */
private class TinyAsrDownload(private val root: File, private val wanted: List<Pair<Pinned, String>>) {
    private val total = wanted.sumOf { it.first.bytes }

    @Volatile private var failure: String? = null

    @Volatile private var running = true

    /** Where it stands, for the card. */
    val said: String
        get() {
            failure?.let { return "ההורדה נכשלה: $it. ההפעלה הבאה תנסה שוב." }
            if (!running) return "המודל שלו ירד, והוא ייכנס לפעולה בהפעלה הבאה."
            val got = wanted.sumOf { (pinned, kind) ->
                if (storedPinned(root, pinned, kind) != null) pinned.bytes else File(root, "${pinned.sha}.part").length()
            }
            return "המודל שלו יורד ברקע, ${got * 100 / total}% מתוך ${total / 1_000_000}MB. אחרי שיסיים הוא ייכנס לפעולה בהפעלה הבאה."
        }

    private fun start() = thread(name = "TinyASR NPU download", isDaemon = true) {
        try {
            for ((pinned, kind) in wanted) fetchPinned(root, pinned, kind, { false }, {})
        } catch (e: Throwable) {
            failure = e.message ?: e.javaClass.simpleName
        } finally {
            running = false
        }
    }

    companion object {
        private var last: TinyAsrDownload? = null

        @Synchronized
        fun of(root: File, wanted: List<Pair<Pinned, String>>): TinyAsrDownload {
            last?.takeIf { it.running }?.let { return it }
            return TinyAsrDownload(root, wanted).also {
                last = it
                it.start()
            }
        }
    }
}
