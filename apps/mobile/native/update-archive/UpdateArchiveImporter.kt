package com.t3tools.updates

import android.app.Application
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.Process
import android.util.Log
import expo.modules.updates.IUpdatesController.FetchUpdateResult
import expo.modules.updates.UpdatesController
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.TimeUnit

object UpdateArchiveImporter {
    private lateinit var originHost: String
    private lateinit var staging: ArchiveStaging
    private lateinit var start: UpdateStart
    private val client by lazy {
        OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
            .callTimeout(9, TimeUnit.MINUTES).build()
    }

    @Synchronized
    fun install(context: Context, host: String) {
        if (::staging.isInitialized) return
        originHost = host
        staging = ArchiveStaging(File(context.noBackupFilesDir, "updates"))
        // An application has no application context yet while it is being attached.
        start = UpdateStart.install(context as? Application ?: context.applicationContext as Application)
        // Secondary Android processes share the directory but never own the bridge or provider.
        if (Application.getProcessName() == context.packageName) {
            CoroutineScope(Dispatchers.IO).launch {
                runCatching { staging.cleanInterrupted() }
                    .onFailure { Log.w("T3Updates", "Could not clean interrupted import", it) }
            }
        }
        SignedUpdateArchive.install(context, host) { staging.active }
        // Expo's FileDownloader clones this singleton. Subsequent React factories must not replace it.
        com.facebook.react.modules.network.OkHttpClientProvider.getOkHttpClient()
    }

    /** A provider-spawned process has no activity. Leaving it cached makes the next open reuse the pre-import bundle. */
    fun releaseHeadlessProcess() = scheduleHeadlessExit(start) {
        Process.killProcess(Process.myPid())
    }

    internal fun scheduleHeadlessExit(start: UpdateStart, exit: () -> Unit) {
        Handler(Looper.getMainLooper()).post { if (!start.sawWindow) exit() }
    }

    fun importRelease(
        context: Context, url: String, sha256: String, size: Long,
        onImported: (File, String) -> Unit = { _, _ -> },
    ): String = importRelease(context, sha256, size, onImported) { download(url) }

    fun importRelease(context: Context, file: File, sha256: String): String =
        importRelease(context, sha256, file.length()) { file.inputStream() }

    fun importRelease(context: Context, archive: ParcelFileDescriptor, sha256: String, size: Long): String =
        importRelease(context, sha256, size) { ParcelFileDescriptor.AutoCloseInputStream(archive) }

    private fun importRelease(
        context: Context, sha256: String, size: Long,
        onImported: (File, String) -> Unit = { _, _ -> },
        open: () -> InputStream,
    ): String {
        val runtime = context.assets.open("fingerprint").bufferedReader().use { it.readText().trim() }
        require(runtime.isNotEmpty()) { "Missing native runtime fingerprint" }
        return staging.importRelease(sha256, size, runtime, open, { archive ->
            SignedUpdateArchive.verify(context, archive, originHost, runtime)
        }) { id ->
            UpdatesController.initialize(context.applicationContext)
            val controller = UpdatesController.instance
            // Headless Lite may have just queued startup. Let Expo select its current launch first.
            controller.launchAssetFile
            when (val result = runBlocking { controller.fetchUpdate() }) {
                is FetchUpdateResult.Success -> {
                    check(result.update.id == id) { "Expo accepted a different release" }
                    start.imported(sha256)
                    "imported"
                }
                is FetchUpdateResult.Failure -> {
                    // A process can die after Expo commits the update and before we write its receipt.
                    check(controller.getConstantsForModule().launchedUpdate?.id == id) { "Expo declined this release" }
                    "already-imported"
                }
                is FetchUpdateResult.ErrorResult -> throw result.error
                else -> throw IOException("Expo did not accept this update for the installed runtime")
            }.also { status -> staging.active?.let { onImported(it, status) } }
        }
    }

    /**
     * A page of a native window from the newest update on the phone, even while that one waits for a restart:
     * the window needs no JavaScript. Null without an update. pack-plus-update.ts writes the keys.
     */
    fun openPage(context: Context, path: String): InputStream? = runCatching {
        UpdatesController.initialize(context.applicationContext)
        val controller = UpdatesController.instance
        // A shortcut to the page starts no React, so Expo may not have selected its update yet.
        controller.launchAssetFile
        val key = path.replace('/', '.') + "-"
        val expo = controller.getConstantsForModule()
        val waiting = expo.initialContext.downloadedManifest?.getJSONArray("assets")?.let { assets ->
            (0 until assets.length()).map(assets::getJSONObject).firstOrNull { it.getString("key").startsWith(key) }
        }
        if (waiting != null) {
            File(controller.updatesDirectory, waiting.getString("key") + waiting.getString("fileExtension")).inputStream()
        } else {
            expo.localAssetFiles?.keys?.firstOrNull { it.key?.startsWith(key) == true }
                ?.relativePath?.let { File(controller.updatesDirectory, it).inputStream() }
        }
    }.getOrNull()

    internal fun download(url: String): InputStream {
        val response = client.newCall(Request.Builder().url(url).build()).execute()
        val body = response.body
        if (!response.isSuccessful || body == null) {
            response.close()
            throw IOException("Update download failed (HTTP ${response.code})")
        }
        return body.byteStream()
    }
}
