package com.t3tools.t3code.plus.control

import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.fragment.app.FragmentActivity
import com.t3tools.t3code.plus.control.webview.BbWebViewHost

class LocalPageActivity : FragmentActivity() {
    private lateinit var web: WebView
    private var clearHistoryOnLoad = false
    private var currentTrust: BbWebViewHost.TrustProfile = BbWebViewHost.TrustProfile.LocalPrivate
    private var currentUrl: String? = null
    private var lastCrashMs = 0L
    private var webGone = false
    private val fileChooser = WebFileChooser(this)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (web.canGoBack()) {
                        web.goBack()
                    } else {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                        isEnabled = true
                    }
                }
            },
        )
        web = buildWebView()
        setContentView(web.padForSystemBars())
        loadFromIntent(intent)
    }

    private fun buildWebView(): WebView = WebView(this).apply {
        setBackgroundColor(Color.parseColor(LocalPages.DEFAULT_THEME_COLOR))
        BbWebViewHost.configure(
            webView = this,
            profileProvider = { currentTrust },
            onBridgeMessage = { msg, _, reply -> BbBridgeCoordinator.onBridgeMessage(this@LocalPageActivity, msg, reply) },
            navigation = NavigationPolicy.Host(
                currentOrigin = { currentUrl?.let(AndroidBridge::originRule) },
                onOpenedInBb = { finish() },
            ),
            onPageFinished = { v, _ ->
                if (clearHistoryOnLoad) {
                    clearHistoryOnLoad = false
                    v.clearHistory()
                }
            },
            onRendererCrash = ::onRendererCrash,
            onShowFileChooser = fileChooser::show,
        )
    }

    private fun onRendererCrash() {
        val now = System.currentTimeMillis()
        webGone = true
        if (isFinishing || isDestroyed) return
        if (now - lastCrashMs < CRASH_LOOP_MS) {
            Toast.makeText(this, R.string.webapp_crash_loop, Toast.LENGTH_SHORT).show()
            finish()
            return
        }
        lastCrashMs = now
        web = buildWebView()
        webGone = false
        setContentView(web.padForSystemBars())
        currentUrl?.let { url ->
            clearHistoryOnLoad = true
            web.loadUrl(url)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        loadFromIntent(intent)
    }

    private fun loadFromIntent(intent: Intent) {
        val url = intent.getStringExtra(EXTRA_URL) ?: "${EntryPages.ORIGIN}/launcher/"
        val nextTrust = BbWebViewHost.profileForUrl(url, BbBridgeCoordinator.getActiveServerUrl(this))
        if (nextTrust != currentTrust) {
            currentTrust = nextTrust
            BbWebViewHost.applyTrust(web, nextTrust, onBridgeMessage = { msg, _, reply ->
                BbBridgeCoordinator.onBridgeMessage(this, msg, reply)
            })
        }
        currentUrl = url
        if (web.url != url) {
            clearHistoryOnLoad = true
            web.loadUrl(url)
        } else {
            BbWebViewHost.trustedOrigin(currentTrust)?.let { origin ->
                BbWebViewHost.dispatchEvent(web, "bbhost:home", "{}", origin)
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        BbBridgeCoordinator.onActivityResult(requestCode)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        BbBridgeCoordinator.onRequestPermissionsResult(requestCode)
    }

    override fun onDestroy() {
        BbBridgeCoordinator.onActivityDestroyed(this)
        fileChooser.cancel()
        if (!webGone) {
            BbWebViewHost.detach(web)
            web.destroy()
        }
        super.onDestroy()
    }

    companion object {
        const val EXTRA_URL = "com.t3tools.t3code.plus.control.LOCAL_PAGE_URL"
        private const val CRASH_LOOP_MS = 3000L
    }
}
