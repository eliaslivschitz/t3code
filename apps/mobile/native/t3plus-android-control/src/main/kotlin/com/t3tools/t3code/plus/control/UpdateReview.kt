package com.t3tools.t3code.plus.control

import android.content.Context
import com.t3tools.t3code.plus.control.doors.InstallDoor
import com.t3tools.t3code.plus.control.mailbox.MailboxEnrollmentStore
import com.t3tools.t3code.plus.control.mailbox.UpdateNews
import expo.modules.updates.UpdatesController
import org.json.JSONObject
import java.io.File

internal enum class UpdateStatus(val label: Int, val available: Boolean = false) {
    Installed(R.string.update_installed),
    Unavailable(R.string.update_expired),
    Install(R.string.update_ready, true),
    Restart(R.string.update_available, true),
    Open(R.string.update_downloaded, true),
}

internal class UpdateReview(
    val lite: Boolean,
    val pkg: String,
    val item: JSONObject,
    val currentVersion: String?,
    val file: File?,
    val status: UpdateStatus,
) {
    val name get() = if (lite) "T3 Lite" else "T3Code+"
    val applied get() = status == UpdateStatus.Installed
    val available get() = status.available
    val summary get() = if (item.has("file")) "$name #${item.optLong("code")}" else "$name OTA"

    companion object {
        @Suppress("DEPRECATION")
        fun read(context: Context): List<UpdateReview> {
            val door = InstallDoor(context)
            val expo by lazy { runCatching { UpdatesController.instance.getConstantsForModule() }.getOrNull() }
            return listOf("plus", "lite").mapNotNull { target ->
                val item = UpdateNews.latest(context, target) ?: MailboxEnrollmentStore.getStagedApk(context, target)?.let {
                    JSONObject().put("file", it.stagedFileName).put("version", it.versionName).put("code", it.versionCode)
                } ?: return@mapNotNull null
                val lite = target == "lite"
                val pkg = if (lite) LitePairGate.PACKAGE else context.packageName
                val installed = runCatching { context.packageManager.getPackageInfo(pkg, 0) }.getOrNull()
                val active = if (lite) null else expo?.launchedUpdate
                val current = active?.manifest?.optJSONObject("extra")?.optJSONObject("expoClient")
                    ?.optString("version")?.takeIf(String::isNotBlank) ?: installed?.versionName
                val apk = item.has("file")
                val file = if (!apk) null else if (item.optBoolean("direct")) {
                    File(context.cacheDir, "updates/" + item.getString("file")).takeIf(File::isFile)
                } else door.stagedApkFile(item.getString("file"))
                val id = item.optString("updateId")
                val status = when {
                    apk && installed != null && installed.longVersionCode >= item.getLong("code") -> UpdateStatus.Installed
                    apk -> if (file != null) UpdateStatus.Install else UpdateStatus.Unavailable
                    id.isBlank() -> UpdateStatus.Unavailable
                    lite && (installed == null || installed.lastUpdateTime > item.optLong("received")) -> UpdateStatus.Unavailable
                    lite -> if (UpdateNews.runningLite(context) == id) UpdateStatus.Installed else UpdateStatus.Open
                    active?.id?.toString() == id -> UpdateStatus.Installed
                    // Opening the notification can start this activity before Expo has selected a launch.
                    expo == null -> UpdateStatus.Open
                    expo?.initialContext?.let { it.isUpdatePending && it.downloadedManifest?.optString("id") == id } == true ->
                        UpdateStatus.Restart
                    else -> UpdateStatus.Unavailable
                }
                UpdateReview(lite, pkg, item, current, file, status)
            }.sortedByDescending { it.available }
        }
    }
}
