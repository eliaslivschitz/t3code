package expo.modules.t3nativecontrols

import android.content.Context
import android.content.pm.PackageManager
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3LitePairModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3LiteConnection")

    AsyncFunction("requestConnection") { request: String, promise: Promise ->
      callPlus("connection", request, promise)
    }

    AsyncFunction("reportRunningUpdate") { id: String, promise: Promise ->
      callPlus("runningUpdate", id, promise)
    }
  }

  private fun callPlus(method: String, request: String, promise: Promise) {
    val context = appContext.reactContext ?: return promise.reject("failed", "failed", null)
    // An independent Lite launch should not wake Plus again for an update it already saw.
    val receipt = if (method == "runningUpdate") context.getSharedPreferences("lite-update", Context.MODE_PRIVATE) else null
    if (receipt?.getString("reported", null) == request) return promise.resolve(null)
    val pm = context.packageManager
    try {
      val client = context.contentResolver.acquireUnstableContentProviderClient(AUTHORITY)
      if (client == null) {
        val installed = try {
          pm.getApplicationInfo(PLUS_PACKAGE, 0)
          true
        } catch (_: PackageManager.NameNotFoundException) { false }
        val reason = if (installed) "failed" else "plus_missing"
        promise.reject(reason, reason, null)
        return
      }
      client.use {
        val provider = pm.resolveContentProvider(AUTHORITY, 0)
        if (context.packageName != "local.t3.lite" || provider?.packageName != PLUS_PACKAGE ||
          provider.name != "com.t3tools.t3code.plus.control.LiteConnectionProvider" ||
          !pm.hasSigningCertificate(PLUS_PACKAGE, PLUS_DIGEST, PackageManager.CERT_INPUT_SHA256)) {
          promise.reject("denied", "denied", null)
          return
        }
        val reply = it.call(method, request, null)
        if (receipt != null) {
          if (reply != null) receipt.edit().putString("reported", request).apply()
          return promise.resolve(null)
        }
        val response = reply?.getString("response")
        if (response == null) {
          val reason = reply?.getString("error") ?: "not_connected"
          promise.reject(reason, reason, null)
        } else promise.resolve(response)
      }
    } catch (_: SecurityException) {
      promise.reject("denied", "denied", null)
    } catch (_: Exception) {
      promise.reject("not_connected", "not_connected", null)
    }
  }

  private companion object {
    const val PLUS_PACKAGE = "com.t3tools.t3code"
    const val AUTHORITY = "com.t3tools.t3code.liteconnection"
    val PLUS_DIGEST = "40b512db3a17af8cca4e263a715e1694887ff0d99d09bd9776ec9421223da8fe"
      .chunked(2).map { it.toInt(16).toByte() }.toByteArray()
  }
}
