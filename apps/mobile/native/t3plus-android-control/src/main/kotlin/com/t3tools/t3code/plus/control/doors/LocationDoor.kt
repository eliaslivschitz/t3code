package com.t3tools.t3code.plus.control.doors

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.CancellationSignal
import com.t3tools.t3code.plus.control.AndroidBridge
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import kotlin.coroutines.resume

class LocationDoor(private val context: Context) {
    private fun isGranted(permission: String) =
        context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    @SuppressLint("MissingPermission")
    suspend fun readLocation(): Result<JSONObject> {
        val fine = isGranted(Manifest.permission.ACCESS_FINE_LOCATION)
        if (!fine && !isGranted(Manifest.permission.ACCESS_COARSE_LOCATION)) {
            return Result.failure(IllegalStateException("Location is not allowed for T3Code+"))
        }
        val lm = context.getSystemService(LocationManager::class.java)
            ?: return Result.failure(IllegalStateException("Location service unavailable"))
        if (!lm.isLocationEnabled) {
            return Result.failure(IllegalStateException("Location is off on this phone: turn it on in quick settings"))
        }
        val provider = when {
            Build.VERSION.SDK_INT >= 31 && lm.hasProvider(LocationManager.FUSED_PROVIDER) -> LocationManager.FUSED_PROVIDER
            fine && lm.isProviderEnabled(LocationManager.GPS_PROVIDER) -> LocationManager.GPS_PROVIDER
            else -> LocationManager.NETWORK_PROVIDER
        }
        return try {
            val fix = if (Build.VERSION.SDK_INT >= 30) {
                withTimeoutOrNull(15_000L) {
                    suspendCancellableCoroutine<Location?> { cont ->
                        val signal = CancellationSignal()
                        cont.invokeOnCancellation { signal.cancel() }
                        lm.getCurrentLocation(provider, signal, context.mainExecutor) { location ->
                            if (cont.isActive) cont.resume(location)
                        }
                    }
                } ?: lm.getLastKnownLocation(provider)
            } else {
                lm.getLastKnownLocation(provider)
            }
            if (fix == null) {
                val msg = if (Build.VERSION.SDK_INT >= 30) {
                    "The phone found no location in time; try again outdoors or with Wi-Fi on"
                } else {
                    "The phone has no recent location; open a maps app once, then try again"
                }
                Result.failure(IllegalStateException(msg))
            } else {
                Result.success(
                    AndroidBridge.location(fix.latitude, fix.longitude, fix.accuracy, fix.time, fix.provider),
                )
            }
        } catch (e: SecurityException) {
            Result.failure(IllegalStateException("Location is not allowed for T3Code+", e))
        } catch (e: IllegalArgumentException) {
            Result.failure(IllegalStateException("This phone has no $provider location", e))
        }
    }
}
