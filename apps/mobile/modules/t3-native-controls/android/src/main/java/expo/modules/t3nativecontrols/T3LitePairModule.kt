package expo.modules.t3nativecontrols

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Intent
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3LitePairModule : Module() {
  private var pending: Promise? = null

  override fun definition() = ModuleDefinition {
    Name("T3LitePair")

    AsyncFunction("requestPairing") { environmentId: String, promise: Promise ->
      if (pending != null) {
        promise.reject("BUSY", "cancelled", null)
        return@AsyncFunction
      }
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject("UNAVAILABLE", "cancelled", null)
        return@AsyncFunction
      }
      val intent = Intent().setComponent(
        ComponentName(PLUS_PACKAGE, "com.t3tools.t3code.plus.control.LitePairActivity"),
      ).putExtra("environmentId", environmentId)
      pending = promise
      try {
        activity.startActivityForResult(intent, REQUEST)
      } catch (_: ActivityNotFoundException) {
        pending = null
        promise.reject("PLUS_MISSING", "T3Code+ is not installed.", null)
      }
    }.runOnQueue(Queues.MAIN)

    OnActivityResult { _, (requestCode, resultCode, data) ->
      if (requestCode != REQUEST) return@OnActivityResult
      val promise = pending ?: return@OnActivityResult
      pending = null
      if (resultCode == Activity.RESULT_OK) {
        val url = data?.getStringExtra("pairingUrl")
        if (url.isNullOrBlank()) promise.reject("PLUS_REFUSED", "mint_failed", null)
        else promise.resolve(url)
      } else {
        promise.reject("PLUS_REFUSED", data?.getStringExtra("error") ?: "cancelled", null)
      }
    }
  }

  private companion object {
    const val PLUS_PACKAGE = "com.t3tools.t3code"
    const val REQUEST = 48151
  }
}
