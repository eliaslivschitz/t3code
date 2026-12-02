package com.t3tools.t3code.plus.control

import android.app.Activity
import android.app.AlertDialog
import android.app.role.RoleManager
import android.content.Context
import android.content.Intent
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import org.json.JSONObject
import kotlin.coroutines.resume

object WebAppBridge {
    private const val NO_PREVIEW = "No live preview window is open"
    private var pageDialog: Pair<Int, CancellableContinuation<Boolean>>? = null

    fun startActivity(context: Context, intent: Intent) {
        if (context !is Activity) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }

    fun onActivityDestroyed(activity: Activity) {
        val (owner, continuation) = pageDialog ?: return
        if (owner == System.identityHashCode(activity)) {
            pageDialog = null
            continuation.resume(false)
        }
    }

    suspend fun listPages(context: Context, r: AndroidBridge.ListPages): String {
        val appCtx = context.applicationContext
        val (apps, externalDir) = withContext(Dispatchers.IO) {
            LocalPages.listAll(appCtx) to LocalPages.externalRoot().absolutePath
        }
        return AndroidBridge.ok(r.id, JSONObject().put("apps", apps).put("externalDir", externalDir))
    }

    suspend fun writePage(context: Context, r: AndroidBridge.WritePage): String {
        val appCtx = context.applicationContext
        val written = withContext(Dispatchers.IO) {
            LocalPages.writeFile(appCtx, r.path, r.content, r.encoding, r.clearDir).also { WebAppShortcuts.refreshDynamicShortcuts(appCtx) }
        }
        val appId = r.path.trimStart('/').substringBefore('/')
        BbBridgeCoordinator.liveWebApps().forEach { it.onLocalPageUpdated(appId) }
        return AndroidBridge.ok(r.id, written)
    }

    suspend fun deletePage(context: Context, r: AndroidBridge.DeletePage): String {
        val appCtx = context.applicationContext
        val deleted = withContext(Dispatchers.IO) {
            LocalPages.deletePath(appCtx, r.path).also { WebAppShortcuts.refreshDynamicShortcuts(appCtx) }
        }
        return AndroidBridge.ok(r.id, JSONObject().put("deleted", deleted).put("path", r.path))
    }

    suspend fun saveWebApp(context: Context, r: AndroidBridge.SaveWebApp): String {
        val appCtx = context.applicationContext
        val saved = withContext(Dispatchers.IO) {
            LocalPages.saveWebApp(
                appCtx,
                LocalPages.WebApp(
                    id = r.appId,
                    title = r.title,
                    page = r.page,
                    themeColor = r.themeColor ?: LocalPages.DEFAULT_THEME_COLOR,
                    iconColor = r.iconColor ?: LocalPages.DEFAULT_ICON_COLOR,
                    iconText = r.iconText,
                    iconDataUrl = r.iconDataUrl,
                    fullScreen = r.fullScreen,
                ),
            ).also { WebAppShortcuts.refreshDynamicShortcuts(appCtx) }
        }
        return AndroidBridge.ok(r.id, saved.toJson())
    }

    suspend fun openWebApp(context: Context, r: AndroidBridge.OpenWebApp): String {
        val appCtx = context.applicationContext
        val existing = withContext(Dispatchers.IO) { r.appId?.let { LocalPages.getWebApp(appCtx, it) } }
        val targetId = r.appId ?: "preview"
        val spec = r.page?.spec ?: existing?.page ?: return AndroidBridge.error(r.id, "Unknown web app \"${r.appId}\"")
        startActivity(
            context,
            WebAppActivity.launchIntent(
                context = appCtx,
                launch = WebAppLaunches.Launch(
                    appId = targetId,
                    page = spec,
                    title = r.title ?: existing?.title ?: targetId,
                    themeColor = r.themeColor ?: existing?.themeColor ?: LocalPages.DEFAULT_THEME_COLOR,
                    fullScreen = r.fullScreen || existing?.fullScreen == true,
                    splitOpen = false,
                    keepAwake = false,
                    companion = false,
                    previewMode = false,
                ),
            ),
        )
        return AndroidBridge.ok(r.id, JSONObject().put("opened", true).put("id", targetId).put("page", spec))
    }

    suspend fun pinWebApp(context: Context, r: AndroidBridge.PinWebApp): String {
        val appCtx = context.applicationContext
        val existing = withContext(Dispatchers.IO) { LocalPages.getWebApp(appCtx, r.appId) }
        val pageSpec = r.page ?: existing?.page
            ?: return AndroidBridge.error(r.id, "Web app \"${r.appId}\" has no page yet: pass params.page or push files first")
        val app = LocalPages.WebApp(
            id = r.appId,
            title = r.title ?: existing?.title ?: r.appId,
            page = pageSpec,
            themeColor = r.themeColor ?: existing?.themeColor ?: LocalPages.DEFAULT_THEME_COLOR,
            iconColor = r.iconColor ?: existing?.iconColor ?: LocalPages.DEFAULT_ICON_COLOR,
            iconText = r.iconText ?: existing?.iconText,
            iconDataUrl = r.iconDataUrl ?: existing?.iconDataUrl,
            fullScreen = r.fullScreen ?: existing?.fullScreen ?: false,
        )
        val (supported, requested) = withContext(Dispatchers.IO) {
            LocalPages.saveWebApp(appCtx, app)
            WebAppShortcuts.requestPin(appCtx, app)
        }
        return AndroidBridge.ok(
            r.id,
            JSONObject().put("id", app.id).put("title", app.title).put("supported", supported).put("requested", requested),
        )
    }

    fun preview(context: Context, r: AndroidBridge.Preview, serverUrl: String?): String {
        val active = BbBridgeCoordinator.activeWebApp()
        return when (r.action) {
            "status" -> AndroidBridge.ok(r.id, active?.previewStatus() ?: JSONObject().put("active", false))
            "close" -> {
                active?.finish()
                AndroidBridge.ok(r.id, JSONObject().put("closed", active != null))
            }
            "reload" -> active?.let {
                it.reloadPreview(r.hard)
                AndroidBridge.ok(r.id, JSONObject().put("reloaded", true).put("hard", r.hard))
            } ?: AndroidBridge.error(r.id, NO_PREVIEW)
            "awake" -> active?.let {
                val next = r.awake ?: !it.previewStatus().optBoolean("keepAwake", false)
                it.setKeepAwake(next)
                AndroidBridge.ok(r.id, it.previewStatus().put("keepAwake", next))
            } ?: AndroidBridge.error(r.id, NO_PREVIEW)
            "navigate" -> active?.let {
                val target = r.url ?: return AndroidBridge.error(r.id, "params.url is required")
                it.navigatePreview(target)?.let { problem -> AndroidBridge.error(r.id, problem) }
                    ?: AndroidBridge.ok(r.id, it.previewStatus().put("navigatedTo", target))
            } ?: AndroidBridge.error(r.id, NO_PREVIEW)
            "open" -> openPreview(context, r, serverUrl)
            else -> AndroidBridge.error(r.id, "Unknown preview action \"${r.action}\"")
        }
    }

    private fun openPreview(context: Context, r: AndroidBridge.Preview, serverUrl: String?): String {
        val raw = r.url ?: return AndroidBridge.error(r.id, "params.url is required")
        val targetSpec = if (raw.startsWith("http://") || raw.startsWith("https://")) {
            raw
        } else {
            EntryPages.parse(raw, serverUrl)?.spec ?: "local:launcher/"
        }
        val awake = r.awake ?: true
        startActivity(
            context,
            WebAppActivity.launchIntent(
                context = context.applicationContext,
                launch = WebAppLaunches.Launch(
                    appId = WebAppActivity.LIVE_PREVIEW_ID,
                    page = targetSpec,
                    title = r.title ?: "Live Preview",
                    themeColor = r.themeColor ?: LocalPages.DEFAULT_THEME_COLOR,
                    fullScreen = r.fullScreen ?: false,
                    splitOpen = false,
                    keepAwake = awake,
                    companion = false,
                    previewMode = true,
                ),
            ),
        )
        return AndroidBridge.ok(
            r.id,
            JSONObject()
                .put("opened", true)
                .put("id", WebAppActivity.LIVE_PREVIEW_ID)
                .put("page", targetSpec)
                .put("keepAwake", awake),
        )
    }

    suspend fun show(context: Context, r: AndroidBridge.Show): String {
        val problem = showPage(context, r.page)
        return if (problem != null) AndroidBridge.error(r.id, problem) else AndroidBridge.ok(r.id, JSONObject().put("shown", r.page?.spec ?: "t3"))
    }

    suspend fun setPage(context: Context, r: AndroidBridge.SetPage): String {
        val appCtx = context.applicationContext
        if (r.page != null) {
            val activity = PromptedDoors.promptActivity(context) ?: return AndroidBridge.error(r.id, "Open T3Code+ to change entry pages")
            if (pageDialog != null) return AndroidBridge.error(r.id, "Another page change is waiting for the person")
            if (!confirmPage(activity, r.page)) return AndroidBridge.error(r.id, "cancelled")
        }
        EntryPages.store(appCtx, r.entry, r.page)
        val role = AndroidBridge.ROLES[r.entry]?.androidRole
        return AndroidBridge.ok(
            r.id,
            JSONObject()
                .put("entry", r.entry)
                .put("page", r.page?.spec ?: JSONObject.NULL)
                .put("roleHeld", role?.let { appCtx.getSystemService(RoleManager::class.java).isRoleHeld(it) } ?: JSONObject.NULL),
        )
    }

    private suspend fun showPage(context: Context, page: EntryPages.Page?): String? = when (page) {
        null -> {
            if (context is LocalPageActivity) context.finish() else BbBridgeCoordinator.navigateToBb(context, "/")
            null
        }
        is EntryPages.BbPath -> {
            BbBridgeCoordinator.navigateToBb(context, page.path)
            if (context is LocalPageActivity) context.finish()
            null
        }
        is EntryPages.Local -> {
            val url = withContext(Dispatchers.IO) {
                if (LocalPages.exists(context, page.path)) LocalPages.pageUrl(context, page, null) else null
            }
            if (url == null) {
                "No local page found at local:${page.path}"
            } else {
                startActivity(context, Intent(context.applicationContext, LocalPageActivity::class.java).putExtra(LocalPageActivity.EXTRA_URL, url))
                null
            }
        }
    }

    private suspend fun confirmPage(activity: Activity, page: EntryPages.Page): Boolean =
        suspendCancellableCoroutine { continuation ->
            val owner = System.identityHashCode(activity)
            pageDialog = owner to continuation
            val answer = { yes: Boolean ->
                if (pageDialog?.second === continuation) {
                    pageDialog = null
                    continuation.resume(yes)
                }
            }
            AlertDialog.Builder(activity)
                .setTitle("Change what T3Code+ shows on Home?")
                .setMessage(
                    "When you press Home, T3Code+ will show ${EntryPages.describe(page)}." +
                        (if (page is EntryPages.Local) " It can use the device integrations you allowed for T3Code+." else "") +
                        "\n\nSettings > Android integration > Home role restores T3Code+.",
                )
                .setPositiveButton("Use this page") { _, _ -> answer(true) }
                .setNegativeButton("Cancel") { _, _ -> answer(false) }
                .setOnCancelListener { answer(false) }
                .show()
            continuation.invokeOnCancellation {
                if (pageDialog?.second === continuation) pageDialog = null
            }
        }
}
