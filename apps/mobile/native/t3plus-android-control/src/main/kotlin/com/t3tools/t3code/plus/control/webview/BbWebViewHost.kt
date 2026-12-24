package com.t3tools.t3code.plus.control.webview

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.view.MotionEvent
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.t3tools.t3code.plus.control.AndroidBridge
import com.t3tools.t3code.plus.control.BbLog
import com.t3tools.t3code.plus.control.ControlConsent
import com.t3tools.t3code.plus.control.EntryPages
import com.t3tools.t3code.plus.control.LocalPages
import com.t3tools.t3code.plus.control.NavigationPolicy
import com.t3tools.t3code.plus.control.ServerTrust
import org.json.JSONObject
import java.util.WeakHashMap

object BbWebViewHost {
    sealed interface TrustProfile {
        data class TrustedBb(val serverOrigin: String) : TrustProfile
        data object LocalPrivate : TrustProfile
        data class UntrustedExternal(val origin: String?) : TrustProfile
    }

    private const val TAG = "WebViewHost"
    private const val DOC_START_DISPATCH_SCRIPT =
        "(function(){if(window.__bbplusDispatch)return;window.__bbplusQueue=window.__bbplusQueue||[];window.__bbplusDispatch=function(name,detail){try{window.__bbplusQueue.push({name:name,detail:detail});if(window.__bbplusQueue.length>32)window.__bbplusQueue.shift();window.dispatchEvent(new CustomEvent(name,{detail:detail}));}catch(_){}};})();"

    private val scriptHandlers = WeakHashMap<WebView, ScriptHandler>()
    private val presentationHandlers = WeakHashMap<WebView, ScriptHandler>()
    private val liveViews = WeakHashMap<WebView, () -> TrustProfile>()
    private val committedOrigins = WeakHashMap<WebView, String>()

    fun broadcastEvent(eventName: String, detailJson: String) {
        val targets = synchronized(liveViews) { liveViews.entries.map { it.key to it.value } }
        targets.forEach { (view, profile) ->
            val origin = trustedOrigin(profile()) ?: return@forEach
            if (committedOrigin(view) == origin) dispatchEvent(view, eventName, detailJson, origin)
        }
    }

    fun committedOrigin(webView: WebView): String? = synchronized(committedOrigins) { committedOrigins[webView] }

    fun trustedOrigin(profile: TrustProfile): String? = when (profile) {
        is TrustProfile.TrustedBb -> profile.serverOrigin
        TrustProfile.LocalPrivate -> EntryPages.ORIGIN
        is TrustProfile.UntrustedExternal -> null
    }

    fun profileForUrl(url: String, bbUrl: String?): TrustProfile {
        val origin = AndroidBridge.originRule(url)
        return when {
            origin == EntryPages.ORIGIN -> TrustProfile.LocalPrivate
            origin != null && bbUrl != null && AndroidBridge.sameOrigin(url, bbUrl) && ServerTrust.trustedOrigin(bbUrl) != null ->
                TrustProfile.TrustedBb(origin)
            else -> TrustProfile.UntrustedExternal(origin)
        }
    }

    fun serverProfile(bbUrl: String?): TrustProfile =
        bbUrl?.let(ServerTrust::trustedOrigin)?.let { TrustProfile.TrustedBb(it) }
            ?: TrustProfile.UntrustedExternal(bbUrl?.let(AndroidBridge::originRule))

    @SuppressLint("SetJavaScriptEnabled")
    fun applySettings(webView: WebView, profile: TrustProfile, transparent: Boolean = false) {
        if (transparent) {
            webView.setBackgroundColor(Color.TRANSPARENT)
        }
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = when (profile) {
                is TrustProfile.UntrustedExternal ->
                    if (profile.origin?.startsWith("https://") == true) {
                        WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    } else {
                        WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                    }
                else -> WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            }
        }
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            if (profile is TrustProfile.TrustedBb) {
                setAcceptThirdPartyCookies(webView, true)
            }
        }
    }

    fun applyTrust(
        webView: WebView,
        profile: TrustProfile,
        onBridgeMessage: ((String, String, (String) -> Unit) -> Unit)?,
        presentationRole: ClientPresentationDocument.Role? = null,
        targetUrl: String? = null,
        serverUrl: String? = null,
    ) {
        applySettings(webView, profile)
        removeScripts(webView)
        removeBridgeListener(webView)
        val origin = trustedOrigin(profile) ?: return
        if (onBridgeMessage != null) addBridgeListener(webView, origin, onBridgeMessage)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            runCatching {
                val handler = WebViewCompat.addDocumentStartJavaScript(
                    webView,
                    DOC_START_DISPATCH_SCRIPT,
                    setOf(origin),
                )
                synchronized(scriptHandlers) {
                    scriptHandlers[webView] = handler
                }
            }.onFailure { err ->
                BbLog.w(TAG, "Failed adding document-start script", err)
            }
        }
        if (profile is TrustProfile.TrustedBb && presentationRole != null && targetUrl != null && serverUrl != null) {
            ClientPresentationDocument.register(webView, presentationRole, targetUrl, serverUrl)?.let { handler ->
                synchronized(presentationHandlers) {
                    presentationHandlers[webView] = handler
                }
            }
        }
    }

    fun addBridgeListener(
        webView: WebView,
        origin: String,
        onBridgeMessage: (String, String, (String) -> Unit) -> Unit,
    ) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        WebViewCompat.addWebMessageListener(
            webView,
            AndroidBridge.JS_NAME,
            setOf(origin),
        ) { _, message, msgOrigin, isMainFrame, reply ->
            if (isMainFrame) {
                onBridgeMessage(message.data.orEmpty(), msgOrigin.toString()) { reply.postMessage(it) }
            }
        }
    }

    fun configure(
        webView: WebView,
        profileProvider: () -> TrustProfile,
        transparent: Boolean = false,
        onBridgeMessage: ((String, String, (String) -> Unit) -> Unit)? = null,
        navigation: NavigationPolicy.Host = NavigationPolicy.Host({ trustedOrigin(profileProvider()) }),
        onPageFinished: ((WebView, String?) -> Unit)? = null,
        onReceivedError: ((Int?, String?) -> Unit)? = null,
        onRendererCrash: (() -> Unit)? = null,
        onShowFileChooser: ((ValueCallback<Array<Uri>>?, WebChromeClient.FileChooserParams?) -> Boolean)? = null,
        presentationRole: ClientPresentationDocument.Role? = null,
        targetUrl: String? = null,
        serverUrl: String? = null,
    ) {
        val appContext = webView.context.applicationContext
        val privateLoader = LocalPages.privateAssetLoader(appContext)
        val externalLoader = LocalPages.externalAssetLoader()

        val initialProfile = profileProvider()
        webView.setOnTouchListener { _, event ->
            if (event.actionMasked == MotionEvent.ACTION_UP) ControlConsent.ownerTouched()
            false
        }
        synchronized(liveViews) { liveViews[webView] = profileProvider }
        applySettings(webView, initialProfile, transparent)
        applyTrust(
            webView = webView,
            profile = initialProfile,
            onBridgeMessage = onBridgeMessage,
            presentationRole = presentationRole,
            targetUrl = targetUrl,
            serverUrl = serverUrl,
        )

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                val trusted = trustedOrigin(profileProvider())
                val reqOrigin = AndroidBridge.originRule(request.origin.toString())
                if (trusted == null || reqOrigin != trusted) {
                    request.deny()
                    return
                }
                val ctx = webView.context
                val granted = request.resources.filter { res ->
                    when (res) {
                        PermissionRequest.RESOURCE_AUDIO_CAPTURE ->
                            ctx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                        PermissionRequest.RESOURCE_VIDEO_CAPTURE ->
                            ctx.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
                        else -> false
                    }
                }
                if (granted.isNotEmpty()) request.grant(granted.toTypedArray()) else request.deny()
            }

            override fun onGeolocationPermissionsShowPrompt(
                origin: String?,
                callback: GeolocationPermissions.Callback?,
            ) {
                val trusted = trustedOrigin(profileProvider())
                val reqOrigin = origin?.let(AndroidBridge::originRule)
                val ctx = webView.context
                val permGranted =
                    ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                        ctx.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
                val allowed = trusted != null && reqOrigin == trusted && permGranted
                callback?.invoke(origin, allowed, false)
            }

            override fun onShowFileChooser(
                view: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?,
            ): Boolean = onShowFileChooser?.invoke(filePathCallback, fileChooserParams) ?: false
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? {
                val url = request.url.toString()
                return when {
                    url.startsWith("${EntryPages.ORIGIN}/") -> privateLoader.shouldInterceptRequest(request.url)
                    url.startsWith("${EntryPages.EXTERNAL_ORIGIN}/") -> externalLoader.shouldInterceptRequest(request.url)
                    else -> null
                }
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest,
            ): Boolean = NavigationPolicy.shouldOverride(view.context, request, navigation)

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                recordCommit(view, url)
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                recordCommit(view, url)
            }

            override fun onPageFinished(view: WebView, url: String?) {
                onPageFinished?.invoke(view, url)
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                if (!request.isForMainFrame) return
                val desc = error.description?.toString()
                BbLog.w(TAG, "Main-frame error (${error.errorCode}): $desc")
                onReceivedError?.invoke(error.errorCode, desc)
            }

            override fun onReceivedHttpError(
                view: WebView,
                request: WebResourceRequest,
                errorResponse: WebResourceResponse,
            ) {
                if (!request.isForMainFrame) return
                if (errorResponse.statusCode >= 400) {
                    BbLog.w(TAG, "HTTP ${errorResponse.statusCode} on ${request.url}")
                    onReceivedError?.invoke(errorResponse.statusCode, errorResponse.reasonPhrase)
                }
            }

            override fun onRenderProcessGone(
                view: WebView,
                detail: RenderProcessGoneDetail,
            ): Boolean {
                BbLog.w(TAG, "WebView renderer gone (didCrash=${detail.didCrash()})")
                detach(view)
                (view.parent as? android.view.ViewGroup)?.removeView(view)
                view.destroy()
                onRendererCrash?.invoke()
                return true
            }
        }
    }

    fun dispatchEvent(webView: WebView, eventName: String, detailJson: String, origin: String) {
        webView.evaluateJavascript(dispatchScript(eventName, detailJson, origin), null)
    }

    fun dispatchScript(eventName: String, detailJson: String, origin: String): String {
        val quotedName = JSONObject.quote(eventName)
        val quotedOrigin = JSONObject.quote(origin)
        return "(function(){if(window.top!==window.self||window.location.origin!==$quotedOrigin)return;var d=$detailJson;if(window.__bbplusDispatch){window.__bbplusDispatch($quotedName,d);}else{window.__bbplusQueue=window.__bbplusQueue||[];window.__bbplusQueue.push({name:$quotedName,detail:d});if(window.__bbplusQueue.length>32)window.__bbplusQueue.shift();window.dispatchEvent(new CustomEvent($quotedName,{detail:d}));}})()"
    }

    fun detach(webView: WebView) {
        synchronized(liveViews) { liveViews.remove(webView) }
        synchronized(committedOrigins) { committedOrigins.remove(webView) }
        removeScripts(webView)
        removeBridgeListener(webView)
    }

    private fun recordCommit(view: WebView, url: String?) {
        val origin = url?.let(AndroidBridge::originRule)
        synchronized(committedOrigins) {
            if (origin == null) committedOrigins.remove(view) else committedOrigins[view] = origin
        }
    }

    private fun removeScripts(webView: WebView) {
        val handlers = listOfNotNull(
            synchronized(scriptHandlers) { scriptHandlers.remove(webView) },
            synchronized(presentationHandlers) { presentationHandlers.remove(webView) },
        )
        handlers.forEach { handler ->
            runCatching { handler.remove() }.onFailure { BbLog.w(TAG, "Could not remove a document-start script", it) }
        }
    }

    private fun removeBridgeListener(webView: WebView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        runCatching { WebViewCompat.removeWebMessageListener(webView, AndroidBridge.JS_NAME) }
            .onFailure { BbLog.w(TAG, "Could not remove the bridge listener", it) }
    }
}
