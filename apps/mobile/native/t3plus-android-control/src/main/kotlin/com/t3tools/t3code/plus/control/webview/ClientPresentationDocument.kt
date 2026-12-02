package com.t3tools.t3code.plus.control.webview

import android.os.Build
import android.webkit.WebView
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.t3tools.t3code.plus.control.AndroidBridge
import com.t3tools.t3code.plus.control.BbLog
import com.t3tools.t3code.plus.control.EntryPages
import org.json.JSONObject
import java.net.URI

object ClientPresentationDocument {
    private const val FOLD8_MODEL = "SM-F971B"

    enum class Role {
        FULL_APP,
    }

    data class EligibleTarget(
        val origin: String,
        val mountPath: String,
    )

    fun tokenFor(role: Role, model: String = Build.MODEL.orEmpty()): String {
        val isFold8 = model == FOLD8_MODEL
        return when (role) {
            Role.FULL_APP -> if (isFold8) "v1.t3plus.full-app.fold8" else "v1.t3plus.full-app"
        }
    }

    private fun normalizeMountPath(rawPath: String?): String {
        val trimmed = rawPath?.takeIf { it.isNotEmpty() } ?: "/"
        if (trimmed == "/") return "/"
        return if (trimmed.endsWith("/")) trimmed.dropLast(1) else trimmed
    }

    private fun isWithinMount(pathname: String, mountPath: String): Boolean {
        val normalizedTarget = if (pathname.isEmpty()) "/" else pathname
        if (mountPath == "/") return normalizedTarget.startsWith("/")
        return normalizedTarget == mountPath || normalizedTarget.startsWith("$mountPath/")
    }

    fun resolveEligibleTarget(targetUrl: String, serverUrl: String): EligibleTarget? {
        val targetOrigin = AndroidBridge.originRule(targetUrl) ?: return null
        if (targetOrigin == EntryPages.ORIGIN || targetOrigin == EntryPages.EXTERNAL_ORIGIN) {
            return null
        }
        val serverOrigin = AndroidBridge.originRule(serverUrl) ?: return null
        if (serverOrigin == EntryPages.ORIGIN || serverOrigin == EntryPages.EXTERNAL_ORIGIN) {
            return null
        }
        if (targetOrigin != serverOrigin) return null
        val targetUri = runCatching { URI(targetUrl).normalize() }.getOrNull() ?: return null
        val serverUri = runCatching { URI(serverUrl).normalize() }.getOrNull() ?: return null
        val mountPath = normalizeMountPath(serverUri.path)
        val targetPath = targetUri.path?.takeIf { it.isNotEmpty() } ?: "/"
        if (!isWithinMount(targetPath, mountPath)) return null
        return EligibleTarget(origin = serverOrigin, mountPath = mountPath)
    }

    fun buildDocumentStartScript(presentation: String, origin: String, mountPath: String): String {
        val p = JSONObject.quote(presentation)
        val o = JSONObject.quote(origin)
        val m = JSONObject.quote(mountPath)
        return "(function(){try{if(window.top!==window.self)return;if(window.location.origin!==$o)return;var m=$m;var p=window.location.pathname||'/';if(m!=='/'&&p!==m&&p.indexOf(m+'/')!==0)return;window.__bbplusClientPresentation=Object.freeze({presentation:$p,origin:$o,mountPath:m});}catch(_){}})();"
    }

    fun register(
        webView: WebView,
        role: Role,
        targetUrl: String,
        serverUrl: String,
    ): ScriptHandler? {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            return null
        }
        val eligible = resolveEligibleTarget(targetUrl, serverUrl) ?: return null
        val token = tokenFor(role)
        val script = buildDocumentStartScript(token, eligible.origin, eligible.mountPath)
        return runCatching {
            WebViewCompat.addDocumentStartJavaScript(webView, script, setOf(eligible.origin))
        }.onFailure { err ->
            BbLog.w("ClientPresentation", "Failed adding presentation script", err)
        }.getOrNull()
    }
}
