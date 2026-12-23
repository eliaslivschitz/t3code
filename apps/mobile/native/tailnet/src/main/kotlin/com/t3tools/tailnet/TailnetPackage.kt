package com.t3tools.tailnet

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class TailnetPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(TailnetModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}

internal class TailnetModule(context: ReactApplicationContext) :
  ReactContextBaseJavaModule(context) {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

  override fun getName() = "T3Tailnet"

  @ReactMethod
  fun update(action: String, promise: Promise) {
    scope.launch {
      runCatching { Tailnet.update(action) }
        .onSuccess(promise::resolve)
        .onFailure { promise.reject("TAILNET", "Could not update the Tailscale connection.") }
    }
  }
}
