package com.t3tools.tailnet

import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI

private val ADDRESS =
  Regex("""100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}""")

private fun isTailscale(host: String?) = host != null &&
  (
    host.endsWith(".ts.net", ignoreCase = true) ||
      ADDRESS.matches(host) ||
      host.startsWith("[fd7a:115c:a1e0:", ignoreCase = true)
    )

/**
 * Android's HTTP clients ask this which proxy to use. Tailscale addresses go to the proxy at `port`,
 * and everything else goes where it went before.
 */
internal class TailnetProxy(private val port: () -> Int) : ProxySelector() {
  @Volatile private var others: ProxySelector? = null

  /** Also needed after a change of network, when Android can put its own selector back. */
  fun install() {
    val current = getDefault()
    if (current === this) return
    others = current
    setDefault(this)
  }

  override fun select(uri: URI): List<Proxy> {
    val port = if (isTailscale(uri.host)) port() else 0
    // No second choice here: OkHttp would keep to it after the proxy failed once.
    if (port > 0) return listOf(Proxy(Proxy.Type.SOCKS, InetSocketAddress("127.0.0.1", port)))
    return others?.select(uri) ?: listOf(Proxy.NO_PROXY)
  }

  override fun connectFailed(uri: URI, address: SocketAddress, failure: IOException) {
    if (!isTailscale(uri.host)) others?.connectFailed(uri, address, failure)
  }
}
