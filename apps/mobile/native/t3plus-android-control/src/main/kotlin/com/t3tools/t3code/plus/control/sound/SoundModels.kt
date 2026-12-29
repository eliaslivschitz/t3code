package com.t3tools.t3code.plus.control.sound

import ai.onnxruntime.OnnxJavaType
import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtException
import ai.onnxruntime.OrtSession
import ai.onnxruntime.TensorInfo
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Runs the studio's pinned ONNX files on the processor the page asks for. What a streaming model
 * remembers between calls stays here, so only new sound and new answers cross to the page.
 */
internal class SoundModels(
    private val root: File,
    private val processors: Processors,
    private val checks: NpuChecks,
    private val send: (ByteArray) -> Unit,
    private val failed: (Throwable) -> Unit,
) : AutoCloseable {
    interface Processors {
        /** "cpu", and "gpu" or "npu" when this phone really has them. */
        val names: List<String>

        fun use(device: String, options: OrtSession.SessionOptions)
    }

    private class Pinned(val url: String, val bytes: Long, val sha: String)

    /**
     * [data] comes with a model that was compiled ahead for one chip. [file] only names it, by its hash.
     * [edits] come with a model that runs on the NPU alone.
     */
    private class Spec(
        val file: Pinned,
        val data: Pinned?,
        val device: String,
        val dims: Map<String, Long>,
        val edits: Edits?,
    ) {
        val key = "${file.sha}:$device:$dims" + if (edits != null) ":edited" else ""
    }

    /** Small changes to a pinned file. [sha] is of the result, so a wrong one is never opened. */
    private class Edits(val sha: String, private val bytes: JSONArray) {
        private class Edit(val at: Long, val drop: Long, val put: ByteArray)

        private fun all() = (0 until bytes.length()).flatMap { i ->
            val (drop, put, places) = bytes.getJSONArray(i).let { Triple(it.getLong(0), it.getString(1), it.getJSONArray(2)) }
            (0 until places.length()).map { Edit(places.getLong(it), drop, Base64.decode(put, Base64.DEFAULT)) }
        }.sortedBy(Edit::at)

        fun make(from: File, to: File) {
            FileInputStream(from).channel.use { input ->
                FileOutputStream(to).channel.use { output ->
                    var at = 0L
                    for (edit in all()) {
                        while (at < edit.at) at += input.transferTo(at, edit.at - at, output)
                        output.write(ByteBuffer.wrap(edit.put))
                        at += edit.drop
                    }
                    while (at < input.size()) at += input.transferTo(at, input.size() - at, output)
                }
            }
            val digest = MessageDigest.getInstance("SHA-256")
            to.forEachBlock(1 shl 16) { buffer, n -> digest.update(buffer, 0, n) }
            if (hex(digest) != sha) throw IOException("the edited model is not the expected one")
        }
    }

    /** What one node's model remembers. Its lock keeps a closing node from freeing tensors in use. */
    private class Memory {
        var tensors: Map<String, OnnxTensor>? = null
        var gone = false
    }

    /** [compileMs] is part of [ms]. */
    private class Loaded(val session: OrtSession, val partial: Boolean, val ms: Long, val compileMs: Long = 0)

    private val env: OrtEnvironment = OrtEnvironment.getEnvironment()
    private val pool: ExecutorService = Executors.newCachedThreadPool { Thread(it, "Sound studio model") }
    private val gates = ConcurrentHashMap<String, Any>()
    private val sessions = ConcurrentHashMap<String, Loaded>()
    private val memory = ConcurrentHashMap<String, Memory>()

    /** The nodes that are open on the NPU alone, with the hash of what runs there. */
    private val onNpu = ConcurrentHashMap<String, String>()

    @Volatile private var closed = false

    /** Answers on a thread of its own; [head] carries the id the page is waiting for. */
    fun handle(head: JSONObject, blocks: List<SoundFrames.Block>) {
        if (closed) return
        pool.execute {
            val reply = JSONObject().put("id", head.opt("id"))
            val out = try {
                when (val op = head.getString("op")) {
                    "run" -> run(head, blocks, reply)
                    "forget" -> {
                        val node = head.getString("node")
                        memory.keys.filter { it.startsWith("$node:") }.forEach(::drop)
                        leaveNpu(node)
                        emptyList()
                    }
                    "keep" -> {
                        val kept = head.getJSONArray("models")
                        keep((0 until kept.length()).map(kept::getString).toSet())
                        emptyList()
                    }
                    else -> throw IllegalArgumentException("Unknown request $op")
                }
            } catch (e: Throwable) {
                if (!closed) failed(e)
                reply.put("error", explain(e))
                emptyList()
            }
            // Closing does not wait for a model that is still opening, so what it made goes here.
            if (closed) release() else send(SoundFrames.write(reply, out))
        }
    }

    private fun explain(e: Throwable): String = when (e) {
        is OutOfMemoryError -> "אין מספיק זיכרון למודל הזה"
        is IOException -> "ההורדה נכשלה: ${e.message}"
        else -> (e.message ?: e.javaClass.simpleName).take(300)
    }

    private fun pinned(from: JSONObject): Pinned {
        val sha = from.getString("sha256")
        require(SHA.matches(sha)) { "The model has no valid hash" }
        return Pinned(from.getString("url"), from.getLong("bytes"), sha)
    }

    private fun spec(head: JSONObject): Spec {
        val dims = head.optJSONObject("dims")
        val device = head.getString("device")
        require(device in processors.names) { "$device is not available on this phone" }
        return Spec(
            pinned(head.getJSONObject("model")),
            head.optJSONObject("data")?.let(::pinned),
            device,
            dims?.keys()?.asSequence()?.associateWith(dims::getLong).orEmpty().toSortedMap(),
            head.optJSONObject("edits")?.takeIf { device == "npu" }?.let(::edits),
        )
    }

    private fun edits(from: JSONObject): Edits {
        val sha = from.getString("sha256")
        require(SHA.matches(sha)) { "The model has no valid hash" }
        return Edits(sha, from.getJSONArray("bytes"))
    }

    private fun run(head: JSONObject, blocks: List<SoundFrames.Block>, reply: JSONObject): List<SoundFrames.Block> {
        val spec = spec(head)
        val gate = gates.getOrPut(spec.key) { Any() }
        synchronized(gate) {
            check(!closed) { "The studio was closed" }
            val known = sessions[spec.key]
            // A graphics driver that brings the whole app down leaves this behind; see [PhoneProcessors].
            val trying = File(root, TRYING_GPU).takeIf { known == null && spec.device == "gpu" }
            trying?.apply { root.mkdirs() }?.createNewFile()
            val work = { answer(spec, head, blocks, reply) }
            val out = when {
                spec.data != null -> ready(spec, work)
                spec.edits == null -> work()
                else -> {
                    // A download has nothing to do with the NPU, so it is not marked.
                    if (known == null) fetch(spec.file, "onnx")
                    marked(spec.edits.sha, head.getString("node")) { strictly(spec, work) }
                }
            }
            trying?.delete()
            return out
        }
    }

    private fun answer(spec: Spec, head: JSONObject, blocks: List<SoundFrames.Block>, reply: JSONObject): List<SoundFrames.Block> {
        val loaded = sessions[spec.key] ?: open(spec).also { sessions[spec.key] = it }
        if (head.has("adopt")) adopt(head.getString("node"), head.getString("adopt"), spec.file.sha)
        val began = System.nanoTime()
        val out = compute(loaded.session, head, blocks)
        reply.put("ms", (System.nanoTime() - began) / 1e6)
            .put("loadMs", loaded.ms)
            .put("compileMs", loaded.compileMs)
            .put("partial", loaded.partial)
        return out
    }

    /**
     * A stream whose NPU stopped goes on with another file of the same model, from what it
     * remembered after the last sound that succeeded.
     */
    private fun adopt(node: String, from: String, to: String) {
        memory.remove("$node:$from")?.let { memory.putIfAbsent("$node:$to", it) }
        leaveNpu(node)
    }

    /**
     * The mark of an NPU that is in use stays until [node] is closed or goes on elsewhere. The call
     * holds it too, because a node can be closed while its model still opens.
     */
    private fun <T> marked(sha: String, node: String, work: () -> T): T {
        val call = Any()
        step("אי אפשר לסמן שה־NPU בשימוש") {
            checks.hold(sha, call)
            checks.hold(sha, this to node)
        }
        onNpu[node] = sha
        try {
            return work()
        } finally {
            checks.release(sha, call)
        }
    }

    private fun leaveNpu(node: String) {
        onNpu.remove(node)?.let { checks.release(it, this to node) }
    }

    /** Nothing takes over from the NPU here, and the page is told at which step it stopped. */
    private fun <T> strictly(spec: Spec, work: () -> T): T = try {
        work()
    } catch (e: OrtException) {
        // Opening fails in its own words, so this came from a run. Another try opens it again.
        sessions.remove(spec.key)?.session?.close()
        throw IllegalStateException("המודל נפתח על ה־NPU, אבל ההרצה נכשלה. פירוט: ${e.message}", e)
    }

    /** One step of opening a model that has to run on the NPU alone. */
    private fun <T> step(failed: String, work: () -> T): T = try {
        work()
    } catch (e: Exception) {
        throw IllegalStateException("$failed. פירוט: ${e.message}", e)
    }

    /** A model that was compiled ahead runs on its NPU or not at all, and says at which step it stopped. */
    private fun <T> ready(spec: Spec, work: () -> T): T = try {
        work()
    } catch (e: OrtException) {
        // The NPU may have restarted and lost the model, so another try opens it again.
        val opened = sessions.remove(spec.key)?.apply { session.close() } != null
        val step = if (opened) "המודל נפתח על ה־NPU, אבל ההרצה נכשלה" else "המודל לא נפתח על ה־NPU"
        throw IllegalStateException("$step. פירוט: ${e.message}", e)
    } finally {
        File(root, TRYING_READY).delete()
    }

    private fun compute(session: OrtSession, head: JSONObject, blocks: List<SoundFrames.Block>): List<SoundFrames.Block> {
        val key = "${head.getString("node")}:${head.getJSONObject("model").getString("sha256")}"
        val kept = memory.getOrPut(key) { Memory() }
        synchronized(kept) {
            check(!kept.gone) { "The node was closed" }
            // A peek reads what is kept and leaves it: the next call answers as if this one never ran.
            val peek = head.optBoolean("peek")
            val reset = head.optBoolean("reset")
            if (reset && !peek) kept.clear()
            val before = if (reset) null else kept.tensors
            val given = blocks.associate { it.name to tensor(it) }
            val made = mutableMapOf<String, OnnxTensor>()
            // An empty list means "every input I did not give, from the output called new_<input>".
            val links = head.optJSONObject("carry")?.let { carry ->
                if (carry.length() > 0) carry.keys().asSequence().associateWith(carry::getString)
                else session.inputNames.filter { it !in given }.associateBy { "new_$it" }
            }
            try {
                if (links != null && before == null) {
                    for (name in links.values) if (name !in given) made[name] = silence(session, name)
                }
                val result = session.run(given + before.orEmpty() + made)
                val answers = mutableListOf<SoundFrames.Block>()
                val next = before.orEmpty().toMutableMap()
                for ((name, value) in result) {
                    val tensor = value as OnnxTensor
                    val target = links?.get(name)
                    if (target != null) {
                        if (peek) tensor.close() else next.put(target, tensor)?.close()
                    } else {
                        answers += SoundFrames.Block(name, typeName(tensor.info.type), tensor.info.shape, tensor.byteBuffer)
                        tensor.close()
                    }
                }
                if (links != null && !peek) kept.tensors = next
                return answers
            } finally {
                given.values.forEach(OnnxTensor::close)
                made.values.forEach(OnnxTensor::close)
            }
        }
    }

    private fun Memory.clear() {
        tensors?.values?.forEach(OnnxTensor::close)
        tensors = null
    }

    private fun drop(key: String) {
        val kept = memory.remove(key) ?: return
        synchronized(kept) {
            kept.gone = true
            kept.clear()
        }
    }

    private fun tensor(block: SoundFrames.Block): OnnxTensor {
        val data = ByteBuffer.allocateDirect(block.data.remaining()).order(ByteOrder.nativeOrder())
        data.put(block.data.duplicate()).flip()
        return OnnxTensor.createTensor(env, data, block.dims, javaType(block.type))
    }

    private fun silence(session: OrtSession, name: String): OnnxTensor {
        val info = session.inputInfo.getValue(name).info as TensorInfo
        val dims = LongArray(info.shape.size) { info.shape[it].coerceAtLeast(1) }
        val size = dims.fold(1L, Long::times).toInt() * info.type.size
        return OnnxTensor.createTensor(env, ByteBuffer.allocateDirect(size).order(ByteOrder.nativeOrder()), dims, info.type)
    }

    /** Frees a model and deletes everything that the phone keeps of its file. */
    fun discard(shas: List<String>) {
        fun ours(name: String) = shas.any(name::startsWith)
        for (key in sessions.keys) {
            if (ours(key)) synchronized(gates.getOrPut(key) { Any() }) { sessions.remove(key)?.session?.close() }
        }
        root.listFiles().orEmpty().filter { ours(it.name) }.forEach(File::delete)
    }

    /** Closes every model whose hash is not in [wanted]. */
    private fun keep(wanted: Set<String>) {
        for ((key, _) in sessions) {
            if (key.substringBefore(':') in wanted) continue
            synchronized(gates.getOrPut(key) { Any() }) { sessions.remove(key)?.session?.close() }
        }
    }

    private fun open(spec: Spec): Loaded {
        val file = fetch(spec.file, "onnx")
        spec.data?.let { fetch(it, "bin") }
        val began = System.nanoTime()
        fun loaded(path: File, partial: Boolean, compileTo: File? = null) = options(spec, !partial, compileTo).use {
            Loaded(env.createSession(path.path, it), partial, (System.nanoTime() - began) / 1_000_000)
        }
        if (spec.device == "cpu") return loaded(file, false)
        if (spec.data != null) {
            // Too little memory closes the whole app without a word, so the next try starts by saying so.
            val trying = File(root, TRYING_READY)
            check(!trying.delete()) {
                "בניסיון הקודם האפליקציה נסגרה באמצע. אם זה קרה לבד, כנראה לא היה מספיק זיכרון. אפשר לנסות שוב."
            }
            trying.createNewFile()
            return loaded(file, false)
        }
        if (spec.device != "npu") return strictFirst { loaded(file, it) }
        // Compiling for the NPU can take a minute, so the result is kept.
        val compiled = File(root, "${spec.edits?.sha ?: spec.file.sha}-${spec.dims.values.joinToString("x")}.npu.onnx")
        if (compiled.isFile) {
            try {
                return if (spec.edits != null) loaded(compiled, false) else strictFirst { loaded(compiled, it) }
            } catch (e: OrtException) {
                compiled.delete()
            }
        }
        val part = File(root, "${compiled.name}.part")
        part.delete()
        if (spec.edits != null) {
            val edited = File(root, "${spec.edits.sha}.part")
            try {
                step("הכנת הקובץ של המודל ל־NPU נכשלה") { spec.edits.make(file, edited) }
                step("ההידור של המודל ל־NPU נכשל") {
                    loaded(edited, false, part).session.close()
                    if (!part.renameTo(compiled)) throw IOException("could not keep the compiled model")
                }
            } finally {
                edited.delete()
            }
            val compileMs = (System.nanoTime() - began) / 1_000_000
            val opened = step("המודל הודר, אבל לא נפתח על ה־NPU") { loaded(compiled, false) }
            return Loaded(opened.session, false, opened.ms, compileMs)
        }
        strictFirst { loaded(file, it, part) }.session.close()
        if (!part.renameTo(compiled)) throw IOException("could not keep the compiled model")
        return strictFirst { loaded(compiled, it) }
    }

    /** First with nothing allowed to fall back to the CPU, so the page can say what really ran where. */
    private fun strictFirst(open: (partial: Boolean) -> Loaded): Loaded = try {
        open(false)
    } catch (e: OrtException) {
        open(true)
    }

    private fun options(spec: Spec, strict: Boolean, compileTo: File?) = OrtSession.SessionOptions().apply {
        val cores = Runtime.getRuntime().availableProcessors()
        setIntraOpNumThreads(if (spec.device == "cpu") (cores - 2).coerceIn(1, 4) else 2)
        // Between two short calls the threads sleep instead of spinning, which the battery notices.
        addConfigEntry("session.intra_op.allow_spinning", "0")
        for ((name, size) in spec.dims) setSymbolicDimensionValue(name, size)
        if (spec.device == "cpu") return@apply
        processors.use(spec.device, this)
        if (strict) addConfigEntry("session.disable_cpu_ep_fallback", "1")
        if (compileTo != null) {
            addConfigEntry("ep.context_enable", "1")
            addConfigEntry("ep.context_embed_mode", "1")
            addConfigEntry("ep.context_file_path", compileTo.path)
        }
    }

    /** The file whose hash was asked for, from the phone or from the network. */
    private fun fetch(pinned: Pinned, kind: String): File = synchronized(gates.getOrPut(pinned.sha) { Any() }) {
        val file = File(root, "${pinned.sha}.$kind")
        if (file.isFile && file.length() == pinned.bytes) return file
        root.mkdirs()
        val part = File(root, "${pinned.sha}.part")
        val digest = MessageDigest.getInstance("SHA-256")
        val connection = URL(pinned.url).openConnection() as HttpURLConnection
        connection.connectTimeout = 20_000
        connection.readTimeout = 30_000
        try {
            if (connection.responseCode != 200) throw IOException("HTTP ${connection.responseCode}")
            var got = 0L
            var told = 0L
            connection.inputStream.use { input ->
                part.outputStream().use { output ->
                    val buffer = ByteArray(1 shl 16)
                    while (true) {
                        if (closed) throw IOException("closed")
                        val n = input.read(buffer)
                        if (n < 0) break
                        got += n
                        if (got > pinned.bytes) throw IOException("the file is not the pinned one")
                        digest.update(buffer, 0, n)
                        output.write(buffer, 0, n)
                        if (got - told < 1_000_000 && got != pinned.bytes) continue
                        told = got
                        send(SoundFrames.write(JSONObject().put("event", "load").put("of", pinned.sha).put("got", got)))
                    }
                }
            }
            val sha = hex(digest)
            if (got != pinned.bytes || sha != pinned.sha) throw IOException("the file is not the pinned one")
            if (!part.renameTo(file)) throw IOException("could not keep the file")
            return file
        } finally {
            connection.disconnect()
            part.delete()
        }
    }

    override fun close() {
        closed = true
        pool.execute(::release)
        pool.shutdown()
    }

    private fun release() {
        for (key in sessions.keys) synchronized(gates.getOrPut(key) { Any() }) { sessions.remove(key)?.session?.close() }
        memory.keys.toList().forEach(::drop)
        onNpu.keys.toList().forEach(::leaveNpu)
    }

    companion object {
        const val TRYING_GPU = "gpu.trying"
        private const val TRYING_READY = "npu-ready.trying"
        val SHA = Regex("[0-9a-f]{64}")

        private fun hex(digest: MessageDigest) = digest.digest().joinToString("") { "%02x".format(it) }

        private fun javaType(name: String) = when (name) {
            "float32" -> OnnxJavaType.FLOAT
            "int64" -> OnnxJavaType.INT64
            "int32" -> OnnxJavaType.INT32
            "bool" -> OnnxJavaType.BOOL
            else -> throw IllegalArgumentException("Unknown number type $name")
        }

        private fun typeName(type: OnnxJavaType) = when (type) {
            OnnxJavaType.FLOAT -> "float32"
            OnnxJavaType.INT64 -> "int64"
            OnnxJavaType.INT32 -> "int32"
            OnnxJavaType.BOOL -> "bool"
            else -> throw IllegalArgumentException("The model answers in $type")
        }
    }
}
