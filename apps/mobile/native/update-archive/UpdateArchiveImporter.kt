package com.t3tools.updates

import android.app.Activity
import android.app.Application
import android.content.Context
import android.os.Bundle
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

    @Volatile
    internal var sawUi = false
    private val client by lazy {
        OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
            .callTimeout(9, TimeUnit.MINUTES).build()
    }

    @Synchronized
    fun install(context: Context, host: String, configure: (OkHttpClient.Builder) -> Unit = {}) {
        if (::staging.isInitialized) return
        originHost = host
        staging = ArchiveStaging(File(context.noBackupFilesDir, "updates"))
        watchForUi(context)
        // Secondary Android processes share the directory but never own the bridge or provider.
        if (Application.getProcessName() == context.packageName) {
            CoroutineScope(Dispatchers.IO).launch {
                runCatching { staging.cleanInterrupted() }
                    .onFailure { Log.w("T3Updates", "Could not clean interrupted import", it) }
            }
        }
        SignedUpdateArchive.install(context, host, configure) { staging.active }
        // Expo's FileDownloader clones this singleton. Subsequent React factories must not replace it.
        com.facebook.react.modules.network.OkHttpClientProvider.getOkHttpClient()
    }

    fun markUiStarted() {
        sawUi = true
    }

    /** A provider-spawned process has no activity. Leaving it cached makes the next open reuse the pre-import bundle. */
    fun releaseHeadlessProcess() = scheduleHeadlessExit {
        Process.killProcess(Process.myPid())
    }

    internal fun scheduleHeadlessExit(exit: () -> Unit) {
        if (sawUi) return
        Handler(Looper.getMainLooper()).post { if (!sawUi) exit() }
    }

    fun importRelease(context: Context, url: String, sha256: String, size: Long): String =
        importRelease(context, sha256, size) { download(url) }

    fun importRelease(context: Context, file: File, sha256: String): String =
        importRelease(context, sha256, file.length()) { file.inputStream() }

    fun importRelease(context: Context, archive: ParcelFileDescriptor, sha256: String, size: Long): String =
        importRelease(context, sha256, size) { ParcelFileDescriptor.AutoCloseInputStream(archive) }

    private fun importRelease(context: Context, sha256: String, size: Long, open: () -> InputStream): String {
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
                    "imported"
                }
                is FetchUpdateResult.Failure -> {
                    // A process can die after Expo commits the update and before we write its receipt.
                    check(controller.getConstantsForModule().launchedUpdate?.id == id) { "Expo declined this release" }
                    "already-imported"
                }
                is FetchUpdateResult.ErrorResult -> throw result.error
                else -> throw IOException("Expo did not accept this update for the installed runtime")
            }
        }
    }

    private fun watchForUi(context: Context) {
        val app = context.applicationContext as? Application ?: return
        app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
                sawUi = true
            }
            override fun onActivityStarted(activity: Activity) {}
            override fun onActivityResumed(activity: Activity) {}
            override fun onActivityPaused(activity: Activity) {}
            override fun onActivityStopped(activity: Activity) {}
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
            override fun onActivityDestroyed(activity: Activity) {}
        })
    }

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
