package com.t3tools.t3code.plus.control

import android.app.Activity
import android.app.ActivityManager
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.lifecycleScope
import com.t3tools.t3code.plus.control.sound.SoundDoor
import com.t3tools.t3code.plus.control.webview.BbWebViewHost
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.URI

class WebAppActivity : FragmentActivity() {
    private lateinit var rootLayout: FrameLayout
    private lateinit var previewWeb: WebView
    private lateinit var devRibbon: TextView
    private lateinit var dockPill: LinearLayout

    private var previewGone = false
    private var lastCrashMs = 0L
    private var currentApp: LocalPages.WebApp? = null
    private var currentUrl: String? = null
    private var currentOrigin: String? = null
    private var previewTrust: BbWebViewHost.TrustProfile = BbWebViewHost.TrustProfile.UntrustedExternal(null)
    private var clearHistoryOnLoad = false
    private var keepAwake = false
    private var previewMode = false
    private var fullScreenMode = false
    private var pillHidden = false
    private val fileChooser = WebFileChooser(this)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val dp = resources.displayMetrics.density

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (previewWeb.canGoBack()) {
                        previewWeb.goBack()
                    } else {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                        isEnabled = true
                    }
                }
            },
        )

        rootLayout = FrameLayout(this)
        previewWeb = createPreviewWebView()

        dockPill = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = GradientDrawable().apply {
                cornerRadius = 22 * dp
                setColor(Color.parseColor("#D9161B22"))
                setStroke((1.5f * dp).toInt(), Color.parseColor("#D4AF37"))
            }
            setPadding((6 * dp).toInt(), (4 * dp).toInt(), (6 * dp).toInt(), (4 * dp).toInt())
            elevation = 8 * dp
        }
        val t3PillBtn = TextView(this).apply {
            text = "T3+"
            setTextColor(Color.parseColor("#D4AF37"))
            textSize = 13f
            typeface = Typeface.DEFAULT_BOLD
            setPadding((10 * dp).toInt(), (6 * dp).toInt(), (8 * dp).toInt(), (6 * dp).toInt())
            setOnClickListener { showQuickMenu() }
            setOnLongClickListener {
                showQuickMenu()
                true
            }
        }
        val refreshPillBtn = TextView(this).apply {
            text = "↻"
            setTextColor(Color.WHITE)
            textSize = 15f
            setPadding((8 * dp).toInt(), (5 * dp).toInt(), (10 * dp).toInt(), (5 * dp).toInt())
            setOnClickListener { reloadPreview(hard = true) }
            setOnLongClickListener {
                showQuickMenu()
                true
            }
        }
        dockPill.addView(t3PillBtn)
        dockPill.addView(refreshPillBtn)

        val pillParams = FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM or Gravity.END).apply {
            setMargins(0, 0, (14 * dp).toInt(), (24 * dp).toInt())
        }

        rootLayout.addView(previewWeb, FrameLayout.LayoutParams(-1, -1))
        devRibbon = TextView(this).apply {
            text = "dev"
            textSize = 12f
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.rgb(96, 57, 150))
            setPadding((8 * dp).toInt(), 0, (8 * dp).toInt(), 0)
            visibility = View.GONE
        }
        rootLayout.addView(devRibbon, FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.END))
        rootLayout.addView(dockPill, pillParams)
        setContentView(rootLayout)

        openFromIntent(intent)
        BbBridgeCoordinator.setActiveWebApp(this)
    }

    private fun createPreviewWebView(): WebView = WebView(this).also { webView ->
        BbWebViewHost.configure(
            webView = webView,
            profileProvider = { previewTrust },
            onBridgeMessage = { msg, _, reply -> BbBridgeCoordinator.onBridgeMessage(this, msg, reply) },
            navigation = NavigationPolicy.Host(currentOrigin = { currentOrigin }),
            onPageFinished = { v, _ ->
                if (clearHistoryOnLoad) {
                    clearHistoryOnLoad = false
                    v.clearHistory()
                }
            },
            onRendererCrash = ::onPreviewCrash,
            onShowFileChooser = fileChooser::show,
        )
    }

    private fun crashLoop(): Boolean {
        val now = System.currentTimeMillis()
        val looping = now - lastCrashMs < CRASH_LOOP_MS
        lastCrashMs = now
        return looping
    }

    private fun onPreviewCrash() {
        previewGone = true
        SoundDoor.detach(previewWeb)
        if (isFinishing || isDestroyed) return
        if (crashLoop()) {
            Toast.makeText(this, R.string.webapp_crash_loop, Toast.LENGTH_SHORT).show()
            finish()
            return
        }
        previewWeb = createPreviewWebView()
        previewGone = false
        rootLayout.addView(previewWeb, 0, FrameLayout.LayoutParams(-1, -1))
        applySystemBars()
        currentUrl?.let { loadPreviewUrl(it, forceReload = true) }
    }

    override fun onResume() {
        super.onResume()
        if (!previewGone) previewWeb.onResume()
        BbBridgeCoordinator.setActiveWebApp(this)
    }

    override fun onPause() {
        if (!previewGone && !SoundDoor.isRecording(previewWeb)) previewWeb.onPause()
        super.onPause()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        openFromIntent(intent)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applySystemBars()
    }

    private fun openFromIntent(intent: Intent?) {
        val resolved = resolveTarget(intent)
        if (resolved == null) {
            Toast.makeText(this, R.string.webapp_unavailable, Toast.LENGTH_SHORT).show()
            finish()
            return
        }
        val app = resolved.app
        val url = resolved.url
        val previousId = currentApp?.id
        // Coming back to a page that is recording must not reload it.
        if (previousId == app.id && currentUrl == url && SoundDoor.isRecording(previewWeb)) return
        currentApp = app
        devRibbon.visibility = if (app.title.endsWith(" [dev]")) View.VISIBLE else View.GONE
        fullScreenMode = app.fullScreen

        resolved.launch?.let { launch ->
            keepAwake = launch.keepAwake
            previewMode = launch.previewMode
        }

        val bgColor = runCatching { Color.parseColor(app.themeColor) }.getOrDefault(Color.parseColor(LocalPages.DEFAULT_THEME_COLOR))
        previewWeb.setBackgroundColor(bgColor)
        applyTaskDescription(app, bgColor)

        applyKeepAwakeFlag()
        applySystemBars()
        dockPill.visibility = if (pillHidden) View.GONE else View.VISIBLE

        loadPreviewUrl(
            url,
            forceReload = previousId != app.id || currentUrl != url || url.startsWith("${EntryPages.ORIGIN}/") || url.startsWith("${EntryPages.EXTERNAL_ORIGIN}/"),
        )
    }

    private fun applyTaskDescription(app: LocalPages.WebApp, bgColor: Int) {
        lifecycleScope.launch {
            val icon = withContext(Dispatchers.IO) { LocalPages.resolveIconBitmap(this@WebAppActivity, app) }
            if (isFinishing || isDestroyed) return@launch
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                setTaskDescription(
                    ActivityManager.TaskDescription.Builder()
                        .setLabel(app.title)
                        .setPrimaryColor(bgColor)
                        .build(),
                )
            } else {
                @Suppress("DEPRECATION")
                setTaskDescription(ActivityManager.TaskDescription(app.title, icon, bgColor))
            }
        }
    }

    private fun loadPreviewUrl(url: String, forceReload: Boolean) {
        val origin = AndroidBridge.originRule(url)
        currentUrl = url
        currentOrigin = origin
        updatePreviewBridgeListener(url)
        if (forceReload || previewWeb.url != url) {
            clearHistoryOnLoad = true
            previewWeb.loadUrl(url)
        }
    }

    private fun updatePreviewBridgeListener(url: String) {
        val serverUrl = BbBridgeCoordinator.getActiveServerUrl(this)
        previewTrust = BbWebViewHost.profileForUrl(url, serverUrl)
        BbWebViewHost.applyTrust(previewWeb, previewTrust, onBridgeMessage = { msg, _, reply ->
            BbBridgeCoordinator.onBridgeMessage(this, msg, reply)
        })
        // Here and not in the host: the home screen's page uses the host on every launch.
        if (previewTrust == BbWebViewHost.TrustProfile.LocalPrivate) SoundDoor.attach(previewWeb) else SoundDoor.detach(previewWeb)
    }

    private fun applyKeepAwakeFlag() {
        if (keepAwake) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    private fun applySystemBars() {
        val controller = WindowInsetsControllerCompat(window, rootLayout)
        if (fullScreenMode) {
            ViewCompat.setOnApplyWindowInsetsListener(previewWeb, null)
            previewWeb.setPadding(0, 0, 0, 0)
            WindowCompat.setDecorFitsSystemWindows(window, false)
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            WindowCompat.setDecorFitsSystemWindows(window, true)
            controller.show(WindowInsetsCompat.Type.systemBars())
            previewWeb.padForSystemBars()
        }
    }

    private fun showQuickMenu() {
        val app = currentApp ?: return
        val items = arrayOf(
            R.string.webapp_menu_return,
            R.string.webapp_menu_reload,
            if (keepAwake) R.string.webapp_menu_keep_awake_on else R.string.webapp_menu_keep_awake_off,
            if (fullScreenMode) R.string.webapp_menu_fullscreen_on else R.string.webapp_menu_fullscreen_off,
            R.string.webapp_menu_pin,
            R.string.webapp_menu_hide_pill,
            R.string.webapp_menu_close,
        ).map { getString(it) }.toTypedArray()
        AlertDialog.Builder(this)
            .setTitle(app.title)
            .setItems(items) { _, which ->
                when (which) {
                    0 -> BbBridgeCoordinator.navigateToBb(this, "/", bringToFront = true)
                    1 -> reloadPreview(hard = true)
                    2 -> setKeepAwake(!keepAwake)
                    3 -> {
                        fullScreenMode = !fullScreenMode
                        applySystemBars()
                    }
                    4 -> {
                        LocalPages.saveWebApp(this, app.copy(fullScreen = fullScreenMode))
                        val (supported, requested) = WebAppShortcuts.requestPin(this, app)
                        val msg = if (!supported) getString(R.string.webapp_pin_unsupported)
                        else if (requested) getString(R.string.webapp_pin_requested, app.title)
                        else getString(R.string.webapp_pin_ignored)
                        Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
                    }
                    5 -> {
                        pillHidden = true
                        dockPill.visibility = View.GONE
                    }
                    6 -> finish()
                }
            }
            .show()
    }

    fun reloadPreview(hard: Boolean = true) {
        runOnUiThread {
            if (hard) previewWeb.clearCache(true)
            previewWeb.reload()
        }
    }

    fun navigatePreview(target: String): String? {
        val serverUrl = BbBridgeCoordinator.getActiveServerUrl(this)
        val trimmed = target.trim()
        val resolvedUrl = when {
            trimmed.startsWith("http://") || trimmed.startsWith("https://") -> {
                if (AndroidBridge.originRule(trimmed) == null || trimmed.length > 2048) {
                    return "Invalid URL \"$target\""
                }
                trimmed
            }
            trimmed.startsWith("/") -> {
                val base = previewWeb.url ?: currentUrl
                if (base != null && (base.startsWith("${EntryPages.ORIGIN}/") || base.startsWith("${EntryPages.EXTERNAL_ORIGIN}/"))) {
                    val baseOrigin = AndroidBridge.originRule(base) ?: EntryPages.ORIGIN
                    val baseParts = URI(base).rawPath?.trim('/')?.substringBefore('/')
                    if (baseParts.isNullOrEmpty()) return "Cannot resolve relative path from $base"
                    "$baseOrigin/$baseParts$trimmed"
                } else if (base != null && (base.startsWith("http://") || base.startsWith("https://"))) {
                    val rule = AndroidBridge.originRule(base) ?: return "Invalid current URL"
                    rule + trimmed
                } else {
                    val parsed = runCatching { EntryPages.parse(trimmed, serverUrl) }.getOrNull() ?: return "Cannot resolve \"$target\""
                    LocalPages.pageUrl(this, parsed, serverUrl) ?: return "Cannot resolve relative target \"$target\""
                }
            }
            else -> {
                val parsed = runCatching { EntryPages.parse(trimmed, serverUrl) }.getOrNull() ?: return "Invalid page \"$target\""
                LocalPages.pageUrl(this, parsed, serverUrl) ?: return "Cannot resolve page \"$target\""
            }
        }
        runOnUiThread {
            loadPreviewUrl(resolvedUrl, forceReload = true)
        }
        return null
    }

    fun setKeepAwake(awake: Boolean) {
        runOnUiThread {
            keepAwake = awake
            applyKeepAwakeFlag()
        }
    }

    fun onLocalPageUpdated(appId: String) {
        val active = currentApp ?: return
        if (active.id == appId && currentOrigin == EntryPages.ORIGIN && !SoundDoor.isRecording(previewWeb)) {
            reloadPreview(hard = false)
        }
    }

    fun previewStatus(): JSONObject = JSONObject()
        .put("active", true)
        .put("id", currentApp?.id ?: JSONObject.NULL)
        .put("title", currentApp?.title ?: JSONObject.NULL)
        .put("url", previewWeb.url ?: currentUrl ?: JSONObject.NULL)
        .put("keepAwake", keepAwake)
        .put("fullScreen", fullScreenMode)
        .put("previewMode", previewMode)

    private class Target(val app: LocalPages.WebApp, val url: String, val launch: WebAppLaunches.Launch?)

    private fun resolveTarget(intent: Intent?): Target? {
        if (intent == null) return null
        val serverUrl = BbBridgeCoordinator.getActiveServerUrl(this)
        val launch = WebAppLaunches.find(this, intent.getStringExtra(EXTRA_LAUNCH))
        val schemeId = intent.data?.takeIf { it.scheme == SCHEME_APP }?.host
        val app = WebAppIntentResolver.resolveApp(schemeId, launch) { id -> LocalPages.getWebApp(this, id) } ?: return null
        val hasRegistered = LocalPages.getWebApp(this, app.id) != null
        val url = if (app.page.startsWith("http://") || app.page.startsWith("https://")) {
            if (!WebAppIntentResolver.canLoadHttpUrl(app.page, hasRegistered, internalCall = launch != null)) return null
            app.page
        } else {
            val parsed = runCatching { EntryPages.parse(app.page, serverUrl) }.getOrNull() ?: return null
            LocalPages.pageUrl(this, parsed, serverUrl) ?: return null
        }
        return Target(app, url, launch)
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
        BbBridgeCoordinator.clearActiveWebApp(this)
        BbBridgeCoordinator.onActivityDestroyed(this)
        fileChooser.cancel()
        if (!previewGone) {
            SoundDoor.detach(previewWeb)
            BbWebViewHost.detach(previewWeb)
            previewWeb.destroy()
        }
        super.onDestroy()
    }

    companion object {
        const val ACTION_OPEN_WEBAPP = "com.t3tools.t3code.plus.control.ACTION_OPEN_WEBAPP"
        const val SCHEME_APP = "t3code-plus-app"
        const val LIVE_PREVIEW_ID = "live-preview"
        private const val EXTRA_LAUNCH = "com.t3tools.t3code.plus.control.WEBAPP_LAUNCH"
        private const val CRASH_LOOP_MS = 3000L

        fun appIntent(context: Context, appId: String): Intent = Intent(ACTION_OPEN_WEBAPP, Uri.parse("$SCHEME_APP://$appId"))
            .setClass(context, WebAppActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_DOCUMENT)
            .apply { if (context !is Activity) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }

        fun launchIntent(context: Context, launch: WebAppLaunches.Launch): Intent =
            appIntent(context, launch.appId).putExtra(EXTRA_LAUNCH, WebAppLaunches.record(context, launch))
    }
}
