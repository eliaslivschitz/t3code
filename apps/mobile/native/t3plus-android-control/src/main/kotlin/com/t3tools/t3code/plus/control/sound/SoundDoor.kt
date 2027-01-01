package com.t3tools.t3code.plus.control.sound

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.facebook.react.bridge.ReactContext
import com.t3tools.t3code.plus.control.BbLog
import com.t3tools.t3code.plus.control.BuildConfig
import com.t3tools.t3code.plus.control.EntryPages
import com.t3tools.t3code.plus.control.StudioPage
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.WeakHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.concurrent.thread

/**
 * The sound studio page's line to the phone's processors, sound tools and microphone. Only a page
 * of the private origin gets it, so sound and models never reach a page that came from outside.
 */
internal class SoundDoor private constructor(private val web: WebView, private val modelsOnly: Boolean) : WebViewCompat.WebMessageListener {
    private val main = Handler(Looper.getMainLooper())
    private var line: Line? = null

    /** Everything one loaded document owns. A reload starts with "hello" and gets a new one. */
    private inner class Line(val reply: JavaScriptReplyProxy) {
        private val app = web.context.applicationContext
        private val root = File(app.filesDir, "sound-models")
        val processors by lazy { PhoneProcessors(app, root) }
        val checks by lazy { NpuChecks.of(app, root) }
        private val runner = lazy { SoundModels(root, processors, checks, ::send) { BbLog.w(TAG, "A model failed", it) } }
        private val kit = lazy { SoundTools(app, ::send) }
        private val hearing = lazy {
            val notes = File(app.getExternalFilesDir(null), "tinyasr-npu.log")
            PhoneTinyAsr(root, notes, processors::strictNpu, ::send) { BbLog.w(TAG, "TinyASR failed", it) }
        }
        val models by runner
        val tools by kit
        val tinyAsr by hearing

        /** Only when the page has used it. */
        val openTinyAsr get() = if (hearing.isInitialized()) tinyAsr else null

        /** Answers about recordings, one at a time and off the main thread: they read and wait. */
        val takes: ExecutorService = Executors.newSingleThreadExecutor { Thread(it, "Sound studio takes") }

        /** The recording this page follows. */
        @Volatile var following: String? = null

        /** The same window can go on to another page, which never says that this one is gone. */
        val page = web.url

        fun send(bytes: ByteArray) {
            main.post { if (line === this) reply.postMessage(bytes) }
        }

        fun close() {
            takes.shutdownNow()
            if (runner.isInitialized()) models.close()
            if (kit.isInitialized()) tools.close()
            openTinyAsr?.close()
        }
    }

    override fun onPostMessage(
        view: WebView,
        message: WebMessageCompat,
        sourceOrigin: android.net.Uri,
        isMainFrame: Boolean,
        replyProxy: JavaScriptReplyProxy,
    ) {
        if (!isMainFrame || message.type != WebMessageCompat.TYPE_ARRAY_BUFFER) return
        val (head, blocks) = try {
            SoundFrames.read(message.arrayBuffer)
        } catch (e: RuntimeException) {
            BbLog.w(TAG, "Broken message from the page", e)
            return
        }
        val op = head.optString("op")
        if (modelsOnly && op !in MODEL_OPS) return
        if (op == "hello") {
            close()
            val fresh = Line(replyProxy)
            line = fresh
            // Waking the NPU takes a moment, which the screen should not wait for.
            thread(name = "Sound studio start") {
                // Without the model runner the phone still records, and the page runs the models itself.
                val devices = try {
                    fresh.processors.names
                } catch (e: LinkageError) {
                    BbLog.w(TAG, "No model runner", e)
                    emptyList()
                }
                fresh.send(
                    SoundFrames.write(
                        answer(head)
                            .put("devices", JSONArray(devices))
                            // Its being here also says that this app opens a model compiled for one chip.
                            .put("trialFolder", BuildConfig.WHISPER_TRIAL_FOLDER)
                            .put("chip", if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) Build.SOC_MODEL else "")
                            // Also says that this app can run a model on the NPU alone and keep what came of it.
                            .put("npuChecks", fresh.checks.all())
                            // The studio's TinyASR card can run as the phone's own code.
                            .put("tinyasr", TinyAsrNative.available)
                            // That code can also leave its heavy part to the NPU.
                            .put("tinyasrNpu", TinyAsrNative.available)
                            .put("tools", if (modelsOnly) JSONArray() else JSONArray(SoundTools.NAMES))
                            .put("takes", if (modelsOnly) JSONArray() else JSONArray(SoundTake.all(web.context).map(::summary))),
                    ),
                )
            }
            return
        }
        val now = line ?: return
        when (op) {
            "mic-start" -> start(now, head)
            "mic-read" -> now.answer(head) { read(now, head, it) }
            "mic-stop" -> {
                SoundCaptureService.stop(head.getString("take"))
                now.send(SoundFrames.write(answer(head)))
            }
            "mic-drop" -> now.answer(head) {
                SoundTake.drop(web.context, head.getString("take"))
                emptyList()
            }
            "tool" -> now.tools.handle(head, blocks)
            "power" -> now.answer(head) {
                PhonePower.read(web.context, it)
                emptyList()
            }
            "npu-check" -> now.answer(head) {
                keepCheck(now, head)
                emptyList()
            }
            "npu-files" -> now.answer(head) {
                val asked = head.getJSONArray("files")
                val files = (0 until asked.length()).map(asked::getString)
                require(files.all(SoundModels.SHA::matches)) { "The model has no valid hash" }
                it.put("bytes", now.checks.stored(files))
                emptyList()
            }
            "tinyasr" -> now.tinyAsr.handle(head, blocks)
            "forget", "keep" -> {
                now.openTinyAsr?.handle(head, blocks)
                now.models.handle(head, blocks)
            }
            else -> now.models.handle(head, blocks)
        }
    }

    /** Keeps what a comparison found, or without one forgets the model. Dictation has a page of its own. */
    private fun keepCheck(line: Line, head: JSONObject) {
        val files = listOf(head.getString("model"), head.getString("of"))
        require(files.all(SoundModels.SHA::matches)) { "The model has no valid hash" }
        val check = head.optJSONObject("check")
        if (check == null) line.models.discard(files) else line.checks.put(files.first(), check)
        val all = line.checks.all()
        main.post {
            for (door in doors.values) {
                door.line?.send(SoundFrames.write(JSONObject().put("event", "npu-checks").put("npuChecks", all)))
            }
        }
    }

    private fun answer(head: JSONObject) = JSONObject().put("id", head.opt("id"))

    /** Returns to where the recording was started, from the notification. */
    private fun back(): Intent {
        val window = web.context as? Activity ?: return StudioPage.soundIntent(web.context)
        return Intent(window.intent).setClass(window, window.javaClass).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    private fun start(line: Line, head: JSONObject) {
        val reply = answer(head)
        val activity = web.context as? Activity ?: (web.context as? ReactContext)?.currentActivity
        if (activity == null) {
            line.send(SoundFrames.write(reply.put("error", "The app is not on screen")))
            return
        }
        if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 0)
            line.send(SoundFrames.write(reply.put("error", "permission")))
            return
        }
        if (SoundCaptureService.isBusy) {
            line.send(SoundFrames.write(reply.put("error", "busy")))
            return
        }
        val take = try {
            SoundTake.create(activity, head.getString("take"))
        } catch (e: Exception) {
            line.send(SoundFrames.write(reply.put("error", e.message ?: e.toString())))
            return
        }
        line.following = take.id
        SoundCaptureService.start(
            activity,
            SoundCaptureService.Request(
                take,
                echo = head.optBoolean("echo"),
                noise = head.optBoolean("noise"),
                gain = head.optBoolean("gain"),
                back = back(),
            ) { problem ->
                if (problem != null) reply.put("error", problem)
                line.send(SoundFrames.write(reply))
            },
        )
    }

    private fun Line.answer(head: JSONObject, work: (reply: JSONObject) -> List<SoundFrames.Block>) {
        if (takes.isShutdown) return
        takes.execute {
            val reply = this@SoundDoor.answer(head)
            val out = try {
                work(reply)
            } catch (e: InterruptedException) {
                return@execute
            } catch (e: Exception) {
                reply.put("error", e.message ?: e.toString())
                emptyList()
            }
            send(SoundFrames.write(reply, out))
        }
    }

    private fun read(line: Line, head: JSONObject, reply: JSONObject): List<SoundFrames.Block> {
        val id = head.getString("take")
        val take = checkNotNull(SoundTake.find(web.context, id)) { "This recording is not on the phone" }
        if (take.running) line.following = id
        val part = take.read(head.getLong("from"), MOST)
        reply.put("end", part.end ?: JSONObject.NULL)
            .put("silenced", part.silenced)
            .put("gaps", JSONArray(part.gaps.map { JSONObject().put("at", it.at).put("seconds", it.seconds).put("silent", it.silent) }))
        return listOf(SoundFrames.Block("pcm", "float32", longArrayOf(part.samples.toLong()), part.sound))
    }

    private fun summary(take: SoundTake) = JSONObject()
        .put("id", take.id)
        .put("samples", take.samples)
        .put("running", take.running)

    /** The recording goes on without the page. Only its owner stops it. */
    private fun close() {
        line?.close()
        line = null
    }

    companion object {
        private const val TAG = "SoundStudio"
        private const val JS_NAME = "t3plusSound"

        /** Ten seconds at a time while the page catches up. */
        private const val MOST = 10 * SoundTake.RATE
        private val doors = WeakHashMap<WebView, SoundDoor>()

        private val MODEL_OPS = setOf("hello", "run", "forget", "keep", "power", "npu-check", "npu-files", "tinyasr")

        fun attach(web: WebView, modelsOnly: Boolean = false) {
            if (doors.containsKey(web)) return
            // The same window opens every other local page, and those must open whatever happens here.
            runCatching {
                if (!supported()) return
                val door = SoundDoor(web, modelsOnly)
                WebViewCompat.addWebMessageListener(web, JS_NAME, setOf(EntryPages.ORIGIN), door)
                doors[web] = door
            }.onFailure { BbLog.w(TAG, "Could not add the listener", it) }
        }

        fun detach(web: WebView) {
            val door = doors.remove(web) ?: return
            door.close()
            runCatching { WebViewCompat.removeWebMessageListener(web, JS_NAME) }
                .onFailure { BbLog.w(TAG, "Could not remove the listener", it) }
        }

        /** While this is true, reloading or pausing the page would cost part of a recording. */
        fun isRecording(web: WebView) =
            SoundCaptureService.isRunning(doors[web]?.line?.takeIf { it.page == web.url }?.following)

        private fun supported() = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)
    }
}
