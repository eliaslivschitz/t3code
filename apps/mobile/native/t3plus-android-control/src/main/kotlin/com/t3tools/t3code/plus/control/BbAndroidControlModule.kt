package com.t3tools.t3code.plus.control

import android.app.Activity
import android.app.role.RoleManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.SharedPreferences
import android.os.PowerManager
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.t3tools.t3code.plus.control.doors.InstallDoor
import com.t3tools.t3code.plus.control.mailbox.MailboxEnrollment
import com.t3tools.t3code.plus.control.mailbox.MailboxEnrollmentStore
import com.t3tools.t3code.plus.control.mailbox.MailboxKeyStore
import com.t3tools.t3code.plus.control.mailbox.UpdateMailboxExecutor
import com.t3tools.t3code.plus.control.mailbox.UpdateMailboxScheduler
import com.t3tools.t3code.plus.control.mailbox.UpdateMailboxSelfTest
import com.t3tools.t3code.plus.control.mailbox.UpdateNews
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

class BbAndroidControlModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext), LifecycleEventListener {

    private val moduleScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    private val studioPage = StudioPage(reactContext)
    private val dictationPage = StudioPage(reactContext, modelsOnly = true)

    private val updateListener = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
        if (UpdateNews.changed(key) && reactContext.hasActiveReactInstance()) {
            reactContext.emitDeviceEvent("t3UpdateNewsChanged", null)
        }
    }

    private val foregroundChecks = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    // A foreground check must not turn into queued work after the user leaves the app.
    private fun checkUpdatesOnOpen() {
        foregroundChecks.launch {
            if (!BbBridgeCoordinator.foreground || reactContext.currentActivity == null ||
                !reactContext.batterySaverOn()
            ) return@launch
            runCatching { UpdateMailboxExecutor.drainAll(reactContext, onOpen = true) }
        }
    }

    private var lastPowerSave = reactContext.batterySaverOn()
    private val powerReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            reconcilePowerMode()
        }
    }

    private fun reconcilePowerMode() {
        // Android can reject a background service start. Retry on resume without changing the preference.
        runCatching { ThreadSyncService.reconcile(reactContext) }
        val saving = reactContext.batterySaverOn()
        if (saving == lastPowerSave) return
        lastPowerSave = saving
        if (!saving) {
            moduleScope.launch(Dispatchers.IO) {
                runCatching { UpdateMailboxScheduler.enqueueImmediateDrain(reactContext.applicationContext) }
            }
        }
        if (reactContext.hasActiveReactInstance()) {
            reactContext.emitDeviceEvent("t3PowerModeChanged", saving)
        }
    }

    private val activityListener = object : BaseActivityEventListener() {
        override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
            BbBridgeCoordinator.onActivityResult(requestCode)
        }
    }

    override fun getName(): String = "T3PlusAndroidControl"

    override fun initialize() {
        super.initialize()
        BbBridgeCoordinator.setReactContext(reactContext)
        reactContext.addActivityEventListener(activityListener)
        reactContext.addLifecycleEventListener(this)
        ContextCompat.registerReceiver(
            reactContext, powerReceiver, IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        UpdateNews.preferences(reactContext).registerOnSharedPreferenceChangeListener(updateListener)
        moduleScope.launch(Dispatchers.IO) {
            runCatching { UpdateMailboxScheduler.ensurePeriodicScheduled(reactContext.applicationContext) }
        }
    }

    override fun invalidate() {
        reactContext.removeActivityEventListener(activityListener)
        reactContext.removeLifecycleEventListener(this)
        reactContext.unregisterReceiver(powerReceiver)
        UpdateNews.preferences(reactContext).unregisterOnSharedPreferenceChangeListener(updateListener)
        reactContext.currentActivity?.let(BbBridgeCoordinator::onActivityDestroyed)
        BbBridgeCoordinator.setReactContext(null)
        LitePairBridge.setHost(null)
        foregroundChecks.cancel()
        moduleScope.cancel()
        UiThreadUtil.runOnUiThread {
            studioPage.close()
            dictationPage.close()
        }
        super.invalidate()
    }

    override fun onHostResume() {
        BbBridgeCoordinator.foreground = true
        reconcilePowerMode()
        checkUpdatesOnOpen()
    }

    override fun onHostPause() {
        BbBridgeCoordinator.foreground = false
        foregroundChecks.coroutineContext.cancelChildren()
    }

    override fun onHostDestroy() {
        BbBridgeCoordinator.foreground = false
        foregroundChecks.coroutineContext.cancelChildren()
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
    fun getUpdateNotice(promise: Promise) {
        moduleScope.launch(Dispatchers.IO) {
            runCatching {
                val updates = UpdateReview.read(reactContext).filter { it.available }
                Arguments.createMap().apply {
                    putBoolean("available", updates.isNotEmpty())
                    putString("detail", if (updates.isEmpty()) reactContext.getString(R.string.update_empty)
                        else updates.joinToString("  ·  ") { it.summary })
                }
            }.onSuccess { promise.resolve(it) }
                .onFailure { promise.reject("UPDATE_NOTICE", it) }
        }
    }

    @ReactMethod
    fun getAccessHistory(promise: Promise) {
        moduleScope.launch(Dispatchers.IO) {
            runCatching { AccessHistory.snapshot(reactContext.applicationContext) }
                .onSuccess { promise.resolve(it) }
                .onFailure { promise.reject("ACCESS_HISTORY", it) }
        }
    }

    @ReactMethod
    fun clearAccessHistory(promise: Promise) {
        moduleScope.launch(Dispatchers.IO) {
            runCatching {
                AccessHistory.clear(reactContext.applicationContext)
                AccessHistory.snapshot(reactContext.applicationContext)
            }.onSuccess { promise.resolve(it) }
                .onFailure { promise.reject("ACCESS_HISTORY", it) }
        }
    }

    /** Only for the settings screen. No bridge method reaches it, so an agent cannot turn it on. */
    @ReactMethod
    fun getAgentReads(promise: Promise) = resolveAgentReads(promise) {}

    @ReactMethod
    fun setAgentReads(kind: String, on: Boolean, promise: Promise) =
        resolveAgentReads(promise) { AgentReads.set(it, AgentReads.Kind.entries.first { k -> k.key == kind }, on) }

    private fun resolveAgentReads(promise: Promise, change: (Context) -> Unit) {
        moduleScope.launch(Dispatchers.IO) {
            runCatching {
                val context = reactContext.applicationContext
                change(context)
                Arguments.createMap().apply {
                    AgentReads.Kind.entries.forEach { putBoolean(it.key, AgentReads.allowed(context, it)) }
                }
            }.onSuccess { promise.resolve(it) }
                .onFailure { promise.reject("AGENT_READS", it) }
        }
    }

    @ReactMethod
    fun getControlConsentStatus(promise: Promise) = resolveControlConsent(promise) {}

    @ReactMethod
    fun stopControlConsent(promise: Promise) = resolveControlConsent(promise) { ControlConsent.stopFromHost() }

    @ReactMethod
    fun setControlConsentPaused(paused: Boolean, promise: Promise) =
        resolveControlConsent(promise) { ControlConsent.setPausedFromHost(paused) }

    private fun resolveControlConsent(promise: Promise, change: () -> Unit) {
        moduleScope.launch {
            runCatching {
                change()
                ControlConsent.statusSnapshot(reactContext.applicationContext).toString()
            }.onSuccess { promise.resolve(it) }
                .onFailure { promise.reject("CONTROL_CONSENT", it) }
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
            "updates" -> Intent(activity, UpdatesActivity::class.java)
            "roles" -> Intent(activity, RolesActivity::class.java)
            "permissions" -> Intent(activity, PermissionsActivity::class.java)
            "apps" -> Intent(activity, AppsActivity::class.java)
            "webapps" -> Intent(activity, WebAppsActivity::class.java)
            else -> return
        }
        activity.startActivity(target)
    }

    @ReactMethod
    fun attachDictationModels(viewTag: Double, promise: Promise) {
        moduleScope.launch {
            runCatching { dictationPage.attach(viewTag.toInt()) }
                .onSuccess { promise.resolve(null) }
                .onFailure { promise.reject("DICTATION_MODELS", it) }
        }
    }

    @ReactMethod
    fun releaseDictationModels() {
        moduleScope.launch {
            delay(2_000)
            dictationPage.closeIfGone()
        }
    }

    /** Resolves with the copy of the studio that was pushed to this phone, when that is the one to open. */
    @ReactMethod
    fun attachStudioPage(viewTag: Double, promise: Promise) {
        moduleScope.launch {
            runCatching {
                studioPage.attach(viewTag.toInt())
                withContext(Dispatchers.IO) { LocalPages.pushedStudio(reactContext) }
            }.onSuccess { promise.resolve(it) }
                .onFailure { promise.reject("STUDIO_PAGE", it) }
        }
    }

    /** Folding the phone looks the same to the screen as leaving it, but keeps the page. */
    @ReactMethod
    fun releaseStudioPage() {
        moduleScope.launch {
            // React takes the view away only after the screen has called this.
            delay(2_000)
            studioPage.closeIfGone()
        }
    }

    @ReactMethod
    fun consumePendingNavigation(promise: Promise) {
        promise.resolve(BbBridgeCoordinator.consumePendingNavigation())
    }

    @ReactMethod
    fun dispatchBridge(messageJson: String, promise: Promise) {
        val settled = AtomicBoolean(false)
        val context = reactContext.currentActivity ?: reactContext.applicationContext
        BridgeDispatcher.handle(context, messageJson, fromAgent = true) { reply ->
            if (settled.compareAndSet(false, true)) {
                promise.resolve(reply)
            }
        }
    }

    @ReactMethod
    fun setLiteConnectionReady(ready: Boolean) {
        LitePairBridge.setHost(if (ready) reactContext else null)
    }

    @ReactMethod
    fun completeLiteConnection(id: String, response: String?, reason: String?) {
        LitePairBridge.complete(id, response, reason)
    }

    @ReactMethod
    fun getMailboxPublicJwk(environmentId: String, promise: Promise) {
        moduleScope.launch(Dispatchers.IO) {
            runCatching { MailboxKeyStore.publicJwk(environmentId).toString() }
                .onSuccess { promise.resolve(it) }
                .onFailure { promise.reject("MAILBOX_KEY", it) }
        }
    }

    @ReactMethod
    fun saveMailboxEnrollment(configJson: String, promise: Promise) {
        moduleScope.launch(Dispatchers.IO) {
            runCatching {
                val obj = JSONObject(configJson)
                val appCtx = reactContext.applicationContext
                val token = if (obj.has("mailboxToken") && !obj.isNull("mailboxToken")) {
                    obj.optString("mailboxToken").ifBlank { null }
                } else {
                    null
                }
                MailboxEnrollmentStore.saveOrExtendEnrollment(
                    context = appCtx,
                    environmentId = obj.getString("environmentId"),
                    baseUrl = obj.getString("baseUrl"),
                    clientId = obj.getString("clientId"),
                    enrollmentId = obj.getString("enrollmentId"),
                    mailboxToken = token,
                    expiresAt = obj.getString("expiresAt"),
                )
                UpdateMailboxScheduler.ensurePeriodicScheduled(appCtx)
                if (appCtx.batterySaverOn()) {
                    checkUpdatesOnOpen()
                } else {
                    UpdateMailboxScheduler.enqueueImmediateDrain(appCtx)
                }
            }.onSuccess { promise.resolve(true) }
                .onFailure { promise.reject("MAILBOX_ENROLL", it) }
        }
    }

    @ReactMethod
    fun removeMailboxEnrollment(environmentId: String, promise: Promise) {
        moduleScope.launch(Dispatchers.IO) {
            runCatching {
                val appCtx = reactContext.applicationContext
                MailboxEnrollmentStore.removeEnrollment(appCtx, environmentId)
                if (MailboxEnrollmentStore.listEnrollments(appCtx).isEmpty()) {
                    UpdateMailboxScheduler.cancelAll(appCtx)
                }
            }.onSuccess { promise.resolve(true) }
                .onFailure { promise.reject("MAILBOX_REMOVE", it) }
        }
    }

    @ReactMethod
    fun clearAllMailboxEnrollments(promise: Promise) {
        moduleScope.launch(Dispatchers.IO) {
            runCatching {
                val appCtx = reactContext.applicationContext
                UpdateMailboxScheduler.cancelAll(appCtx)
                MailboxEnrollmentStore.clearAllEnrollments(appCtx)
            }.onSuccess { promise.resolve(true) }
                .onFailure { promise.reject("MAILBOX_CLEAR", it) }
        }
    }

    @ReactMethod
    fun setBackgroundUpdatesEnabled(enabled: Boolean, promise: Promise) {
        if (!enabled) foregroundChecks.coroutineContext.cancelChildren()
        moduleScope.launch(Dispatchers.IO) {
            runCatching {
                val appCtx = reactContext.applicationContext
                MailboxEnrollmentStore.setEnabled(appCtx, enabled)
                if (!enabled) {
                    UpdateMailboxScheduler.cancelAll(appCtx)
                    MailboxEnrollmentStore.clearAllEnrollments(appCtx)
                } else if (MailboxEnrollmentStore.listEnrollments(appCtx).isNotEmpty()) {
                    UpdateMailboxScheduler.ensurePeriodicScheduled(appCtx)
                    UpdateMailboxScheduler.enqueueImmediateDrain(appCtx)
                }
                UpdateMailboxSelfTest.buildStatusJson(appCtx).toString()
            }.onSuccess { promise.resolve(it) }
                .onFailure { promise.reject("MAILBOX_TOGGLE", it) }
        }
    }

    @ReactMethod
    fun drainUpdateMailboxNow(promise: Promise) {
        moduleScope.launch(Dispatchers.IO) {
            runCatching {
                UpdateMailboxScheduler.enqueueImmediateDrain(reactContext.applicationContext, manual = true)
            }.onSuccess { promise.resolve(true) }
                .onFailure { promise.reject("MAILBOX_DRAIN", it) }
        }
    }

    @ReactMethod
    fun getMailboxStatus(promise: Promise) {
        moduleScope.launch(Dispatchers.IO) {
            runCatching { UpdateMailboxSelfTest.buildStatusJson(reactContext.applicationContext).toString() }
                .onSuccess { promise.resolve(it) }
                .onFailure { promise.reject("MAILBOX_STATUS", it) }
        }
    }

    @ReactMethod
    fun runMailboxSelfTest(environmentId: String?, promise: Promise) {
        moduleScope.launch(Dispatchers.IO) {
            runCatching { UpdateMailboxSelfTest.run(reactContext.applicationContext, environmentId).toString() }
                .onSuccess { promise.resolve(it) }
                .onFailure { promise.reject("MAILBOX_SELFTEST", it) }
        }
    }

    @ReactMethod
    fun openStagedUpdateInstaller(target: String, promise: Promise) {
        moduleScope.launch(Dispatchers.IO) {
            runCatching {
                val appCtx = reactContext.applicationContext
                val staged = MailboxEnrollmentStore.getStagedApk(appCtx, target) ?: return@runCatching false
                InstallDoor(appCtx).openStagedApkInstaller(staged.stagedFileName)
            }.onSuccess { promise.resolve(it) }
                .onFailure { promise.reject("MAILBOX_INSTALL", it) }
        }
    }

    @ReactMethod
    fun setFloatingDictationBubbleEnabled(enabled: Boolean, promise: Promise) {
        val appCtx = reactContext.applicationContext
        try {
            FloatingDictationStore.setEnabled(appCtx, enabled)
            FloatingDictationOverlay.onPreferenceChanged(appCtx)
            promise.resolve(enabled)
        } catch (error: Exception) {
            promise.reject("FLOATING_DICTATION", error)
        }
    }

    /** Lets JavaScript, which can be newer than this build, offer the window only where it exists. */
    @ReactMethod(isBlockingSynchronousMethod = true)
    fun hasHeadlessWindow(): Boolean = true

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun isFloatingDictationBubbleEnabled(): Boolean = FloatingDictationStore.isEnabled(reactContext)

    @ReactMethod
    fun setThreadDictationButtonEnabled(enabled: Boolean, promise: Promise) {
        FloatingDictationStore.setThreadButton(reactContext, enabled)
        FloatingDictationOverlay.onPreferenceChanged(reactContext)
        promise.resolve(enabled)
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun isThreadDictationButtonEnabled(): Boolean = FloatingDictationStore.hasThreadButton(reactContext)

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun isAccessibilityServiceEnabled(): Boolean = BbAccessibilityService.isEnabled(reactContext)

    @ReactMethod
    fun openAccessibilitySettings() {
        val intent = Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        reactContext.startActivity(intent)
    }

    @ReactMethod
    fun setThreadSyncEnabled(enabled: Boolean, promise: Promise) {
        val appCtx = reactContext.applicationContext
        try {
            ThreadSyncStore.setEnabled(appCtx, enabled)
            ThreadSyncService.reconcile(appCtx)
            promise.resolve(enabled)
        } catch (error: Exception) {
            if (enabled) ThreadSyncStore.setEnabled(appCtx, false)
            promise.reject("THREAD_SYNC", error)
        }
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun isThreadSyncEnabled(): Boolean = ThreadSyncStore.isEnabled(reactContext)

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun isBatterySaverOn(): Boolean = reactContext.batterySaverOn()

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun isThreadSyncHolding(): Boolean = ThreadSyncService.isHolding() && !isBatterySaverOn()

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun checkRecentUserInteraction(windowMs: Double, consume: Boolean): Boolean =
        BbBridgeCoordinator.checkRecentUserInteraction(windowMs.toLong().coerceIn(0L, 10_000L), consume)

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun dispatchVoiceTimelineAction(action: String): Boolean =
        VoiceTimelineView.dispatchActiveAction(action)

    @ReactMethod
    fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) = Unit

    @ReactMethod
    fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Int) = Unit
}
