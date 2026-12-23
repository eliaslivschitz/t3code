package com.t3tools.tailnet

import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

class TailnetProxyTest {
  private val original = ProxySelector.getDefault()

  @After fun putBack() = ProxySelector.setDefault(original)

  @Test fun onlyTailscaleAddressesUseTheProxy() {
    val phones = Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", 9876))
    val tailscale = Proxy(Proxy.Type.SOCKS, InetSocketAddress("127.0.0.1", 6789))
    ProxySelector.setDefault(
      object : ProxySelector() {
        override fun select(uri: URI) = listOf(phones)

        override fun connectFailed(uri: URI, address: SocketAddress, failure: IOException) = Unit
      }
    )
    var port = 6789
    val selector = TailnetProxy { port }
    // Each change of network installs it again.
    repeat(2) { selector.install() }

    val through = listOf(
      "https://legion.example.ts.net/ws",
      "http://LEGION.example.TS.net:3773/",
      "http://100.64.0.1:3773/",
      "http://100.127.255.254/",
      "http://[fd7a:115c:a1e0::2d]:3773/",
    )
    val past = listOf(
      "https://legion.example.ts.net.evil.test/",
      "https://ts.net/",
      "http://100.63.0.1/",
      "http://100.128.0.1/",
      "http://100.64.0.1.evil.test/",
      "http://192.168.1.4:3773/",
      "http://[fd7a:115c:a1e1::2d]/",
    )
    for (url in through) assertEquals(url, listOf(tailscale), choose(url))
    for (url in past) assertEquals(url, listOf(phones), choose(url))

    port = 0 // The owner turned Tailscale off.
    for (url in through) assertEquals(url, listOf(phones), choose(url))
  }

  private fun choose(url: String) = ProxySelector.getDefault().select(URI(url))
}
