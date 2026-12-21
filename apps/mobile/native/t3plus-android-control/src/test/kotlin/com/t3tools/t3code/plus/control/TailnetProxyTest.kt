package com.t3tools.t3code.plus.control

import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class TailnetProxyTest {
    private val host = "t3host-tablet.example.ts.net"
    private val systemProxy = Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", 9876))

    @Test fun onlyEligibleConnectionsUsePrivateProxy() {
        val selector = TailnetProxy(object : ProxySelector() {
            override fun select(uri: URI) = listOf(systemProxy)
            override fun connectFailed(uri: URI, sa: SocketAddress, ex: IOException) = Unit
        })
        val target = URI("https://$host/ws")
        assertEquals(systemProxy, selector.select(target).single())
        selector.enable(6789, "test")
        assertEquals(InetSocketAddress("127.0.0.1", 6789), selector.select(target).single().address())
        for (url in listOf("https://$host.evil.test/", "https://$host:8080/", "http://$host/",
            "https://other.example.ts.net/", "https://updates.t3plus.invalid/")) {
            assertEquals(systemProxy, selector.select(URI(url)).single())
        }
        selector.disable()
        assertEquals(systemProxy, selector.select(target).single())
    }

    @Test fun okHttpAuthenticatesTheTunnelForHttpsAndWebSocketsOnly() {
        val selector = TailnetProxy(null)
        val client = OkHttpClient.Builder().apply { selector.configure(this) }
            .callTimeout(5, TimeUnit.SECONDS).build()
        MockWebServer().use { server ->
            server.start()
            selector.enable(server.port, "per-process-token")
            for (scheme in listOf("https", "wss")) {
                server.enqueue(MockResponse().setResponseCode(403))
                val request = Request.Builder().url("$scheme://$host/ws").build()
                assertThrows(IOException::class.java) { client.newCall(request).execute().close() }
                val connect = requireNotNull(server.takeRequest(1, TimeUnit.SECONDS))
                assertEquals("CONNECT $host:443 HTTP/1.1", connect.requestLine)
                assertEquals("Bearer per-process-token", connect.getHeader("Proxy-Authorization"))
                assertNull(request.header("Proxy-Authorization"))
            }
            server.enqueue(MockResponse().setBody("ok"))
            client.newCall(Request.Builder().url(server.url("/")).build()).execute().close()
            assertNull(server.takeRequest().getHeader("Proxy-Authorization"))
        }
    }
}
