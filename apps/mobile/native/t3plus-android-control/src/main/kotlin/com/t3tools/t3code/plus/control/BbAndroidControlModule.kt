package com.t3tools.t3code.plus.control

import android.app.Activity
import android.app.role.RoleManager
import android.content.Intent
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

class BbAndroidControlModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext), LifecycleEventListener {

    private val moduleScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    private val activityListener = object : BaseActivityEventListener() {
        override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
            BbBridgeCoordinator.onActivityResult(requestCode)
        }
    }

    override fun getName(): String = "T3PlusAndroidControl"

    override fun initialize() {
        super.initialize()
        BbBridgeCoordinator.setReactContext(reactContext)
        LitePairBridge.setContext(reactContext)
        reactContext.addActivityEventListener(activityListener)
        reactContext.addLifecycleEventListener(this)
    }

    override fun invalidate() {
        reactContext.removeActivityEventListener(activityListener)
        reactContext.removeLifecycleEventListener(this)
        reactContext.currentActivity?.let(BbBridgeCoordinator::onActivityDestroyed)
        BbBridgeCoordinator.setReactContext(null)
        LitePairBridge.setContext(null)
        moduleScope.cancel()
        super.invalidate()
    }

    override fun onHostResume() {
        BbBridgeCoordinator.foreground = true
    }

    override fun onHostPause() {
        BbBridgeCoordinator.foreground = false
    }

    override fun onHostDestroy() {
        BbBridgeCoordinator.foreground = false
        reactContext.currentActivity?.let(BbBridgeCoordinator::onActivityDestroyed)
    }

    @ReactMethod
    fun importExpoUpdate(target: String, url: String, sha256: String, size: Double, promise: Promise) {
        moduleScope.launch(Dispatchers.IO) {
            runCatching { PlusUpdateArchive.importRelease(reactContext, target, url, sha256, size.toLong()) }
                .onSuccess { promise.resolve(it) }
                .onFailure { promise.reject("UPDATE_ARCHIVE", it) }
        }
    }

    @ReactMethod
    fun getStatus(promise: Promise) {
        moduleScope.launch {
            runCatching {
                PhoneDoors(reactContext.applicationContext)
                    .status(BbBridgeCoordinator.getActiveServerUrl(reactContext))
                    .toString()
            }.onSuccess { promise.resolve(it) }
                .onFailure { promise.reject("STATUS_ERROR", it) }
        }
    }

    @ReactMethod
    fun requestRole(role: String, promise: Promise) {
        val activity = reactContext.currentActivity
        if (activity == null || role !in AndroidBridge.ROLES) {
            promise.resolve(Arguments.createMap().apply {
                putString("role", role)
                putBoolean("held", false)
            })
            return
        }
        BbBridgeCoordinator.requestRole(activity, role) {
            val roles = activity.getSystemService(RoleManager::class.java)
            val held = roles.isRoleHeld(AndroidBridge.ROLES.getValue(role).androidRole)
            promise.resolve(Arguments.createMap().apply {
                putString("role", role)
                putBoolean("held", held)
            })
        }
    }

    @ReactMethod
    fun openNativeScreen(screen: String) {
        val activity = reactContext.currentActivity ?: return
        val target = when (screen) {
            "roles" -> RolesActivity::class.java
            "permissions" -> PermissionsActivity::class.java
            "apps" -> AppsActivity::class.java
            "webapps" -> WebAppsActivity::class.java
            else -> return
        }
        activity.startActivity(Intent(activity, target))
    }

    @ReactMethod
    fun consumePendingNavigation(promise: Promise) {
        promise.resolve(BbBridgeCoordinator.consumePendingNavigation())
    }

    @ReactMethod
    fun dispatchBridge(messageJson: String, promise: Promise) {
        val settled = AtomicBoolean(false)
        val context = reactContext.currentActivity ?: reactContext.applicationContext
        BridgeDispatcher.handle(context, messageJson) { reply ->
            if (settled.compareAndSet(false, true)) {
                promise.resolve(reply)
            }
        }
    }

    @ReactMethod
    fun consumeLitePairRequest(promise: Promise) {
        promise.resolve(LitePairBridge.pendingPayload())
    }

    @ReactMethod
    fun completeLitePair(generation: Int, pairingUrl: String, promise: Promise) {
        moduleScope.launch {
            LitePairBridge.complete(generation, pairingUrl)
            promise.resolve(null)
        }
    }

    @ReactMethod
    fun failLitePair(generation: Int, reason: String, promise: Promise) {
        moduleScope.launch {
            LitePairBridge.fail(generation, reason)
            promise.resolve(null)
        }
    }

    @ReactMethod
    fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) = Unit

    @ReactMethod
    fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Int) = Unit
}
