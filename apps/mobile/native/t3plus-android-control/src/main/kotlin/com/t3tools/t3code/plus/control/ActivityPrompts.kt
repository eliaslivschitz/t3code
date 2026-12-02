package com.t3tools.t3code.plus.control

import android.app.Activity
import android.content.Intent
import com.facebook.react.modules.core.PermissionAwareActivity
import kotlinx.coroutines.CompletableDeferred

object ActivityPrompts {
    enum class Kind(val requestCode: Int, val busy: String) {
        Role(48101, "A role request is already open"),
        Permissions(48102, "A permission request is already open"),
        Location(48103, "A location request is already open"),
        Query(48104, "Another read is waiting for permission"),
        Health(48105, "A Health Connect prompt is already open"),
        Special(48106, "Another Settings page is open"),
        NotificationAccess(48107, "Notification access prompt is already open"),
        WriteSettings(48108, "Another system settings prompt is already open"),
        DeviceActionPermissions(48109, "Another permission prompt is already open"),
    }

    enum class Outcome { Returned, NotOpened, Cancelled, Busy }

    private class Slot(val activityId: Int, val done: CompletableDeferred<Outcome>)

    private val slots = HashMap<Int, Slot>()

    suspend fun startForResult(activity: Activity, kind: Kind, intents: List<Intent>): Outcome {
        val slot = claim(activity, kind) ?: return Outcome.Busy
        val opened = intents.any { intent ->
            runCatching {
                @Suppress("DEPRECATION")
                activity.startActivityForResult(intent, kind.requestCode)
            }.onFailure { BbLog.w(TAG, "Could not open ${intent.action ?: intent.component}", it) }.isSuccess
        }
        if (!opened) finish(kind.requestCode, slot, Outcome.NotOpened)
        return slot.done.await()
    }

    suspend fun requestPermissions(activity: Activity, kind: Kind, permissions: Array<String>): Outcome {
        val slot = claim(activity, kind) ?: return Outcome.Busy
        runCatching {
            if (activity is PermissionAwareActivity) {
                activity.requestPermissions(permissions, kind.requestCode) { code, _, _ ->
                    onResult(code)
                    true
                }
            } else {
                activity.requestPermissions(permissions, kind.requestCode)
            }
        }.onFailure {
            BbLog.w(TAG, "Could not ask for ${permissions.joinToString()}", it)
            finish(kind.requestCode, slot, Outcome.NotOpened)
        }
        return slot.done.await()
    }

    fun onResult(requestCode: Int): Boolean {
        val slot = slots.remove(requestCode) ?: return false
        slot.done.complete(Outcome.Returned)
        return true
    }

    fun clearForActivity(activity: Activity) {
        val id = System.identityHashCode(activity)
        val ended = slots.filterValues { it.activityId == id }
        ended.forEach { (code, slot) -> finish(code, slot, Outcome.Cancelled) }
    }

    private fun claim(activity: Activity, kind: Kind): Slot? {
        if (slots.containsKey(kind.requestCode)) return null
        return Slot(System.identityHashCode(activity), CompletableDeferred()).also { slots[kind.requestCode] = it }
    }

    private fun finish(requestCode: Int, slot: Slot, outcome: Outcome) {
        if (slots[requestCode] === slot) slots.remove(requestCode)
        slot.done.complete(outcome)
    }

    private const val TAG = "ActivityPrompts"
}
