package com.t3tools.t3code.plus.control

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicLong

object DeviceActivity {
    private val seq = AtomicLong(0)

    fun deviceTypeForWidthDp(smallestScreenWidthDp: Int): String =
        if (smallestScreenWidthDp >= 600) "tablet" else "phone"

    private fun batteryPercent(level: Int, scale: Int): Int? =
        if (level >= 0 && scale > 0) ((level * 100f) / scale).toInt().coerceIn(0, 100) else null

    private fun isChargingStatus(status: Int): Boolean =
        status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL

    private fun readPowerFromIntent(
        batteryIntent: Intent?,
        bm: BatteryManager?,
    ): Triple<Boolean?, Boolean?, Int?> {
        val batteryPct = if (batteryIntent != null) {
            val level = batteryIntent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
            val scale = batteryIntent.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
            batteryPercent(level, scale)
        } else {
            bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)?.takeIf { it in 0..100 }
        }
        val status = batteryIntent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        val pluggedRaw = batteryIntent?.getIntExtra(BatteryManager.EXTRA_PLUGGED, -1) ?: -1
        val plugged = if (pluggedRaw >= 0) pluggedRaw != 0 else bm?.isCharging
        val charging = when {
            pluggedRaw >= 0 -> (pluggedRaw != 0) || isChargingStatus(status)
            status >= 0 -> isChargingStatus(status)
            else -> bm?.isCharging
        }
        return Triple(plugged, charging, batteryPct)
    }

    fun snapshot(context: Context, foreground: Boolean): JSONObject {
        val app = context.applicationContext
        val pm = app.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val km = app.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
        val bm = app.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager

        val batteryIntent = runCatching {
            app.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        }.getOrNull()
        val (plugged, charging, batteryPct) = readPowerFromIntent(batteryIntent, bm)

        val widthDp = app.resources.configuration.smallestScreenWidthDp
        return JSONObject()
            .put("deviceModel", Build.MODEL ?: "Android")
            .put("deviceType", deviceTypeForWidthDp(widthDp))
            .put("interactive", pm?.isInteractive ?: false)
            .put("screenUnlocked", if (km != null) !km.isKeyguardLocked else false)
            .put("bbHostForeground", foreground)
            .put("localBbRunning", false)
            .put("batteryPct", batteryPct ?: JSONObject.NULL)
            .put("charging", charging ?: JSONObject.NULL)
            .put("plugged", plugged ?: JSONObject.NULL)
            .put("machinePowerEligible", false)
            .put("powerSave", pm?.isPowerSaveMode ?: JSONObject.NULL)
            .put("thermalStatus", pm?.currentThermalStatus ?: JSONObject.NULL)
            .put("seq", seq.incrementAndGet())
            .put("ts", System.currentTimeMillis())
    }
}
