package com.t3tools.t3code.plus.control

import java.net.URI

object ServerTrust {
    const val INSECURE_MESSAGE =
        "This phone's T3 server is plain http on a public address: T3Code+ opens the Android bridge only to https or a private-network server"

    private val PRIVATE_SUFFIXES = listOf(".localhost", ".local", ".lan", ".home.arpa", ".internal", ".ts.net")

    fun trustedOrigin(url: String): String? {
        val origin = AndroidBridge.originRule(url) ?: return null
        if (origin.startsWith("https://")) return origin
        val host = runCatching { URI(url).host }.getOrNull()?.lowercase()?.removePrefix("[")?.removeSuffix("]") ?: return null
        return origin.takeIf { isPrivateHost(host) }
    }

    fun isPrivateHost(host: String): Boolean {
        if (host.isEmpty()) return false
        if (host == "localhost" || PRIVATE_SUFFIXES.any(host::endsWith)) return true
        if (':' in host) return isPrivateIpv6(host)
        val octets = ipv4(host)
        if (octets != null) return isPrivateIpv4(octets)
        return '.' !in host
    }

    private fun ipv4(host: String): List<Int>? {
        val parts = host.split('.')
        if (parts.size != 4) return null
        val octets = parts.map { part -> part.toIntOrNull()?.takeIf { it in 0..255 && part.isNotEmpty() } ?: return null }
        return octets
    }

    private fun isPrivateIpv4(o: List<Int>): Boolean {
        val (a, b) = o
        return a == 10 || a == 127 ||
            (a == 172 && b in 16..31) ||
            (a == 192 && b == 168) ||
            (a == 169 && b == 254) ||
            (a == 100 && b in 64..127)
    }

    private fun isPrivateIpv6(host: String): Boolean =
        host == "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")
}
