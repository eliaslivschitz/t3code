package com.t3tools.t3code.plus.control.sound

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import androidx.annotation.Keep
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.time.Instant
import java.util.Locale
import kotlin.concurrent.thread

/**
 * One way to have the encoder: a few fixed sizes, the live one first, each with the file that opens
 * it and the one that holds its weights, which several can share.
 */
private class TinyAsrSet(json: JSONObject) {
    class Size(val frames: Int, val opens: Pinned, val data: Pinned)

    val sizes = json.getJSONArray("sizes").let { all ->
        (0 until all.length()).map(all::getJSONObject).map {
            Size(it.getInt("frames"), Pinned.from(it.getJSONObject("open")), Pinned.from(it.getJSONObject("data")))
        }
    }
    val files = sizes.flatMap { listOf(it.data to "bin", it.opens to "onnx") }.distinctBy { (pinned) -> pinned.sha }
    val shared = sizes.size > 1 && sizes.distinctBy { it.data.sha }.size == 1
    val name = sizes.first().data.sha

    fun stored(root: File) = files.all { (pinned, kind) -> storedPinned(root, pinned, kind) != null }
}

/**
 * One page's way to TinyASR's encoder on the phone's NPU, which Rust asks for every window. Once it
 * fails it answers no more, and the engine goes on by itself on the CPU, from the same place,
 * because the encoder remembers nothing between windows.
 */
internal class TinyAsrNpu(
    private val root: File,
    private val notes: File,
    private val options: () -> OrtSession.SessionOptions,
) : AutoCloseable {
    /** Why it is not in use, or null while it is. */
    private var why: (() -> String)? = { "הוא עוד לא נפתח" }

    /** A better set on its way, while another one works. */
    private var next: TinyAsrDownload? = null
    private var runs = 0
    private var ms = 0.0

    /**
     * [sets] of the page, the best first. This never fails, and never waits for the network: until
     * the files are on the phone, a later set or the engine does the work.
     */
    fun open(sets: JSONArray) {
        next = null
        why = try {
            val asked = (0 until sets.length()).map { TinyAsrSet(sets.getJSONObject(it)) }
            val (works, coming) = TinyAsrWindows.open(this, root, notes, options, asked)
            if (works) {
                next = coming
                null
            } else {
                ({ "המודל שלו ${checkNotNull(coming).said}" })
            }
        } catch (e: Throwable) {
            stopped("הפתיחה נכשלה", e)
        }
    }

    private fun stopped(what: String, e: Throwable): () -> String {
        val said = if (e is OutOfMemoryError) "אין מספיק זיכרון" else (e.message ?: e.javaClass.simpleName).take(300)
        return { "$what: $said" }
    }

    /** What it did since the last time this was asked. */
    fun report(): JSONObject = JSONObject().put("runs", runs).put("ms", ms)
        .put("why", why?.invoke() ?: JSONObject.NULL)
        .put("next", next?.let { "מודל קטן יותר ${it.said}" } ?: JSONObject.NULL)
        .also {
            runs = 0
            ms = 0.0
        }

    /** The sentence is over. */
    fun rest() = TinyAsrWindows.rest(this, root, notes)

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
        var runs = 0
        var ms = 0.0
    }

    private const val BINS = 80

    /** Feature frames that the front end needs beyond two for each frame. */
    private const val LOOK_AHEAD = 7

    /** Numbers in an answer for two frames. */
    private const val WIDTH = 512
    private const val NOT_HEARD = -1000f

    private val env by lazy { OrtEnvironment.getEnvironment() }

    private val pages = mutableSetOf<TinyAsrNpu>()

    /** Those of [pages] in the middle of a sentence, which no other page should cut short. */
    private val busy = mutableSetOf<TinyAsrNpu>()
    private var name = ""

    /** What only the sets after the open one need, which is deleted once it did real work. */
    private var spare = emptyList<Pair<Pinned, String>>()
    private var proven = false
    private var trying: File? = null

    /** In the order they were opened. */
    private var opened = emptyList<Size>()
    private var live: Size? = null
    private var whole = emptyList<Size>()

    /** The sets that did not work since the app started. */
    private val failed = mutableSetOf<String>()

    /**
     * Opens the first of [sets] that is on the phone and works, and starts to fetch a missing one
     * before it. Answers whether anything is open, and what is being fetched.
     */
    @Synchronized
    fun open(
        page: TinyAsrNpu,
        root: File,
        notes: File,
        options: () -> OrtSession.SessionOptions,
        sets: List<TinyAsrSet>,
    ): Pair<Boolean, TinyAsrDownload?> {
        val mark = File(root, "tinyasr-npu.trying").also { trying = it }
        val refused = File(root, "tinyasr-npu.refused")
        if (mark.exists()) {
            val fell = mark.readText()
            mark.delete()
            write(notes, "the app closed while ${fell.take(8)} worked")
            check(sets.dropLast(1).any { it.name == fell }) {
                "בניסיון הקודם האפליקציה נסגרה בזמן שה־NPU עבד, וכנראה הוא הפיל אותה. אפשר לנסות שוב."
            }
            refused.appendText("$fell\n")
            failed += fell
        }
        // Once can be a coincidence, such as Android closing the app. Something else can do the work.
        val never = if (refused.exists()) refused.readLines().groupingBy { it }.eachCount().filterValues { it > 1 } else emptyMap()
        val taken = live != null && busy.any { it !== page } && sets.any { it.name == name }
        var coming: TinyAsrDownload? = null
        for ((i, set) in sets.withIndex()) {
            val last = i == sets.lastIndex
            if (!last && (set.name in never || set.name in failed)) continue
            if (taken && set.name != name) continue
            if (!set.stored(root)) {
                coming = coming ?: TinyAsrDownload.of(root, set)
                continue
            }
            if (live == null || name != set.name) {
                shut()
                try {
                    guarded(set.name) { start(set, root, notes, options) }
                } catch (e: Throwable) {
                    shut()
                    write(notes, "${set.name.take(8)} did not open: $e")
                    if (last) throw e
                    failed += set.name
                    continue
                }
                val needed = set.files.map { (pinned) -> pinned.sha }
                spare = sets.drop(i + 1).flatMap(TinyAsrSet::files).filter { (pinned) -> pinned.sha !in needed }
            }
            pages += page
            busy += page
            return true to coming
        }
        leave(page)
        return false to coming
    }

    /** The file is there while the NPU does something that could bring the whole app down. */
    private fun <T> guarded(set: String, work: () -> T): T {
        val mark = trying
        mark?.writeText(set)
        try {
            return work()
        } finally {
            mark?.delete()
        }
    }

    private fun start(set: TinyAsrSet, root: File, notes: File, options: () -> OrtSession.SessionOptions) {
        val began = System.nanoTime()
        for (size in set.sizes) {
            val file = checkNotNull(storedPinned(root, size.opens, "onnx")) { "the file is gone" }
            opened += options().use {
                // The first session loads the file and hands the other sizes on, so all must open.
                if (set.shared) it.addConfigEntry("ep.share_ep_contexts", "1")
                Size(env.createSession(file.path, it), size.frames)
            }
        }
        val first = opened.first()
        val took = (System.nanoTime() - began) / 1_000_000
        // Each runs on silence, so a size that breaks does it here and not in a sentence. The second
        // time is without what only a first run costs.
        val silence = opened.map { "${it.frames}: ${quiet(it, it === first)} ${quiet(it, it === first)}" }
        live = first
        whole = opened.drop(1).sortedBy(Size::frames)
        name = set.name
        proven = false
        write(notes, "${name.take(8)} opened in $took ms, silence in ms: ${silence.joinToString(", ")}")
    }

    /** Runs [size] on silence and answers in how many milliseconds. */
    private fun quiet(size: Size, isLive: Boolean): String {
        val answer = floats(size.frames / 2 * WIDTH)
        val began = System.nanoTime()
        run(size, floats(size.features.capacity()), size.frames, isLive, answer)
        val ms = (System.nanoTime() - began) / 1e6
        check((0 until answer.capacity()).all { answer.get(it).isFinite() }) { "הוא ענה דברים שאינם מספרים" }
        return "%.1f".format(Locale.ROOT, ms)
    }

    /** [page] has ended a sentence. Writes down how long its windows took. */
    @Synchronized
    fun rest(page: TinyAsrNpu, root: File, notes: File) {
        busy -= page
        val used = opened.filter { it.runs > 0 }
        if (used.isEmpty()) return
        write(notes, "${name.take(8)} ran " + used.joinToString(", ") { "${it.frames}: ${it.runs} x ${"%.1f".format(Locale.ROOT, it.ms / it.runs)} ms" })
        for (size in used) {
            size.runs = 0
            size.ms = 0.0
        }
        proven = true
        for ((pinned, kind) in spare) File(root, "${pinned.sha}.$kind").delete()
        spare = emptyList()
    }

    /** Times only, never words, where a linked computer can read them. */
    private fun write(notes: File, line: String) {
        try {
            if (notes.length() > 64_000) notes.delete()
            notes.parentFile?.mkdirs()
            notes.appendText("${Instant.now()} $line\n")
        } catch (_: IOException) {
            // The work does not depend on it.
        }
    }

    /** False for a window longer than the largest size, which the engine takes itself. */
    @Synchronized
    fun run(page: TinyAsrNpu, given: FloatBuffer, isLive: Boolean, answer: FloatBuffer): Boolean {
        check(page in pages) { "הוא נעצר בעמוד אחר" }
        val frames = (given.remaining() / BINS - LOOK_AHEAD) / 2
        val size = (if (isLive) listOfNotNull(live) else whole).firstOrNull { frames <= it.frames } ?: return false
        val began = System.nanoTime()
        try {
            if (proven) run(size, given, frames, isLive, answer)
            else guarded(name) { run(size, given, frames, isLive, answer) }
        } catch (e: Throwable) {
            failed += name
            shut()
            throw e
        }
        size.runs++
        size.ms += (System.nanoTime() - began) / 1e6
        return true
    }

    private fun run(
        size: Size,
        given: FloatBuffer,
        frames: Int,
        isLive: Boolean,
        answer: FloatBuffer,
    ) {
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
        busy -= page
        if (pages.remove(page) && pages.isEmpty()) shut()
    }

    private fun shut() {
        // The first one owns what the others share, so it goes last.
        if (opened.isNotEmpty()) guarded(name) { opened.asReversed().forEach { it.session.close() } }
        opened = emptyList()
        live = null
        whole = emptyList()
        pages.clear()
        busy.clear()
        spare = emptyList()
    }

    private fun floats(n: Int, value: ((Int) -> Float)? = null): FloatBuffer {
        val made = ByteBuffer.allocateDirect(n * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()
        if (value != null) for (i in 0 until n) made.put(i, value(i))
        return made
    }
}

/** A set on its way to the phone, one at a time for all pages and beyond the page that asked. */
private class TinyAsrDownload(private val root: File, private val set: TinyAsrSet) {
    private val total = set.files.sumOf { (pinned) -> pinned.bytes }

    @Volatile private var failure: String? = null

    @Volatile private var running = true

    /** Where it stands, for the card. */
    val said: String
        get() {
            failure?.let { return "לא ירד: $it. ההפעלה הבאה תנסה שוב." }
            if (!running) return "ירד, וייכנס לפעולה בהפעלה הבאה."
            val got = set.files.sumOf { (pinned, kind) ->
                if (storedPinned(root, pinned, kind) != null) pinned.bytes else File(root, "${pinned.sha}.part").length()
            }
            return "יורד ברקע, ${got * 100 / total}% מתוך ${total / 1_000_000}MB, וייכנס לפעולה בהפעלה שאחרי זה."
        }

    private fun start() = thread(name = "TinyASR NPU download", isDaemon = true) {
        try {
            for ((pinned, kind) in set.files) fetchPinned(root, pinned, kind, { false }, {})
        } catch (e: Throwable) {
            failure = e.message ?: e.javaClass.simpleName
        } finally {
            running = false
        }
    }

    companion object {
        private var last: TinyAsrDownload? = null

        @Synchronized
        fun of(root: File, set: TinyAsrSet): TinyAsrDownload {
            last?.takeIf { it.running && it.set.name == set.name }?.let { return it }
            return TinyAsrDownload(root, set).also {
                last = it
                it.start()
            }
        }
    }
}
