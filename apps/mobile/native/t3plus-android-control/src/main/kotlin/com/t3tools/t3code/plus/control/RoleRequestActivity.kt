package com.t3tools.t3code.plus.control

import android.app.Activity
import android.app.role.RoleManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings

class RoleRequestActivity : Activity() {
    private var launchedAt = 0L

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) return
        val roles = getSystemService(RoleManager::class.java)
        val role = intent.getStringExtra(EXTRA_ROLE)
        if (role != null && roles.isRoleAvailable(role) && !roles.isRoleHeld(role)) {
            launchedAt = SystemClock.elapsedRealtime()
            @Suppress("DEPRECATION")
            startActivityForResult(roles.createRequestRoleIntent(role), REQUEST_ROLE)
        } else {
            openSettingsOrFinish()
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQUEST_ROLE && SystemClock.elapsedRealtime() - launchedAt < SUPPRESSED_DIALOG_MS) {
            openSettingsOrFinish()
            return
        }
        setResult(resultCode)
        finish()
    }

    private fun openSettingsOrFinish() {
        val intents = listOfNotNull(intent.getStringExtra(EXTRA_SETTINGS)?.let(::Intent), Intent(Settings.ACTION_SETTINGS))
        val opened = intents.any { settings ->
            try {
                @Suppress("DEPRECATION")
                startActivityForResult(settings, REQUEST_SETTINGS)
                true
            } catch (e: ActivityNotFoundException) {
                BbLog.w(TAG, "No Settings page for ${settings.action}", e)
                false
            }
        }
        if (!opened) finish()
    }

    companion object {
        private const val TAG = "RoleRequest"
        private const val EXTRA_ROLE = "role"
        private const val EXTRA_SETTINGS = "settings"
        private const val REQUEST_ROLE = 1
        private const val REQUEST_SETTINGS = 2
        private const val SUPPRESSED_DIALOG_MS = 300L

        fun intent(context: Context, role: AndroidBridge.Role): Intent = Intent(context, RoleRequestActivity::class.java)
            .putExtra(EXTRA_ROLE, role.androidRole)
            .putExtra(EXTRA_SETTINGS, role.settingsAction)
    }
}
