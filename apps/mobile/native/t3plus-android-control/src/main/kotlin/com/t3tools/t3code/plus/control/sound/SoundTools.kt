package com.t3tools.t3code.plus.control.sound

import ai.desertant.clear.Clear
import ai.desertant.clear.Mastering
import ai.desertant.core.ComputeUnits
import ai.desertant.core.DesertAnt
import ai.desertant.ear.Ear
import ai.desertant.uhm.Bias
import ai.desertant.uhm.Uhm
import ai.desertant.who.Who
import android.content.Context
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.concurrent.ConcurrentHashMap
import ai.desertant.clear.Options as ClearOptions
import ai.desertant.uhm.Options as UhmOptions

/** The DesertAnt kit as single questions: a passage of 16 kHz sound in, one answer out. */
internal class SoundTools(private val context: Context, private val send: (ByteArray) -> Unit) : AutoCloseable {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val lock = Mutex()
    private val open = mutableMapOf<String, AutoCloseable>()
    private val gathered = ConcurrentHashMap<String, FloatArray>()

    fun handle(head: JSONObject, blocks: List<SoundFrames.Block>) {
        scope.launch {
            val reply = JSONObject().put("id", head.opt("id"))
            val out = try {
                val x = gather(head, blocks.single { it.name == "x" }.data.asFloatBuffer())
                // One at a time: each of them is ready to take the whole phone.
                if (x == null) emptyList() else lock.withLock { ask(head, x, reply) }
            } catch (e: OutOfMemoryError) {
                reply.put("error", "אין מספיק זיכרון לקטע כזה ארוך")
                emptyList()
            } catch (e: Exception) {
                reply.put("error", (e.message ?: e.toString()).take(300))
                emptyList()
            }
            send(SoundFrames.write(reply, out))
        }
    }

    /** A long passage comes in parts, because the app's memory holds it once but not three times. */
    private fun gather(head: JSONObject, part: FloatBuffer): FloatArray? {
        val total = head.getInt("total")
        if (total == part.remaining()) return FloatArray(total).also(part::get)
        val node = head.getString("node")
        val at = head.getInt("at")
        val whole = if (at == 0) FloatArray(total).also { gathered[node] = it } else checkNotNull(gathered[node])
        val end = at + part.remaining()
        part.get(whole, at, part.remaining())
        return if (end == total) gathered.remove(node) else null
    }

    private suspend fun ask(head: JSONObject, x: FloatArray, reply: JSONObject): List<SoundFrames.Block> {
        val name = head.getString("tool")
        val options = head.optJSONObject("options") ?: JSONObject()
        val units = when (head.getString("device")) {
            "npu" -> ComputeUnits.CPU_AND_NPU
            "gpu" -> ComputeUnits.CPU_AND_GPU
            else -> ComputeUnits.CPU_ONLY
        }
        val answer = when (name) {
            "clear" -> {
                val tool = tool(name, units) { Clear(context, it, units) }
                if (!tool.isDownloaded()) loading(name) { tool.download() }
                val result = tool.enhance(
                    x,
                    RATE,
                    ClearOptions(strength = options.optDouble("strength", 1.0), mastering = Mastering.BYPASS),
                )
                listOf(floats("out", result.samples), floats("rate", floatArrayOf(result.sampleRate.toFloat())))
            }
            "who" -> {
                val tool = tool(name, units) { Who(context, it, units) }
                if (!tool.isDownloaded()) loading(name) { tool.download() }
                val turns = tool.diarize(x, RATE).turns
                listOf(floats("turns", turns.rows { listOf(it.speaker, it.start, it.end) }))
            }
            "ear" -> {
                val tool = tool(name, units) { Ear(context, it, units) }
                if (!tool.isDownloaded()) loading(name) { tool.download() }
                val heard = tool.identify(x, RATE)
                val code = heard.language.orEmpty()
                val letters = bytes(code.length) { for (c in code) putInt(c.code) }
                listOf(
                    SoundFrames.Block("language", "int32", longArrayOf(code.length.toLong()), letters),
                    floats("confidence", floatArrayOf(heard.confidence.toFloat())),
                )
            }
            "uhm" -> {
                val tool = tool(name, units) { Uhm(context, it, units) }
                if (!tool.isDownloaded()) loading(name) { tool.download() }
                val bias = when (options.optString("bias")) {
                    "precision" -> Bias.PRECISION
                    "recall" -> Bias.RECALL
                    else -> Bias.BALANCED
                }
                val found = tool.detect(x, RATE, UhmOptions(bias = bias)).fillers
                listOf(floats("fillers", found.rows { listOf(it.start, it.end, it.confidence) }))
            }
            else -> throw IllegalArgumentException("Unknown tool $name")
        }
        DesertAnt.recentRuns(name).lastOrNull()?.processors?.takeIf { it.isNotEmpty() }?.let { ran ->
            reply.put("ranOn", ran.joinToString(" + ") { it.name })
        }
        return answer
    }

    @Suppress("UNCHECKED_CAST")
    private fun <T : AutoCloseable> tool(name: String, units: ComputeUnits, make: (folder: String) -> T): T =
        // The folder the voice timeline keeps the same models in, so nothing is downloaded twice.
        open.getOrPut("$name:$units") {
            make(File(context.filesDir, "desert-ant-models/$name").apply { mkdirs() }.absolutePath)
        } as T

    private suspend fun loading(name: String, download: suspend () -> Unit) {
        send(SoundFrames.write(JSONObject().put("event", "load").put("of", name).put("got", 0)))
        download()
        send(SoundFrames.write(JSONObject().put("event", "load").put("of", name).put("got", 1)))
    }

    private fun <T> List<T>.rows(row: (T) -> List<Number>) = flatMap(row).map(Number::toFloat).toFloatArray()

    private fun floats(name: String, values: FloatArray) = SoundFrames.Block(
        name,
        "float32",
        longArrayOf(values.size.toLong()),
        bytes(values.size) { asFloatBuffer().put(values); position(limit()) },
    )

    private fun bytes(numbers: Int, fill: ByteBuffer.() -> Unit): ByteBuffer =
        ByteBuffer.allocate(numbers * 4).order(ByteOrder.LITTLE_ENDIAN).apply(fill).apply { flip() }

    override fun close() {
        scope.launch {
            lock.withLock {
                open.values.forEach { runCatching { it.close() } }
                open.clear()
            }
            scope.cancel()
        }
    }

    companion object {
        val NAMES = listOf("clear", "who", "ear", "uhm")
        private const val RATE = 16_000.0
    }
}
