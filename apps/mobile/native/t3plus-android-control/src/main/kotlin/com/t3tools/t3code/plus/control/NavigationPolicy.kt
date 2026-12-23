package com.t3tools.t3code.plus.control

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.WebResourceRequest

object NavigationPolicy {
    enum class Decision { Load, OpenInBb, OpenExternally }

    class Host(
        val currentOrigin: () -> String?,
        val onOpenedInBb: () -> Unit = {},
        val onOpenedExternally: () -> Unit = {},
    )

    fun decide(target: String, currentOrigin: String?, bbUrl: String?): Decision {
        val origin = AndroidBridge.originRule(target) ?: return Decision.OpenExternally
        if (origin == currentOrigin) return Decision.Load
        if (bbUrl != null && AndroidBridge.sameOrigin(target, bbUrl)) {
            val fromLocalPage = currentOrigin == EntryPages.ORIGIN || currentOrigin == EntryPages.EXTERNAL_ORIGIN
            return if (fromLocalPage) Decision.OpenInBb else Decision.Load
        }
        return Decision.OpenExternally
    }

    fun shouldOverride(context: Context, request: WebResourceRequest, host: Host): Boolean {
        if (!request.isForMainFrame) return false
        val url = request.url.toString()
        val bbUrl = BbBridgeCoordinator.getActiveServerUrl(context)
        return when (decide(url, host.currentOrigin(), bbUrl)) {
            Decision.Load -> false
            Decision.OpenInBb -> {
                val path = (runCatching { EntryPages.parse(url, bbUrl) }.getOrNull() as? EntryPages.BbPath)?.path ?: "/"
                BbBridgeCoordinator.navigateToBb(context, path)
                host.onOpenedInBb()
                true
            }
            Decision.OpenExternally -> {
                if (openExternally(context, request.url)) host.onOpenedExternally()
                true
            }
        }
    }

    private fun openExternally(context: Context, uri: Uri): Boolean = runCatching {
        context.startActivity(viewIntent(context, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }.onFailure { BbLog.w("NavigationPolicy", "No app opens $uri", it) }.isSuccess

    /** A link into T3 Code stays in this build, also next to another one that takes the same links. */
    private fun viewIntent(context: Context, uri: Uri): Intent =
        context.packageManager.getLaunchIntentForPackage(context.packageName)
            ?.takeIf { uri.scheme == "t3code" }
            ?.setAction(Intent.ACTION_VIEW)?.setData(uri)
            ?: Intent(Intent.ACTION_VIEW, uri)
}
