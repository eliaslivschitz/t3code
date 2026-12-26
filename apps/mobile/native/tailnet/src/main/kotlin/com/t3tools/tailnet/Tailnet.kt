package com.t3tools.tailnet

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import expo.modules.t3previewtunnel.WebViewProxy
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Tailscale as a part of the app, with no VPN and no other app. It runs in this process behind a
 * proxy on 127.0.0.1, and every HTTP client and web view here reaches Tailscale addresses through it.
 * It is on unless the owner turned it off.
 */
object Tailnet {
  private external fun nativeNetwork(snapshot: String)
  private external fun nativeOpen(dir: String, name: String): Int
  private external fun nativeNeed(need: Int)
  private external fun nativeStatus(login: Boolean): String

  // The numbers match `need` in main.go.
  private const val OFF = 0
  private const val HIDDEN = 1
  private const val SHOWN = 2

  private const val PROXY_WAIT_SECONDS = 2L
  private const val POLL_MS = 250L
  private const val LOGIN_WAIT_MS = 12_000L
  private const val SETTLE_WAIT_MS = 30_000L
  private val WEB_HOSTS = listOf("*.ts.net", "100.64.0.0/10", "fd7a:115c:a1e0::/48")

  /** Everything native happens here, one call at a time. */
  private val worker = Dispatchers.IO.limitedParallelism(1)
  private val scope = CoroutineScope(SupervisorJob() + worker)
  private val main = Handler(Looper.getMainLooper())
  private val selector = TailnetProxy(::proxyPort)

  private lateinit var app: Application
  private lateinit var name: String

  /** The proxy's port, once it is open. 0 when it could not start. */
  @Volatile private var port = CompletableFuture<Int>()
  private var webViews = false

  @Volatile private var on = false

  @Volatile private var activities = 0

  // T3 Plus is signed in here since before T3 Lite had Tailscale. Another name would sign it out.
  private val folder get() = File(app.noBackupFilesDir, "t3plus-tailnet")
  private val offMark get() = File(folder, "off")

  /**
   * Call it from `attachBaseContext`, because an HTTP client keeps the proxy it was built with.
   * `name` is what Tailscale calls this app the first time it signs in.
   */
  fun install(app: Application, name: String) {
    if (Application.getProcessName() != app.packageName) return
    this.app = app
    this.name = name
    on = !offMark.exists()
    selector.install()
    app.registerActivityLifecycleCallbacks(
      object : Application.ActivityLifecycleCallbacks {
        override fun onActivityStarted(activity: Activity) {
          if (activities++ == 0) follow()
        }

        override fun onActivityStopped(activity: Activity) {
          if (--activities == 0) follow()
        }

        override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit

        override fun onActivityResumed(activity: Activity) = Unit

        override fun onActivityPaused(activity: Activity) = Unit

        override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit

        override fun onActivityDestroyed(activity: Activity) = Unit
      }
    )
  }

  private fun follow(used: Boolean = false) = scope.launch { need(used) }

  /** Starts, rests or stops Tailscale. Nothing loads until a screen or a request needs it. */
  private fun need(used: Boolean = false) {
    selector.install()
    if (!port.isDone && on && (used || activities > 0)) port.complete(open())
    val ready = port.getNow(0)
    if (ready <= 0) return
    nativeNeed(
      when {
        !on -> OFF
        activities > 0 -> SHOWN
        else -> HIDDEN
      }
    )
    // The first setting starts the web view engine. A process without a screen has no use for it.
    if (webViews == on || (on && activities == 0)) return
    webViews = on
    val use = if (on) ready else 0
    main.post { WebViewProxy.useApp(WEB_HOSTS, use) }
  }

  private fun open(): Int = runCatching {
    System.loadLibrary("t3tailnet")
    check(folder.isDirectory || folder.mkdirs())
    val manager = app.getSystemService(ConnectivityManager::class.java)
    nativeNetwork(AndroidLinks.snapshot(manager, manager.activeNetwork))
    val hostname = installationHostname(folder, name, Build.MODEL)
    nativeOpen(folder.absolutePath, hostname).also {
      if (it > 0) manager.registerDefaultNetworkCallback(networks(manager))
    }
  }.getOrDefault(0)

  private fun networks(manager: ConnectivityManager) =
    object : ConnectivityManager.NetworkCallback() {
      override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) = changed()

      override fun onLost(network: Network) = changed()

      private fun changed() {
        scope.launch {
          selector.install()
          runCatching { nativeNetwork(AndroidLinks.snapshot(manager, manager.activeNetwork)) }
        }
      }
    }

  private fun proxyPort(): Int {
    if (!on) return 0
    if (!port.isDone) follow(used = true)
    return runCatching { port.get(PROXY_WAIT_SECONDS, TimeUnit.SECONDS) }.getOrDefault(0)
  }

  internal suspend fun update(action: String): String = withContext(worker) {
    when (action) {
      "status" -> Unit
      "settle" -> waitWhileConnecting(SETTLE_WAIT_MS)
      "connect" -> {
        // What failed to start gets a new start.
        if (status() == "unavailable") {
          if (port.getNow(0) > 0) nativeNeed(OFF) else if (port.isDone) port = CompletableFuture()
        }
        turn(true)
        openLogin()
      }
      "disconnect" -> turn(false)
      "forget" -> {
        turn(false)
        check(folder.deleteRecursively())
        turn(false)
      }
      else -> error("Unknown Tailscale action")
    }
    status()
  }

  private fun turn(next: Boolean) {
    check(folder.isDirectory || folder.mkdirs())
    check(if (next) !offMark.exists() || offMark.delete() else offMark.exists() || offMark.createNewFile())
    on = next
    need()
  }

  private fun status(): String = when {
    !on -> if (File(folder, "tailscaled.state").exists()) "paused" else "off"
    port.getNow(0) > 0 -> nativeStatus(false)
    else -> "unavailable"
  }

  private suspend fun waitWhileConnecting(limitMs: Long, state: () -> String = ::status): String {
    var waited = 0L
    while (state() == "connecting" && waited < limitMs) {
      delay(POLL_MS)
      waited += POLL_MS
    }
    return state()
  }

  /** The address signs a device in, so it stays here and opens only after the owner's tap. */
  private suspend fun openLogin() {
    if (port.getNow(0) <= 0) return
    val state = waitWhileConnecting(LOGIN_WAIT_MS) { nativeStatus(true) }
    if (state.startsWith("https://")) {
      app.startActivity(
        Intent(Intent.ACTION_VIEW, Uri.parse(state)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      )
    }
  }
}

private const val MAX_HOSTNAME_LENGTH = 63

/** Keep legacy Plus names. A new node must still request its model suffix after tsnet writes state. */
internal fun installationHostname(folder: File, base: String, model: String?): String {
  val marker = File(folder, "model-hostname")
  if (!marker.exists() && File(folder, "tailscaled.state").exists() && base == "t3plus-android") {
    return base
  }
  if (!marker.exists()) marker.createNewFile()
  return deviceHostname(base, model)
}

/** Builds a Tailscale-safe hostname with the device model so two phones are distinguishable. */
internal fun deviceHostname(base: String, model: String?): String {
  val cleanBase = sanitizeLabel(base).ifEmpty { "t3-android" }
  val cleanModel = sanitizeLabel(model.orEmpty())
  if (cleanModel.isEmpty()) return cleanBase.take(MAX_HOSTNAME_LENGTH).trimEnd('-')
  return "$cleanBase-$cleanModel".take(MAX_HOSTNAME_LENGTH).trimEnd('-')
}

private fun sanitizeLabel(raw: String): String =
  raw.lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-')
