package com.t3tools.t3code.plus.control.sound

import android.app.ActivityManager
import android.app.ActivityManager.RunningAppProcessInfo
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.os.Process
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID

/**
 * What this phone found when it compared a model on its NPU with its CPU, by the hash of the file.
 * An answer counts only for the app and the system it was found with: both carry the NPU's driver.
 */
internal class NpuChecks(
    private val root: File,
    private val build: String,
    private val pid: Int,
    /** Whether an earlier process of the app broke down after a moment, and was not just closed. */
    private val broke: (pid: Int, after: Long) -> Boolean,
) {
    /** Every answer that still counts. An app that broke down with a model open on the NPU has failed there. */
    fun all(): JSONObject = synchronized(LOCK) {
        val found = JSONObject()
        for ((sha, file) in files(ANSWER)) {
            val kept = runCatching { JSONObject(file.readText()) }.getOrNull() ?: continue
            if (kept.optString("build") == build) kept.optJSONObject("check")?.let { found.put(sha, it) }
        }
        for ((sha, file) in files(OPEN)) {
            // Deleting a model takes its mark along, also between the list and this.
            val mark = runCatching { file.readText() }.getOrNull() ?: continue
            if (mark.startsWith(RUN)) continue
            val at = file.lastModified()
            val holder = mark.substringAfter(' ').toIntOrNull()
            if (holder != null && !broke(holder, at)) {
                file.delete()
                continue
            }
            val check = JSONObject().put("passed", false).put("at", at).put("why", BROKE)
            found.put(sha, check)
            // Without room for the answer the mark stays, and says the same next time.
            if (runCatching { put(sha, check) }.isSuccess) file.delete()
        }
        found
    }

    private fun files(kind: String) = root.listFiles().orEmpty().filter { it.name.endsWith(kind) }.map { it.name.removeSuffix(kind) to it }

    fun put(sha: String, check: JSONObject) = synchronized(LOCK) {
        root.mkdirs()
        val part = File(root, "$sha$ANSWER.part")
        part.writeText(JSONObject().put("build", build).put("check", check).toString())
        Files.move(part.toPath(), File(root, sha + ANSWER).toPath(), StandardCopyOption.REPLACE_EXISTING)
    }

    /** Marks a model as open on the NPU until everybody who holds it let go, for the next start of the app to find. */
    fun hold(sha: String, who: Any): Unit = synchronized(LOCK) {
        val mark = File(root, sha + OPEN)
        val holders = held.getOrPut(mark) { mutableSetOf() }
        if (holders.isEmpty() || !mark.isFile) {
            root.mkdirs()
            FileOutputStream(mark).use {
                it.write("$RUN $pid".toByteArray())
                // A driver can take the whole phone down.
                it.fd.sync()
            }
        }
        holders += who
    }

    fun release(sha: String, who: Any): Unit = synchronized(LOCK) {
        val mark = File(root, sha + OPEN)
        val holders = held[mark] ?: return
        if (holders.remove(who) && holders.isEmpty()) mark.delete()
    }

    /** Bytes of the model files whose names begin with one of [shas]. */
    fun stored(shas: List<String>) = root.listFiles().orEmpty()
        .filter { file -> shas.any(file.name::startsWith) && (file.name.endsWith(".onnx") || file.name.endsWith(".part")) }
        .sumOf(File::length)

    companion object {
        private const val ANSWER = ".npu.json"
        private const val OPEN = ".npu.open"
        private const val BROKE = "האפליקציה קרסה או נסגרה פתאום כשהמודל היה פתוח על ה־NPU. ההכתבה עברה ל־CPU. אם זה קרה מסיבה אחרת, אפשר לבדוק שוב."

        /** The studio and dictation have a line each in one process, so another line's mark is no crash. */
        private val RUN = UUID.randomUUID().toString()
        private val LOCK = Any()
        private val held = mutableMapOf<File, MutableSet<Any>>()

        fun of(context: Context, root: File): NpuChecks {
            val app = context.packageManager.getPackageInfo(context.packageName, 0)
            val build = "${app.longVersionCode}:${app.lastUpdateTime}:${Build.FINGERPRINT}"
            return NpuChecks(root, build, Process.myPid()) { pid, after -> ended(context, pid, after) }
        }

        /** An end that Android did not record, as when the phone itself went down, counts as a breakdown. */
        private fun ended(context: Context, pid: Int, after: Long): Boolean {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return true
            val info = runCatching {
                context.getSystemService(ActivityManager::class.java)
                    .getHistoricalProcessExitReasons(context.packageName, pid, 0)
                    // Newest first, and a later process can have the same number.
                    .lastOrNull { it.timestamp >= after }
            }.getOrNull() ?: return true
            return isBreakdown(info.reason, info.importance)
        }

        /**
         * Android closes an app that nobody sees whenever it needs the memory, so that says nothing.
         * On screen, or while it records, the same end can come from the memory that the NPU took.
         */
        fun isBreakdown(reason: Int, importance: Int) = when (reason) {
            ApplicationExitInfo.REASON_CRASH,
            ApplicationExitInfo.REASON_CRASH_NATIVE,
            ApplicationExitInfo.REASON_ANR,
            -> true
            ApplicationExitInfo.REASON_USER_REQUESTED,
            ApplicationExitInfo.REASON_USER_STOPPED,
            ApplicationExitInfo.REASON_EXIT_SELF,
            ApplicationExitInfo.REASON_PERMISSION_CHANGE,
            ApplicationExitInfo.REASON_PACKAGE_STATE_CHANGE,
            ApplicationExitInfo.REASON_PACKAGE_UPDATED,
            -> false
            else -> importance <= RunningAppProcessInfo.IMPORTANCE_VISIBLE
        }
    }
}
