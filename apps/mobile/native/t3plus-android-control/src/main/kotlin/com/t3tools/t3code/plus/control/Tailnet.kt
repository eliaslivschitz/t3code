package com.t3tools.t3code.plus.control

import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.Uri
import java.io.File
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient

// OkHttp keeps the original HTTPS/WSS origin for TLS, request proofs and cookies.
// Only the CONNECT handshake receives the per-process credential.
internal class TailnetProxy(private val fallback: ProxySelector?) : ProxySelector() {
    private class Endpoint(port: Int, val token: String) {
        val proxy = Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", port))
    }

    @Volatile private var endpoint: Endpoint? = null

    fun enable(port: Int, token: String) { endpoint = Endpoint(port, token) }
    fun disable() { endpoint = null }

    private fun accepts(uri: URI) =
        uri.scheme == "https" && (uri.port == 443 || uri.port == -1) &&
            uri.host?.let { it.startsWith("t3host-") && it.endsWith(".ts.net") } == true

    override fun select(uri: URI): List<Proxy> {
        val current = endpoint
        if (current != null && accepts(uri)) return listOf(current.proxy)
        return fallback?.select(uri) ?: listOf(Proxy.NO_PROXY)
    }

    override fun connectFailed(uri: URI, sa: SocketAddress, failure: IOException) {
        if (sa != endpoint?.proxy?.address()) fallback?.connectFailed(uri, sa, failure)
    }

    fun configure(builder: OkHttpClient.Builder) {
        builder.proxySelector(this).proxyAuthenticator { route, response ->
            val current = endpoint
            val request = response.request
            if (current == null || route?.proxy != current.proxy || request.method != "CONNECT" ||
                !accepts(request.url.toUri()) || request.header("Proxy-Authorization") != null
            ) null
            else request.newBuilder().header("Proxy-Authorization", "Bearer " + current.token).build()
        }
    }
}

object Tailnet {
    private external fun nativeStart(dir: String, token: String): Int
    private external fun nativeNetwork(snapshot: String): Boolean
    private external fun nativeStop()
    private external fun nativeStatus(login: Boolean): String

    private val worker = Dispatchers.IO.limitedParallelism(1)
    private val scope = CoroutineScope(SupervisorJob() + worker)
    private val proxy = TailnetProxy(ProxySelector.getDefault())
    private var manager: ConnectivityManager? = null
    private var stateDirectory: File? = null
    private var network: Network? = null
    private var started = false
    private var installed = false

    private fun directory(app: Context) = File(app.noBackupFilesDir, "t3plus-tailnet")
    private fun marker(app: Context) = File(directory(app), "enabled")

    @Synchronized
    fun configure(app: Application, builder: OkHttpClient.Builder) {
        if (Application.getProcessName() != app.packageName) return
        proxy.configure(builder)
        if (installed) return
        installed = true
        scope.launch {
            if (marker(app).isFile) runCatching { start(app) }
        }
    }

    private fun start(app: Context) {
        if (started) return
        val dir = directory(app)
        check(dir.isDirectory || dir.mkdirs())
        stateDirectory = dir
        System.loadLibrary("t3tailnet")
        val cm = app.getSystemService(ConnectivityManager::class.java)
        if (manager == null) {
            cm.registerDefaultNetworkCallback(callback)
            manager = cm
        }
        open(cm, dir)
    }

    private fun open(cm: ConnectivityManager, dir: File) {
        network = cm.activeNetwork
        check(nativeNetwork(AndroidLinks.snapshot(cm, network)))
        val token = UUID.randomUUID().toString()
        val port = nativeStart(dir.absolutePath, token)
        check(port > 0)
        started = true
        proxy.enable(port, token)
    }

    private fun closeNode() {
        proxy.disable()
        if (started) nativeStop()
        started = false
    }

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onLinkPropertiesChanged(changed: Network, properties: LinkProperties) = refresh()
        override fun onLost(lost: Network) = refresh()

        private fun refresh() {
            scope.launch {
                val cm = manager ?: return@launch
                val next = cm.activeNetwork
                val previous = network
                network = next
                runCatching {
                    // tsnet on Android would otherwise keep its old network until its next poll.
                    if (next != null && next != previous && nativeStatus(false) == "connected") {
                        closeNode()
                        open(cm, stateDirectory ?: return@launch)
                    } else {
                        nativeNetwork(AndroidLinks.snapshot(cm, next))
                    }
                }
            }
        }
    }

    suspend fun action(context: Context, action: String): String = withContext(worker) {
        val app = context.applicationContext
        val dir = directory(app)
        when (action) {
            "status" -> Unit
            "connect" -> {
                if (started && nativeStatus(false) == "unavailable") closeNode()
                start(app)
                check(marker(app).isFile || marker(app).createNewFile())
                // The URL stays native and is opened only in response to the user's tap.
                for (attempt in 0..48) {
                    if (!started) break
                    val state = nativeStatus(true)
                    if (state.startsWith("https://login.tailscale.com/a/")) {
                        app.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(state)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                        break
                    }
                    if (state != "connecting") break
                    delay(250)
                }
            }
            "disconnect", "forget" -> {
                check(!marker(app).exists() || marker(app).delete())
                manager?.unregisterNetworkCallback(callback)
                manager = null
                closeNode()
                stateDirectory = null
                if (action == "forget") check(!dir.exists() || dir.deleteRecursively())
            }
            else -> error("Unknown Tailscale action")
        }
        when {
            started -> nativeStatus(false)
            marker(app).isFile -> "unavailable"
            dir.isDirectory -> "paused"
            else -> "off"
        }
    }
}
