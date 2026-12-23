package expo.modules.t3previewtunnel

import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebViewFeature

/**
 * The proxy setting that every web view of the app shares. A tunnel view needs it for loopback, and
 * an app with a SOCKS proxy of its own needs it for that proxy's hosts, so both are kept here.
 * Call it on the main thread.
 */
object WebViewProxy {
  private val LOOPBACK =
    listOf("localhost", "localhost.", "*.localhost", "*.localhost.", "127.0.0.0/8", "[::1]")
  private var appHosts = emptyList<String>()
  private var tunnelPort = 0

  /** The app's own proxy on 127.0.0.1, or 0. */
  @Volatile internal var appPort = 0
    private set

  /** Sends `hosts` through the app's own SOCKS proxy on 127.0.0.1. Port 0 ends it. */
  fun useApp(hosts: List<String>, port: Int) {
    if (!supports(WebViewFeature.PROXY_OVERRIDE_REVERSE_BYPASS)) return
    appHosts = hosts
    appPort = port
    apply {}
  }

  /** Sends loopback to a tunnel's listener. False when this web view cannot. */
  internal fun openTunnel(port: Int, onSet: Runnable): Boolean {
    if (!supports(WebViewFeature.PROXY_OVERRIDE)) return false
    tunnelPort = port
    return apply(onSet)
  }

  internal fun closeTunnel(port: Int) {
    if (tunnelPort != port) return
    tunnelPort = 0
    apply {}
  }

  private fun supports(feature: String) =
    runCatching { WebViewFeature.isFeatureSupported(feature) }.getOrDefault(false)

  private fun apply(onSet: Runnable): Boolean {
    val tunnelPort = tunnelPort
    val port = if (tunnelPort != 0) tunnelPort else appPort
    if (port == 0) {
      ProxyController.getInstance().clearProxyOverride({ it.run() }, onSet)
      return true
    }
    // Older WebViews reject `socks5://`; their `socks://` is SOCKS4, which the listener speaks too.
    return listOf("socks5", "socks").any { scheme ->
      val config = ProxyConfig.Builder().addProxyRule("$scheme://127.0.0.1:$port")
      if (appPort == 0) {
        // `*` loads everything directly, and the implicit-rule removal after it takes loopback back
        // out of that bypass, the same split the desktop app makes with `*,<-loopback>`.
        config.addBypassRule("*").removeImplicitRules()
      } else {
        // Reversed, the list names the only hosts that use the proxy.
        config.setReverseBypassEnabled(true)
        val hosts = if (tunnelPort != 0) appHosts + LOOPBACK else appHosts
        hosts.forEach(config::addBypassRule)
      }
      runCatching {
        ProxyController.getInstance().setProxyOverride(config.build(), { it.run() }, onSet)
      }.isSuccess
    }
  }
}
