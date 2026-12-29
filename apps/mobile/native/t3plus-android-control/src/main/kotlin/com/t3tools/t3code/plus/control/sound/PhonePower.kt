package com.t3tools.t3code.plus.control.sound

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import org.json.JSONObject

/** How warm the phone is and what its battery gives right now. What a phone does not tell is left out. */
internal object PhonePower {
    private const val FORECAST_SECONDS = 10

    fun read(context: Context, into: JSONObject) {
        val power = context.getSystemService(PowerManager::class.java)
        into.put("thermalStatus", power.currentThermalStatus)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // Not a number on a phone without a forecast, and when it is asked more than once a second.
            power.getThermalHeadroom(FORECAST_SECONDS).takeIf(Float::isFinite)?.let { into.put("thermalHeadroom", it.toDouble()) }
        }
        val battery = context.getSystemService(BatteryManager::class.java)
        fun property(name: String, id: Int) {
            battery.getLongProperty(id).takeIf { it != Long.MIN_VALUE && it != Int.MIN_VALUE.toLong() }?.let { into.put(name, it) }
        }
        property("batteryPercent", BatteryManager.BATTERY_PROPERTY_CAPACITY)
        property("batteryCurrentMicroAmps", BatteryManager.BATTERY_PROPERTY_CURRENT_NOW)
        property("chargeCounterMicroAmpHours", BatteryManager.BATTERY_PROPERTY_CHARGE_COUNTER)
        val state = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: return
        if (state.hasExtra(BatteryManager.EXTRA_TEMPERATURE)) {
            into.put("batteryTempDeciC", state.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0))
        }
        // A full battery on a charger also gives no current of its own.
        if (state.hasExtra(BatteryManager.EXTRA_PLUGGED)) {
            into.put("charging", state.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0)
        }
    }
}
